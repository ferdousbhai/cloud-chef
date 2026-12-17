import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { teamFixture } from '~/test/project-fixture';
import { GitHubApp } from '~/lib/.server/github/github-app';
import { bytesToBase64 } from '~/lib/hex-digest';
import { projectTabBuildAction } from './projects';
import {
  runtimeOpenProjectAction,
  runtimeProjectImportedAction,
  runtimeAbandonImportAction,
  runtimeRegisterImportAction,
  runtimeRegisterUploadAction,
} from './runtime-projects';
import {
  runtimeDeploymentClaimAction,
  runtimeDeploymentCredentialAction,
  runtimeDeploymentReportAction,
  runtimeDeploymentRetryAction,
} from './runtime-deployments';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SITE = '11111111-1111-4111-8111-111111111111';
const BLOG = '22222222-2222-4222-8222-222222222222';
const PROMOTED = '55555555-5555-4555-8555-555555555555';
const OWN = '66666666-6666-4666-8666-666666666666';
const COMMIT = 'a'.repeat(40);

/** CloudChef's GitHub App, minting tokens from a GitHub that records what it was asked (or answers `status`). */
async function gitHubApp(status = 201) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const asked: { url: string; body: string | null }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), body: init?.body ? String(init.body) : null });
    return status === 201
      ? Response.json({ token: 'one-repo-token', expires_at: 'soon' }, { status })
      : Response.json({ message: 'unavailable' }, { status });
  });
  const app = new GitHubApp({
    clientId: 'Iv1.test',
    clientSecret: 'secret',
    privateKey: `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(der)}\n-----END PRIVATE KEY-----`,
    slug: 'cloudchef',
  });
  return { app, asked };
}

/**
 * The team's projects: Site, imported from a private repository and not yet in Artifacts; Blog, imported
 * from a public one and in Artifacts already; and a promoted draft. Sara views Blog and edits Site; she also
 * has a project of her own. The team connected two GitHub accounts: ada, which owns the repositories, and acme.
 */
/**
 * The projects' own sites, as the projects home checks whether they may be shown in a frame: they refuse,
 * as many do, so no test reaches the real sites. Anything else goes on as it would.
 */
function stubSites() {
  const passOn = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
    /\.(example\.com|workers\.dev)$/.test(new URL(input instanceof Request ? input.url : input).hostname)
      ? new Response('', { headers: { 'x-frame-options': 'DENY' } })
      : passOn(input, init),
  );
}

async function setup() {
  stubSites();
  const fixture = await teamFixture();
  const { database, sara } = fixture;
  database.exec(`
    INSERT INTO github_installations (connection_id, installation_id, account_login, account_type, created_at, updated_at)
      VALUES ('team-connection', 7, 'ada', 'User', 1, 1), ('team-connection', 8, 'acme', 'Organization', 1, 1);
    INSERT INTO org_projects (id, connection_id, org_id, name, import_repo_id, import_repo_full_name, import_branch, created_from, created_at)
      VALUES ('${SITE}', 'team-connection', '33333333-3333-4333-8333-333333333333', 'Site', 11, 'ada/site', 'master', 'github', 1);
    INSERT INTO org_projects (id, connection_id, org_id, name, import_repo_full_name, import_branch, artifact_repo, created_from, created_at)
      VALUES ('${BLOG}', 'team-connection', '33333333-3333-4333-8333-333333333333', 'Blog', 'ada/blog', 'main', 't-${BLOG}', 'github', 1);
    INSERT INTO org_projects (id, connection_id, org_id, name, artifact_repo, created_from, created_at)
      VALUES ('${PROMOTED}', 'team-connection', '33333333-3333-4333-8333-333333333333', 'Recipes', 'p-recipes', 'chat', 1);
    INSERT INTO org_projects (id, connection_id, name, import_repo_full_name, import_branch, created_from, created_at)
      VALUES ('${OWN}', 'sara-own', 'Mine', 'sara/mine', 'main', 'github', 1);
  `);
  database
    .prepare(`INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES (?, ?, 'edit', 1)`)
    .run(SITE, sara.userId);
  database
    .prepare(`INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES (?, ?, 'view', 1)`)
    .run(BLOG, sara.userId);
  return fixture;
}

