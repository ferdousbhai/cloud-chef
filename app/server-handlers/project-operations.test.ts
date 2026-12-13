import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CORE_CLOUDFLARE_OAUTH_SCOPES } from '~/lib/.server/cloudflare/cloudflare-oauth-scope-manifest';
import { createCommandLineToken } from '~/lib/cloudflare/data/command-line-tokens.server';
import { recordPublication } from '~/lib/cloudflare/data/posts.server';
import { ORG, teamFixture } from '~/test/project-fixture';
import {
  commandLineDomainsAddAction,
  commandLineDomainsDeleteAction,
  commandLineDomainsListAction,
  commandLineLogsAction,
  commandLineSecretsDeleteAction,
  commandLineSecretsListAction,
  commandLineSecretsSetAction,
  commandLineSharesAction,
  commandLineSharesAddAction,
  commandLineSharesRemoveAction,
  commandLineThreadCreateAction,
  commandLineThreadReplyAction,
  commandLineThreadsAction,
  commandLineThreadStateAction,
  parseSinceDurationMs,
  projectDomainsAction,
  projectDomainsAddAction,
  projectDomainsDeleteAction,
  projectHealthAction,
  projectSecretsAction,
  projectSecretsDeleteAction,
  projectSecretsSetAction,
  type OpenOperationsApi,
  type ProjectOperationsApi,
} from './project-operations';

const SITE = '44444444-4444-4444-8444-444444444444';

function makeFakeApi() {
  const secrets = new Map<string, string>([['EXISTING_KEY', 'secret-value']]);
  const domains = [
    { id: 'dom-1', hostname: 'app.example.com', zoneId: 'zone-1', zoneName: 'example.com', environment: 'production' },
  ];
  const zones = [{ id: 'zone-1', name: 'example.com', status: 'active' }];
  const logsCalls: Array<{ scriptName: string; sinceMs: number; limit?: number; level?: 'error' | 'all' }> = [];

  const api: ProjectOperationsApi = {
    listWorkerSecrets: async () => [...secrets.keys()].map((name) => ({ name, type: 'secret_text' })),
    putWorkerSecret: async (_script, name, value) => {
      secrets.set(name, value);
    },
    deleteWorkerSecret: async (_script, name) => {
      secrets.delete(name);
    },
    listWorkerDomains: async () => [...domains],
    listAccountZones: async () => [...zones],
    attachWorkerDomain: async ({ hostname, zoneId }) => {
      const created = {
        id: `dom-${domains.length + 1}`,
        hostname,
        zoneId,
        zoneName: 'example.com',
        environment: 'production',
      };
      domains.push(created);
      return created;
    },
    detachWorkerDomain: async (domainId) => {
      const index = domains.findIndex((item) => item.id === domainId);
      if (index >= 0) {
        domains.splice(index, 1);
      }
    },
    queryWorkerLogs: async (args) => {
      logsCalls.push(args);
      return [
        {
          timestamp: 1_750_000_000_000,
          level: args.level === 'error' ? 'error' : 'info',
          outcome: args.level === 'error' ? 'exception' : 'ok',
          statusCode: args.level === 'error' ? 500 : 200,
          message: args.level === 'error' ? 'Unhandled error' : 'GET /api/health',
          requestId: 'req-1',
        },
      ];
    },
  };
  const openAccount: OpenOperationsApi = async () => api;
  return { secrets, domains, logsCalls, openAccount };
}

async function setup() {
  const fixture = await teamFixture();
  fixture.database.prepare(`UPDATE "user" SET username = 'ada' WHERE id = ?`).run(fixture.admin.userId);
  fixture.database.prepare(`UPDATE "user" SET username = 'sara' WHERE id = ?`).run(fixture.sara.userId);
  fixture.database.exec(`
    UPDATE cloudflare_authorizations SET granted_oauth_scopes_json = '${JSON.stringify([...CORE_CLOUDFLARE_OAUTH_SCOPES])}';
    INSERT INTO org_projects (id, connection_id, org_id, name, slug, artifact_repo, visibility, created_from, created_by, created_at)
      VALUES ('${SITE}', 'team-connection', '${ORG}', 'Storefront', 'storefront', 't-storefront', 'public', 'github', '${fixture.admin.userId}', 1);
    INSERT INTO project_deployments (id, project_id, kind, branch, commit_sha, state, worker_name, created_at, updated_at)
      VALUES ('dep-1', '${SITE}', 'production', 'main', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'succeeded', 'storefront', 10, 10);
  `);
  const adminToken = (await createCommandLineToken(fixture.env.DB, fixture.admin.userId, 'cli')).token;
  const memberToken = (await createCommandLineToken(fixture.env.DB, fixture.sara.userId, 'cli')).token;
  const browserGet = (cookie: string, path: string) =>
    new Request(`https://cloudchef.build${path}`, {
      method: 'GET',
      headers: { Origin: 'https://cloudchef.build', cookie },
    });
  const env: Env = {
    ...fixture.env,
    SIGN_IN_RATE_LIMITER: { limit: async () => ({ success: true }) },
    SIGN_IN_EMAIL: {
      send: async () => ({ messageId: 'msg-1' }),
    },
  };
  return { ...fixture, env, adminToken, memberToken, browserGet };
}