describe('a runtime opening a project', () => {
  it("hands an editor importing a private repository a read-only token for that one repository, from its owner's installation", async () => {
    const { env, runtime } = await setup();
    const { app, asked } = await gitHubApp();
    const opened = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: SITE }),
      env,
      app,
    });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toEqual({
      orgProjectId: SITE,
      name: 'Site',
      repo: null,
      defaultBranch: 'main',
      role: 'edit',
      addedTo: 'Sites',
      member: { name: 'sara.a', email: 'sara.a@example.com' },
      createdFrom: 'github',
      importSource: {
        url: 'https://github.com/ada/site.git',
        branch: 'master',
        authorization: `Basic ${btoa('x-access-token:one-repo-token')}`,
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toBe('https://api.github.com/app/installations/7/access_tokens');
    expect(JSON.parse(asked[0].body ?? '{}')).toEqual({ permissions: { contents: 'read' }, repository_ids: [11] });
  });

  it('answers a GitHub outage without a refusal code, so the workspace tries again', async () => {
    const { env, runtime } = await setup();
    const { app } = await gitHubApp(503);
    const opened = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: SITE }),
      env,
      app,
    });
    expect(opened.status).toBe(503);
    expect(await opened.json()).toEqual({ error: 'GitHub could not be reached just now. Try again in a moment.' });
  });

  it('answers a project in Artifacts with its repository and the role, and no import', async () => {
    const { env, runtime, admin } = await setup();
    const viewed = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: BLOG }),
      env,
      app: null,
    });
    expect(await viewed.json()).toEqual({
      orgProjectId: BLOG,
      name: 'Blog',
      repo: `t-${BLOG}`,
      defaultBranch: 'main',
      role: 'view',
      addedTo: 'Sites',
      member: { name: 'sara.a', email: 'sara.a@example.com' },
      createdFrom: 'github',
    });
    // Admins own every team project.
    const owned = await runtimeOpenProjectAction({
      request: await runtime(
        '/api/cloudflare/runtime-projects/open',
        { orgProjectId: PROMOTED },
        { userId: admin.userId },
      ),
      env,
      app: null,
    });
    expect(await owned.json()).toMatchObject({ repo: 'p-recipes', role: 'edit' });
  });

  it("imports a person's own public project with no authorization, and keeps it from their team's runtime", async () => {
    const { env, runtime } = await setup();
    const own = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: OWN }, { connection: 'own' }),
      env,
      app: null,
    });
    expect(await own.json()).toMatchObject({
      role: 'edit',
      importSource: { url: 'https://github.com/sara/mine.git', branch: 'main', authorization: null },
    });
    const elsewhere = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: OWN }),
      env,
      app: null,
    });
    expect(elsewhere.status).toBe(403);
    const teamFromOwn = await runtimeOpenProjectAction({
      request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId: SITE }, { connection: 'own' }),
      env,
      app: null,
    });
    expect(teamFromOwn.status).toBe(403);
  });

  it('refuses a project the member was not given, or while they are paused, and one GitHub no longer reaches', async () => {
    const { database, env, runtime, sara } = await setup();
    const open = async (orgProjectId: string) =>
      runtimeOpenProjectAction({
        request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId }),
        env,
        app: null,
      });
    expect((await open(PROMOTED)).status).toBe(403);
    database.prepare('DELETE FROM github_installations').run();
    const disconnected = await open(SITE);
    expect(disconnected.status).toBe(409);
    expect(await disconnected.json()).toMatchObject({ code: 'github_disconnected' });
    database.prepare('UPDATE organization_members SET paused_at = 1 WHERE user_id = ?').run(sara.userId);
    // A paused member's runtime isn't heard at all.
    expect((await open(SITE)).status).toBe(401);
  });

  it('resolves a repository that went private via direct /repos lookup without listing installation repos, and paginates >500 repos in installationRepositories', async () => {
    const { database, env, runtime, admin } = await setup();
    const PRIVATE_LATER = '77777777-7777-4777-8777-777777777777';
    database.exec(`
      INSERT INTO org_projects (id, connection_id, org_id, name, import_repo_id, import_repo_full_name, import_branch, created_from, created_at)
        VALUES ('${PRIVATE_LATER}', 'team-connection', '33333333-3333-4333-8333-333333333333', 'Repo 550', NULL, 'ada/repo-550', 'main', 'github', 1);
    `);

    const { privateKey } = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    );
    const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/app/installations/7/access_tokens')) {
        return Response.json({ token: 'inst-token', expires_at: 'soon' }, { status: 201 });
      }
      if (url === 'https://api.github.com/repos/ada/repo-550') {
        return Response.json({ id: 550, full_name: 'ada/repo-550', default_branch: 'main', private: true });
      }
      if (url.startsWith('https://api.github.com/installation/repositories')) {
        const page = Number(new URL(url).searchParams.get('page'));
        const count = page <= 5 ? 100 : page === 6 ? 50 : 0;
        const base = (page - 1) * 100;
        return Response.json({
          total_count: 550,
          repositories: Array.from({ length: count }, (_, idx) => ({
            id: base + idx + 1,
            full_name: `ada/repo-${base + idx + 1}`,
            default_branch: 'main',
            private: true,
          })),
        });
      }
      return Response.json({ message: 'not found' }, { status: 404 });
    });

    const app = new GitHubApp({
      clientId: 'Iv1.test',
      clientSecret: 'secret',
      privateKey: `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(der)}\n-----END PRIVATE KEY-----`,
      slug: 'cloudchef',
    });

    const opened = await runtimeOpenProjectAction({
      request: await runtime(
        '/api/cloudflare/runtime-projects/open',
        { orgProjectId: PRIVATE_LATER },
        { userId: admin.userId },
      ),
      env,
      app,
    });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({
      importSource: {
        url: 'https://github.com/ada/repo-550.git',
        authorization: expect.stringMatching(/^Basic /),
      },
    });
    expect(requestedUrls).toContain('https://api.github.com/repos/ada/repo-550');
    expect(requestedUrls.some((url) => url.includes('/installation/repositories'))).toBe(false);

    const allRepos = await app.installationRepositories(7);
    expect(allRepos).toHaveLength(550);
    expect(allRepos.at(-1)?.full_name).toBe('ada/repo-550');
  });

  it('says plainly that a deleted project was deleted, never one that exists', async () => {
    const { env, runtime } = await setup();
    const GONE = '77777777-7777-4777-8777-777777777777';
    const open = async (orgProjectId: string) =>
      runtimeOpenProjectAction({
        request: await runtime('/api/cloudflare/runtime-projects/open', { orgProjectId }),
        env,
        app: null,
      });
    const deleted = await open(GONE);
    expect(deleted.status).toBe(404);
    expect(await deleted.json()).toEqual({ code: 'project_deleted', error: 'This project was deleted.' });
    // One that exists but isn't hers is no business of hers.
    expect((await open(PROMOTED)).status).toBe(403);
  });
});

describe('a runtime recording an import', () => {
  it('records the repository once, only where an editor imports it', async () => {
    const { database, env, runtime } = await setup();
    const imported = async (orgProjectId: string, repo: string) =>
      runtimeProjectImportedAction({
        request: await runtime('/api/cloudflare/runtime-projects/imported', { orgProjectId, repo, commit: COMMIT }),
        env,
      });
    expect((await imported(SITE, 't-elsewhere')).status).toBe(409);
    expect((await imported(BLOG, `t-${BLOG}`)).status).toBe(403);
    const recorded = await imported(SITE, `t-${SITE}`);
    expect(recorded.status).toBe(200);
    expect(await recorded.json()).toEqual({ orgProjectId: SITE, repo: `t-${SITE}` });
    expect((await imported(SITE, `t-${SITE}`)).status).toBe(200);
    database.prepare("UPDATE org_projects SET artifact_repo = 't-other' WHERE id = ?").run(SITE);
    const conflict = await imported(SITE, `t-${SITE}`);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'already_imported' });
  });
});

describe('a runtime importing a GitHub repository as a new project', () => {
  /** github.com answering git's ref advertisement for one public repository only. */
  const gitRequest: typeof fetch = async (input) =>
    String(input) === 'https://github.com/ada/public.git/info/refs?service=git-upload-pack'
      ? new Response(
          `001e# service=git-upload-pack\n00000155${'a'.repeat(40)} HEAD\0multi_ack ` +
            'symref=HEAD:refs/heads/trunk object-format=sha1 agent=git/github\n0000',
        )
      : new Response('Repository not found.', { status: 401 });

  it("registers a public repository in the person's own account and says where to import it from", async () => {
    const { env, runtime, database } = await setup();
    const registered = await runtimeRegisterImportAction({
      request: await runtime(
        '/api/cloudflare/runtime-projects/register-import',
        { url: 'https://github.com/ada/public' },
        {
          connection: 'own',
        },
      ),
      env,
      app: null,
      gitRequest,
    });
    expect(registered.status).toBe(201);
    const answer = z
      .object({ projectId: z.string() })
      .passthrough()
      .parse(await registered.json());
    expect(answer).toEqual({
      projectId: expect.any(String),
      importSource: { url: 'https://github.com/ada/public.git', branch: 'trunk', authorization: null },
    });
    expect(
      database
        .prepare('SELECT connection_id, name, artifact_repo FROM org_projects WHERE id = ?')
        .get(answer.projectId),
    ).toEqual({ connection_id: 'sara-own', name: 'public', artifact_repo: null });
  });

  it('takes back an import whose code was never copied, for the person who registered it only', async () => {
    const { env, runtime, database } = await setup();
    const registered = await runtimeRegisterImportAction({
      request: await runtime(
        '/api/cloudflare/runtime-projects/register-import',
        { url: 'https://github.com/ada/public' },
        { connection: 'own' },
      ),
      env,
      app: null,
      gitRequest,
    });
    const { projectId } = z.object({ projectId: z.string() }).parse(await registered.json());
    const abandon = async (orgProjectId: string) =>
      (
        await runtimeAbandonImportAction({
          request: await runtime(
            '/api/cloudflare/runtime-projects/abandon-import',
            { orgProjectId },
            {
              connection: 'own',
            },
          ),
          env,
        })
      ).json();
    // A project that already holds its code, or isn't this person's, stays.
    expect(await abandon(BLOG)).toEqual({ removed: false });
    expect(await abandon(projectId)).toEqual({ removed: true });
    expect(database.prepare('SELECT COUNT(*) AS n FROM org_projects WHERE id = ?').get(projectId)).toEqual({ n: 0 });
  });

  it("takes a team's admin in a team, and refuses a private repository the App doesn't reach", async () => {
    const { env, runtime } = await setup();
    const asMember = await runtimeRegisterImportAction({
      request: await runtime('/api/cloudflare/runtime-projects/register-import', {
        url: 'https://github.com/ada/public',
      }),
      env,
      app: null,
      gitRequest,
    });
    expect(asMember.status).toBe(403);
    const privateOne = await runtimeRegisterImportAction({
      request: await runtime(
        '/api/cloudflare/runtime-projects/register-import',
        { url: 'https://github.com/ada/hidden' },
        {
          connection: 'own',
        },
      ),
      env,
      app: null,
      gitRequest,
    });
    expect(privateOne.status).toBe(404);
    expect(await privateOne.json()).toMatchObject({ code: 'not_public' });
  });
});