describe('project operations (secrets, domains, logs, threads, shares)', () => {
  it('parses duration strings and clamps bounds', () => {
    expect(parseSinceDurationMs('15m')).toBe(15 * 60_000);
    expect(parseSinceDurationMs('2h')).toBe(2 * 3_600_000);
    expect(parseSinceDurationMs('3d')).toBe(3 * 86_400_000);
    expect(parseSinceDurationMs('30d')).toBe(7 * 86_400_000);
    expect(parseSinceDurationMs('invalid')).toBe(3_600_000);
    expect(parseSinceDurationMs(null)).toBe(3_600_000);
  });

  it('lists, sets, and deletes Worker secrets for owners/admins via browser and CLI, never returning values', async () => {
    const { env, admin, browser, browserGet, adminToken, memberToken } = await setup();
    const fake = makeFakeApi();

    // Browser session list / set / delete
    const listed = await projectSecretsAction({
      request: browserGet(admin.cookie, `/api/projects/${SITE}/secrets`),
      env,
      openAccount: fake.openAccount,
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      workerName: 'storefront',
      secrets: [{ name: 'EXISTING_KEY', type: 'secret_text' }],
    });

    const saved = await projectSecretsSetAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/secrets/set`, { name: 'STRIPE_KEY', value: 'sk_live_123' }),
      env,
      openAccount: fake.openAccount,
    });
    expect(saved.status).toBe(200);
    expect(fake.secrets.get('STRIPE_KEY')).toBe('sk_live_123');

    const deleted = await projectSecretsDeleteAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/secrets/delete`, { name: 'EXISTING_KEY' }),
      env,
      openAccount: fake.openAccount,
    });
    expect(deleted.status).toBe(200);
    expect(fake.secrets.has('EXISTING_KEY')).toBe(false);

    // CLI TSV list & member refusal
    const cliList = await commandLineSecretsListAction({
      request: new Request(`https://cloudchef.build/api/command-line/secrets?project=${SITE}&format=tsv`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(cliList.status).toBe(200);
    const tsv = await cliList.text();
    expect(tsv).toContain('STRIPE_KEY');
    expect(tsv).not.toContain('sk_live_123');

    const cliSet = await commandLineSecretsSetAction({
      request: new Request('https://cloudchef.build/api/command-line/secrets/set', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, name: 'TOKEN_B', value: 'val-b' }),
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(cliSet.status).toBe(200);

    const cliDelete = await commandLineSecretsDeleteAction({
      request: new Request('https://cloudchef.build/api/command-line/secrets/delete', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, name: 'TOKEN_B' }),
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(cliDelete.status).toBe(200);

    const refused = await commandLineSecretsListAction({
      request: new Request(`https://cloudchef.build/api/command-line/secrets?project=${SITE}`, {
        headers: { authorization: `Bearer ${memberToken}` },
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(refused.status).toBe(404);
  });

  it('lists, attaches within active zones, and detaches custom domains scoped to the project Worker', async () => {
    const { env, admin, browser, browserGet, adminToken } = await setup();
    const fake = makeFakeApi();

    const listed = await projectDomainsAction({
      request: browserGet(admin.cookie, `/api/projects/${SITE}/domains`),
      env,
      openAccount: fake.openAccount,
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      workerName: 'storefront',
      domains: [{ hostname: 'app.example.com' }],
      zones: [{ id: 'zone-1', name: 'example.com' }],
    });

    const wrongZone = await projectDomainsAddAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/domains/add`, { hostname: 'shop.other-domain.org' }),
      env,
      openAccount: fake.openAccount,
    });
    expect(wrongZone.status).toBe(400);

    const attached = await projectDomainsAddAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/domains/add`, { hostname: 'shop.example.com' }),
      env,
      openAccount: fake.openAccount,
    });
    expect(attached.status).toBe(200);
    expect(fake.domains.map((d) => d.hostname)).toEqual(['app.example.com', 'shop.example.com']);

    const foreignDelete = await projectDomainsDeleteAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/domains/delete`, { domainId: 'dom-someone-else' }),
      env,
      openAccount: fake.openAccount,
    });
    expect(foreignDelete.status).toBe(404);

    const cliList = await commandLineDomainsListAction({
      request: new Request(`https://cloudchef.build/api/command-line/domains?project=${SITE}&format=tsv`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(await cliList.text()).toContain('shop.example.com');

    const cliAdd = await commandLineDomainsAddAction({
      request: new Request('https://cloudchef.build/api/command-line/domains/add', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, hostname: 'docs.example.com' }),
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(cliAdd.status).toBe(200);

    const cliDelete = await commandLineDomainsDeleteAction({
      request: new Request('https://cloudchef.build/api/command-line/domains/delete', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, hostname: 'docs.example.com' }),
      }),
      env,
      openAccount: fake.openAccount,
    });
    expect(cliDelete.status).toBe(200);
    expect(fake.domains.map((d) => d.hostname)).toEqual(['app.example.com', 'shop.example.com']);
  });

  it('never exposes operator DNS zones to non-operator users on managed hosting, while allowing operators', async () => {
    const { env, database, admin, browser, browserGet } = await setup();
    const fake = makeFakeApi();
    database.exec(`
      INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
        VALUES ('cloudflare-default', 'cloudflare', 'account-team', 'team-connection', 1, 1, 1);
    `);

    const operatorId = '4128ec6e-8d8b-4c8a-8f93-ea2973525d00';
    const managedEnv: Env = { ...env, OPERATOR_USER_IDS: operatorId };

    // Non-operator sees zero platform zones and cannot attach a domain in an operator zone.
    const listedNonOp = await projectDomainsAction({
      request: browserGet(admin.cookie, `/api/projects/${SITE}/domains`),
      env: managedEnv,
      openAccount: fake.openAccount,
    });
    expect(listedNonOp.status).toBe(200);
    expect(await listedNonOp.json()).toMatchObject({ zones: [] });

    const blockedAdd = await projectDomainsAddAction({
      request: browser(admin.cookie, `/api/projects/${SITE}/domains/add`, { hostname: 'hijack.example.com' }),
      env: managedEnv,
      openAccount: fake.openAccount,
    });
    expect(blockedAdd.status).toBe(403);

    // Operator still sees and can attach their own zones.
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
        VALUES ('${operatorId}', 'Operator', 'op@cloudchef.build', 1, 1, 1);
      INSERT INTO organization_members (org_id, user_id, role, joined_at)
        VALUES ('${ORG}', '${operatorId}', 'admin', 1);
    `);
    const operatorToken = (await createCommandLineToken(env.DB, operatorId, 'op-cli')).token;
    const listedOp = await commandLineDomainsListAction({
      request: new Request(`https://cloudchef.build/api/command-line/domains?project=${SITE}`, {
        headers: { authorization: `Bearer ${operatorToken}` },
      }),
      env: managedEnv,
      openAccount: fake.openAccount,
    });
    expect(listedOp.status).toBe(200);
    expect(await listedOp.json()).toMatchObject({ zones: [{ id: 'zone-1', name: 'example.com' }] });
  });

  it('queries Worker runtime logs with duration and level filters', async () => {
    const { env, adminToken } = await setup();
    const fake = makeFakeApi();

    const response = await commandLineLogsAction({
      request: new Request(
        `https://cloudchef.build/api/command-line/logs?project=${SITE}&since=30m&limit=20&level=error&format=tsv`,
        { headers: { authorization: `Bearer ${adminToken}` } },
      ),
      env,
      openAccount: fake.openAccount,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Unhandled error');
    expect(fake.logsCalls[0]).toEqual({
      scriptName: 'storefront',
      sinceMs: 30 * 60_000,
      limit: 20,
      level: 'error',
    });
  });

  it('creates, lists, views, replies to, closes, and reopens threads via CLI', async () => {
    const { env, admin, adminToken } = await setup();
    await recordPublication(env.DB, {
      projectId: SITE,
      commit: 'a'.repeat(40),
      by: admin.userId,
      siteUrl: 'https://storefront.example.workers.dev',
    });

    const created = await commandLineThreadCreateAction({
      request: new Request('https://cloudchef.build/api/command-line/threads/create', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, body: 'Fix dark mode contrast' }),
      }),
      env,
    });
    expect(created.status).toBe(201);
    const threadNumber = z.object({ thread: z.object({ number: z.number() }) }).parse(await created.json())
      .thread.number;

    const replied = await commandLineThreadReplyAction({
      request: new Request('https://cloudchef.build/api/command-line/threads/reply', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, number: threadNumber, body: 'Pushed a fix to main.' }),
      }),
      env,
    });
    expect(replied.status).toBe(201);

    const viewed = await commandLineThreadsAction({
      request: new Request(
        `https://cloudchef.build/api/command-line/threads?project=${SITE}&number=${threadNumber}&format=tsv`,
        { headers: { authorization: `Bearer ${adminToken}` } },
      ),
      env,
    });
    expect(viewed.status).toBe(200);
    const viewText = await viewed.text();
    expect(viewText).toContain('Fix dark mode contrast');
    expect(viewText).toContain('Pushed a fix to main.');

    const closed = await commandLineThreadStateAction({
      request: new Request('https://cloudchef.build/api/command-line/threads/state', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, number: threadNumber, action: 'close', reason: 'done' }),
      }),
      env,
    });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toMatchObject({ thread: { state: 'closed', closeReason: 'changed' } });

    const reopened = await commandLineThreadStateAction({
      request: new Request('https://cloudchef.build/api/command-line/threads/state', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, number: threadNumber, action: 'reopen' }),
      }),
      env,
    });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ thread: { state: 'open' } });
  });

  it('lists, adds, and removes collaborator shares via CLI', async () => {
    const { env, adminToken } = await setup();

    const added = await commandLineSharesAddAction({
      request: new Request('https://cloudchef.build/api/command-line/shares/add', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, to: 'sara', role: 'edit' }),
      }),
      env,
    });
    expect(added.status).toBe(200);

    const listed = await commandLineSharesAction({
      request: new Request(`https://cloudchef.build/api/command-line/shares?project=${SITE}&format=tsv`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env,
    });
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain('sara\tedit');

    const removed = await commandLineSharesRemoveAction({
      request: new Request('https://cloudchef.build/api/command-line/shares/remove', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ project: SITE, target: 'sara' }),
      }),
      env,
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: 'sara', kind: 'member' });
  });

  it('summarizes project health (domains, secrets count, and 24h runtime errors)', async () => {
    const { env, admin, browserGet } = await setup();
    const { openAccount } = makeFakeApi();

    const response = await projectHealthAction({
      request: browserGet(admin.cookie, `/api/projects/${SITE}/health`),
      env,
      openAccount,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      isPublic: true,
      workerName: 'storefront',
      secretsCount: 1,
      domains: ['app.example.com'],
      runtime: { status: 'errors', errorCount24h: 1 },
    });
  });
});