describe('a runtime adding a project uploaded as a ZIP', () => {
  const UPLOADED = '77777777-7777-4777-8777-777777777777';

  it("records the repository the runtime wrote as a project of the person's own account, once", async () => {
    const { env, runtime, database } = await setup();
    const register = async (body: Record<string, string>) =>
      runtimeRegisterUploadAction({
        request: await runtime('/api/cloudflare/runtime-projects/register-upload', body, { connection: 'own' }),
        env,
      });
    const body = { orgProjectId: UPLOADED, name: 'Bakery', repo: `t-${UPLOADED}` };
    const added = await register(body);
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ projectId: UPLOADED });
    expect(
      database
        .prepare(
          'SELECT connection_id, org_id, name, created_from, artifact_repo, import_repo_full_name FROM org_projects WHERE id = ?',
        )
        .get(UPLOADED),
    ).toEqual({
      connection_id: 'sara-own',
      // The space made for Sara, which her own connection became.
      org_id: 'sara-own',
      name: 'Bakery',
      created_from: 'zip',
      artifact_repo: `t-${UPLOADED}`,
      import_repo_full_name: null,
    });
    expect((await register(body)).status).toBe(409);
    // Only the repository named after the project.
    expect((await register({ ...body, orgProjectId: OWN, repo: `t-${UPLOADED}` })).status).toBe(409);
  });

  it("takes a team's admin in a team", async () => {
    const { env, runtime, database } = await setup();
    const asMember = await runtimeRegisterUploadAction({
      request: await runtime('/api/cloudflare/runtime-projects/register-upload', {
        orgProjectId: UPLOADED,
        name: 'Bakery',
        repo: `t-${UPLOADED}`,
      }),
      env,
    });
    expect(asMember.status).toBe(403);
    expect(database.prepare('SELECT COUNT(*) AS n FROM org_projects WHERE id = ?').get(UPLOADED)).toEqual({ n: 0 });
  });
});

describe('a runtime deploying a project', () => {
  const UPLOAD = '77777777-7777-4777-8777-777777777777';
  async function uploaded() {
    const fixture = await setup();
    fixture.database.exec(`
      INSERT INTO org_projects (id, connection_id, org_id, name, artifact_repo, created_from, created_at)
        VALUES ('${UPLOAD}', 'team-connection', '33333333-3333-4333-8333-333333333333', 'Glossary', 't-${UPLOAD}',
          'zip', 1);
    `);
    fixture.database
      .prepare(`INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES (?, ?, 'edit', 1)`)
      .run(UPLOAD, fixture.sara.userId);
    return fixture;
  }
  const call = async (
    action: (args: { request: Request; env: Env }) => Promise<Response>,
    runtime: Awaited<ReturnType<typeof setup>>['runtime'],
    env: Env,
    path: string,
    body: Record<string, string | boolean>,
  ) => {
    const response = await action({
      request: await runtime(`/api/cloudflare/runtime-projects/deployments/${path}`, body),
      env,
    });
    return { status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) };
  };

  it("lets only the account's owners publish over a Worker already in the account", async () => {
    const { env, runtime, database } = await uploaded();
    const claimed = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: UPLOAD,
      branch: 'main',
      commit: COMMIT,
    });
    const deploymentId = String(claimed.body.deploymentId);
    database
      .prepare(
        `UPDATE project_deployments SET state = 'succeeded', worker_name = 'glossary-1111',
           wanted_worker_name = 'glossary' WHERE id = ?`,
      )
      .run(deploymentId);
    // The runtime here is a member's, who may edit the project but doesn't own the account.
    const refused = await call(runtimeDeploymentRetryAction, runtime, env, 'retry', {
      orgProjectId: UPLOAD,
      deploymentId,
      toWantedWorker: true,
    });
    expect(refused.status).toBe(403);
    expect(database.prepare('SELECT state FROM project_deployments WHERE id = ?').get(deploymentId)).toEqual({
      state: 'succeeded',
    });
  });

  it('stops a deploy whose Worker another project of the account publishes to, before anything is written', async () => {
    const { env, runtime, database } = await uploaded();
    database.exec(`
      INSERT INTO org_projects (id, connection_id, org_id, name, artifact_repo, created_from,
        deploy_worker_name, created_at)
        VALUES ('44444444-4444-4444-8444-444444444444', 'team-connection', '33333333-3333-4333-8333-333333333333',
          'Shop', 't-shop', 'zip', 'glossary', 1);
    `);
    const claimed = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: UPLOAD,
      branch: 'main',
      commit: COMMIT,
    });
    const deploymentId = String(claimed.body.deploymentId);
    const report = (body: Record<string, string>) =>
      call(runtimeDeploymentReportAction, runtime, env, 'report', { orgProjectId: UPLOAD, deploymentId, ...body });
    await report({ state: 'building' });
    await report({ state: 'deploying' });
    expect((await report({ state: 'deploying', workerName: 'glossary' })).body).toEqual({
      outcome: 'worker_taken',
      workerName: null,
    });
    expect(database.prepare('SELECT state, reason FROM project_deployments WHERE id = ?').get(deploymentId)).toEqual({
      state: 'failed',
      reason: 'Another project publishes to the Worker named glossary.',
    });
    expect(database.prepare('SELECT deploy_worker_name FROM org_projects WHERE id = ?').get(UPLOAD)).toEqual({
      deploy_worker_name: null,
    });
  });

  it('claims each commit once, reports its steps, and records a live deploy of main as the site', async () => {
    const { env, runtime, database } = await uploaded();
    stubSites();
    const first = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: UPLOAD,
      branch: 'main',
      commit: COMMIT,
    });
    expect(first).toMatchObject({ status: 200, body: { claimed: true, kind: 'production', state: 'queued' } });
    const again = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: UPLOAD,
      branch: 'main',
      commit: COMMIT,
    });
    expect(again.body).toMatchObject({ claimed: false, deploymentId: first.body.deploymentId });

    const deploymentId = String(first.body.deploymentId);
    for (const state of ['building', 'deploying'] as const) {
      expect(
        (
          await call(runtimeDeploymentReportAction, runtime, env, 'report', {
            orgProjectId: UPLOAD,
            deploymentId,
            state,
          })
        ).body,
      ).toMatchObject({ outcome: 'recorded' });
    }
    // The Worker it deploys as is the project's before anything is written to it.
    const held = await call(runtimeDeploymentReportAction, runtime, env, 'report', {
      orgProjectId: UPLOAD,
      deploymentId,
      state: 'deploying',
      workerName: 'glossary',
    });
    expect(held.body).toEqual({ outcome: 'recorded', workerName: 'glossary' });
    expect(database.prepare('SELECT deploy_worker_name FROM org_projects WHERE id = ?').get(UPLOAD)).toEqual({
      deploy_worker_name: 'glossary',
    });
    const done = await call(runtimeDeploymentReportAction, runtime, env, 'report', {
      orgProjectId: UPLOAD,
      deploymentId,
      state: 'succeeded',
      url: 'https://glossary.team.workers.dev',
      workerName: 'glossary',
    });
    expect(done.body).toMatchObject({ outcome: 'recorded' });
    expect(database.prepare('SELECT site_url, deploy_worker_name FROM org_projects WHERE id = ?').get(UPLOAD)).toEqual({
      site_url: 'https://glossary.team.workers.dev',
      deploy_worker_name: 'glossary',
    });
  });

  it('publishes as a collaborator for anyone but the project’s creator and its space’s admins', async () => {
    const { env, runtime, database, sara } = await uploaded();
    const restrictedOf = async (commit: string, extra: Record<string, string | boolean> = {}) => {
      const claimed = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
        orgProjectId: UPLOAD,
        branch: 'main',
        commit,
        ...extra,
      });
      return claimed.body.restricted;
    };
    // A member the project was given to.
    expect(await restrictedOf('1'.repeat(40))).toBe(true);
    // Its creator publishes with everything the account allows a project.
    database.prepare('UPDATE org_projects SET created_by = ? WHERE id = ?').run(sara.userId, UPLOAD);
    expect(await restrictedOf('2'.repeat(40))).toBe(false);
    // A push of someone else's, or a change someone offered, is a collaborator's whoever's runtime builds it.
    expect(await restrictedOf('3'.repeat(40), { pushedBy: 'someone-it-is-shared-with' })).toBe(true);
    expect(await restrictedOf('4'.repeat(40), { asCollaborator: true })).toBe(true);
    // An admin of the space, as its creator.
    database.prepare('UPDATE org_projects SET created_by = NULL WHERE id = ?').run(UPLOAD);
    database.prepare(`UPDATE organization_members SET role = 'admin' WHERE user_id = ?`).run(sara.userId);
    expect(await restrictedOf('5'.repeat(40))).toBe(false);
  });

  it('hands out the account authorization only while its claimed deploy step runs, and never to someone who may only view', async () => {
    const { env, runtime } = await uploaded();
    const claimed = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: UPLOAD,
      branch: 'main',
      commit: COMMIT,
    });
    const deploymentId = String(claimed.body.deploymentId);
    expect(
      (
        await call(runtimeDeploymentCredentialAction, runtime, env, 'credential', {
          orgProjectId: UPLOAD,
          deploymentId,
        })
      ).status,
    ).toBe(409);
    await call(runtimeDeploymentReportAction, runtime, env, 'report', {
      orgProjectId: UPLOAD,
      deploymentId,
      state: 'deploying',
    });
    // The runtime here is a member's, so the publish is a collaborator's: a runtime that doesn't say it holds the
    // publish to what the project already uses (one from before that rule) gets no token.
    expect(claimed.body.restricted).toBe(true);
    expect(
      (
        await call(runtimeDeploymentCredentialAction, runtime, env, 'credential', {
          orgProjectId: UPLOAD,
          deploymentId,
        })
      ).status,
    ).toBe(409);
    // Now it is resolved from the account's authorization (the fixture's can't be decrypted, so it is unavailable).
    expect(
      (
        await call(runtimeDeploymentCredentialAction, runtime, env, 'credential', {
          orgProjectId: UPLOAD,
          deploymentId,
          restricted: true,
        })
      ).status,
    ).toBe(503);

    const viewed = await call(runtimeDeploymentClaimAction, runtime, env, 'claim', {
      orgProjectId: BLOG,
      branch: 'main',
      commit: COMMIT,
    });
    expect(viewed.status).toBe(403);
  });
});

describe('a tab asking for a build to do', () => {
  it('is never given one of a project that stays on the build machine, nor its runtime told', async () => {
    const { browser, env, sara } = await setup();
    const reached = vi.fn(async () => Response.json({ build: null }));
    vi.stubGlobal('fetch', reached);
    const ask = (project: string) =>
      projectTabBuildAction({
        request: browser(sara.cookie, `/api/projects/${project}/tab-build?tab=${COMMIT}`, {}),
        env: { ...env, BUILD_MACHINE_PROJECT_IDS: `${OWN},${SITE}` },
      });
    expect(await (await ask(SITE)).json()).toEqual({ build: null });
    expect(reached).not.toHaveBeenCalled();
    // It is still nobody's business who may only view the project.
    expect((await ask(BLOG)).status).toBe(404);
  });
});
