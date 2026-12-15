import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { createAuthSession } from '~/lib/.server/auth';
import { listCommandLineTokens } from '~/lib/cloudflare/data/command-line-tokens.server';
import { isAllowedMcpRedirectUri } from '~/lib/cloudflare/data/mcp-oauth.server';
import { claimDeployment, reportDeployment } from '~/lib/cloudflare/data/project-deployments.server';
import { bytesToBase64Url } from '~/lib/hex-digest';
import { controlPlaneDatabase, createProvenEmailUser, envWith } from '~/test/control-plane-d1';
import {
  oauthApproveAuthorizeAction,
  oauthAuthorizationServerMetadataAction,
  oauthDescribeAuthorizeAction,
  oauthProtectedResourceMetadataAction,
  oauthRegisterAction,
  oauthTokenAction,
} from './mcp-oauth';
import { mcpAction } from './mcp';

const ORIGIN = 'https://ghostbuild.dev';

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function setupWorld() {
  const { database, db } = controlPlaneDatabase();
  const alice = await createProvenEmailUser(db, 'alice@example.com');
  await db.prepare('UPDATE "user" SET username = ? WHERE id = ?').bind('alice', alice.id).run();

  database.exec(`
    INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
      VALUES ('org-alice', 'Personal', '${alice.id}', 1, 1);
    INSERT INTO organization_members (org_id, user_id, role, joined_at)
      VALUES ('org-alice', '${alice.id}', 'admin', 1);
    INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, connected_at, created_at, updated_at, connection_generation)
      VALUES ('conn-alice', 'org-alice', 'acct-platform', 'GhostBuild', 'active', 1, 1, 1, 1);
    INSERT INTO account_runtimes
      (connection_id, connection_generation, worker_name, endpoint, runtime_version, image_digest, protocol_version, status, created_at, updated_at)
      VALUES ('conn-alice', 1, 'cloudchef-rt', 'https://runtime.test', '${ACCOUNT_RUNTIME_SHA256}', '${ACCOUNT_RUNTIME_IMAGE}', ${ACCOUNT_RUNTIME_PROTOCOL_VERSION}, 'ready', 1, 1);
    INSERT INTO org_projects
      (id, org_id, connection_id, name, slug, artifact_repo, created_from, visibility, default_branch, site_url, created_by, created_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 'org-alice', 'conn-alice', 'Palette Studio', 'palette-studio', 't-palette', 'zip', 'public', 'main', 'https://cc-palette-studio-11111111.ghostbuild.dev', '${alice.id}', 1);
  `);
  const { deployment } = await claimDeployment(db, {
    projectId: '11111111-1111-4111-8111-111111111111',
    userId: alice.id,
    defaultBranch: 'main',
    branch: 'main',
    commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  await reportDeployment(db, {
    id: deployment.id,
    userId: alice.id,
    state: 'succeeded',
    url: 'https://cc-palette-studio-11111111.ghostbuild.dev',
  });

  const env = envWith({ DB: db });
  const cookie = (await createAuthSession(env, alice.id, new Request(`${ORIGIN}/`))).cookie.split(';')[0]!;
  return { db, env, alice, cookie };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MCP OAuth 2.1 + Streamable HTTP server', () => {
  it('validates redirect URIs safely for desktop apps and web clients', () => {
    expect(isAllowedMcpRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('http://127.0.0.1:43210/oauth/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('http://localhost:8787/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('antigravity://oauth/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('codex://callback')).toBe(true);

    expect(isAllowedMcpRedirectUri('http://evil.example/callback')).toBe(false);
    expect(isAllowedMcpRedirectUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedMcpRedirectUri('https://claude.ai/cb#frag')).toBe(false);
  });

  it('completes OAuth 2.1 DCR + PKCE flow, prevents code replay, and serves MCP Streamable HTTP tools', async () => {
    const { db, env, alice, cookie } = await setupWorld();

    // 1. Unauthenticated POST /mcp advertises Protected Resource Metadata via WWW-Authenticate.
    const unauth = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      env,
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource", scope="ghostbuild"`,
    );

    // 2. Discovery metadata documents.
    const prm = z.object({ resource: z.string(), authorization_servers: z.array(z.string()) }).parse(
      await oauthProtectedResourceMetadataAction({
        request: new Request(`${ORIGIN}/.well-known/oauth-protected-resource`),
      }).json(),
    );
    expect(prm).toEqual({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    });

    const asm = z
      .looseObject({
        issuer: z.string(),
        authorization_endpoint: z.string(),
        token_endpoint: z.string(),
        registration_endpoint: z.string(),
        code_challenge_methods_supported: z.array(z.string()),
      })
      .parse(
        await oauthAuthorizationServerMetadataAction({
          request: new Request(`${ORIGIN}/.well-known/oauth-authorization-server`),
        }).json(),
      );
    expect(asm.authorization_endpoint).toBe(`${ORIGIN}/oauth/authorize`);
    expect(asm.token_endpoint).toBe(`${ORIGIN}/oauth/token`);
    expect(asm.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(asm.code_challenge_methods_supported).toContain('S256');

    // 3. Dynamic Client Registration (RFC 7591).
    const redirectUri = 'http://127.0.0.1:49152/callback';
    const regRes = await oauthRegisterAction({
      request: new Request(`${ORIGIN}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Antigravity', redirect_uris: [redirectUri] }),
      }),
      env,
    });
    expect(regRes.status).toBe(201);
    const { client_id: clientId } = z.looseObject({ client_id: z.string() }).parse(await regRes.json());

    // 4. Describe + approve consent with PKCE S256.
    const verifier = 'a'.repeat(64);
    const challenge = await pkceChallenge(verifier);
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz-state',
      scope: 'ghostbuild',
    });
    const describeRes = await oauthDescribeAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/describe?${query.toString()}`),
      env,
    });
    expect(describeRes.status).toBe(200);
    expect(
      z.object({ clientName: z.string(), redirectHost: z.string(), scope: z.string() }).parse(await describeRes.json()),
    ).toEqual({
      clientName: 'Antigravity',
      redirectHost: '127.0.0.1:49152',
      scope: 'ghostbuild',
    });

    const approveRes = await oauthApproveAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state: 'xyz-state',
          scope: 'ghostbuild',
          decision: 'allow',
        }),
      }),
      env,
    });
    expect(approveRes.status).toBe(200);
    const { redirectTo } = z.object({ redirectTo: z.string() }).parse(await approveRes.json());
    const callbackUrl = new URL(redirectTo);
    expect(callbackUrl.origin).toBe('http://127.0.0.1:49152');
    expect(callbackUrl.searchParams.get('state')).toBe('xyz-state');
    const code = callbackUrl.searchParams.get('code')!;
    expect(code).toMatch(/^gbc_/);

    // 5. Token exchange with valid PKCE verifier succeeds, records token in Settings, and blocks replay.
    const tokenRes = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        }).toString(),
      }),
      env,
    });
    expect(tokenRes.status).toBe(200);
    const { access_token: accessToken } = z
      .looseObject({ access_token: z.string(), token_type: z.literal('Bearer') })
      .parse(await tokenRes.json());

    const replayRes = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        }).toString(),
      }),
      env,
    });
    expect(replayRes.status).toBe(400);

    const savedTokens = await listCommandLineTokens(db, alice.id);
    expect(savedTokens.map((t) => t.label)).toContain('Antigravity (MCP)');

    // 6. MCP Streamable HTTP requests with the OAuth Bearer token.
    type McpTestRpc = {
      jsonrpc: '2.0';
      id?: number;
      method: string;
      params?:
        | { protocolVersion: string; clientInfo: { name: string; version: string } }
        | {
            name: string;
            arguments: { project?: string; name?: string; files?: Array<{ path: string; content: string }> };
          };
    };
    const callMcp = (body: McpTestRpc) =>
      mcpAction({
        request: new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env,
      });

    const initRes = await callMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'antigravity', version: '1.0' } },
    });
    expect(initRes.status).toBe(200);
    const initJson = z
      .object({
        result: z.looseObject({
          protocolVersion: z.string(),
          serverInfo: z.object({ name: z.string(), title: z.string(), version: z.string() }),
          instructions: z.string(),
        }),
      })
      .parse(await initRes.json());
    expect(initJson.result.protocolVersion).toBe('2025-06-18');
    expect(initJson.result.serverInfo.name).toBe('ghostbuild');

    // Notifications return 202 Accepted with empty body.
    const notifRes = await callMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notifRes.status).toBe(202);

    // tools/list returns our 8 minimalist tools.
    const toolsRes = await callMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolsJson = z
      .object({ result: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) })
      .parse(await toolsRes.json());
    expect(toolsJson.result.tools.map((tool) => tool.name)).toEqual([
      'list_projects',
      'create_project',
      'list_files',
      'read_file',
      'push_files',
      'get_deploy_status',
      'get_runtime_logs',
      'manage_project',
    ]);

    // tools/call list_projects returns Alice's project with live URL & deploy status.
    const listRes = await callMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_projects', arguments: {} },
    });
    const listText = z
      .object({ result: z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })) }) })
      .parse(await listRes.json()).result.content[0]!.text;
    expect(listText).toContain('alice/palette-studio');
    expect(listText).toContain('https://cc-palette-studio-11111111.ghostbuild.dev');

    // tools/call get_deploy_status returns latest deploy run.
    const statusRes = await callMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_deploy_status', arguments: { project: 'alice/palette-studio' } },
    });
    const statusText = z
      .object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) })
      .parse(await statusRes.json()).result.content[0]!.text;
    expect(statusText).toContain('"state": "succeeded"');

    // tools/call create_project refuses committing .env secret files.
    const envBlockRes = await callMcp({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'create_project',
        arguments: { name: 'leaked', files: [{ path: '.env', content: 'API_KEY=secret' }] },
      },
    });
    const envBlockJson = z
      .object({
        result: z.object({ isError: z.optional(z.boolean()), content: z.array(z.object({ text: z.string() })) }),
      })
      .parse(await envBlockRes.json());
    expect(envBlockJson.result.isError).toBe(true);
    expect(envBlockJson.result.content[0]!.text).toContain('.env');

    // GET /mcp returns 405 when authenticated; DELETE returns 204.
    const getRes = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } }),
      env,
    });
    expect(getRes.status).toBe(405);
    const delRes = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, { method: 'DELETE', headers: { authorization: `Bearer ${accessToken}` } }),
      env,
    });
    expect(delRes.status).toBe(204);
  });

  it('supports SQL search + cursor pagination on public list_projects, deep paths, full build logs, older deploymentId lookup, and >200 log limits', async () => {
    const { db, env: baseEnv, alice } = await setupWorld();
    const env = { ...baseEnv, CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
    // Mint a bearer token via command-line tokens for MCP calls.
    const { createCommandLineToken } = await import('~/lib/cloudflare/data/command-line-tokens.server');
    const accessToken = (await createCommandLineToken(db, alice.id, 'mcp-test')).token;

    type TestToolArgs = {
      public?: boolean;
      query?: string;
      cursor?: string;
      project?: string;
      path?: string;
      includeLog?: boolean;
      deploymentId?: string;
      files?: Array<{ path: string; content: string }>;
      message?: string;
      limit?: number;
    };

    const callTool = async (name: string, args: TestToolArgs) => {
      const response = await mcpAction({
        request: new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        }),
        env,
      });
      return z
        .object({
          result: z.object({
            isError: z.optional(z.boolean()),
            content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
          }),
        })
        .parse(await response.json()).result;
    };

    const publicListSchema = z.object({
      count: z.number(),
      projects: z.array(z.looseObject({ project: z.string() })),
      nextCursor: z.nullable(z.string()),
    });
    const deployStatusSchema = z.object({
      deployments: z.array(z.looseObject({ id: z.string() })),
      buildLog: z.string(),
    });

    // Seed 65 newer public projects so Palette Studio (created_at=1) sits past the old 60-row cap.
    for (let i = 0; i < 65; i += 1) {
      const id = `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`;
      await db
        .prepare(
          `INSERT INTO org_projects
            (id, org_id, connection_id, name, slug, artifact_repo, created_from, visibility, default_branch, created_by, created_at)
           VALUES (?, 'org-alice', 'conn-alice', ?, ?, ?, 'zip', 'public', 'main', ?, ?)`,
        )
        .bind(id, `Public App ${i}`, `public-app-${i}`, `t-pub-${i}`, alice.id, 100 + i)
        .run();
    }

    // 1. list_projects(public: true, query) searches D1 directly and finds Palette Studio past #60.
    const searchResult = await callTool('list_projects', { public: true, query: 'alice/palette-studio' });
    expect(searchResult.isError).toBeUndefined();
    const searchPayload = publicListSchema.parse(JSON.parse(searchResult.content[0]!.text));
    expect(searchPayload.projects.map((item) => item.project)).toEqual(['alice/palette-studio']);

    // 2. list_projects(public: true) paginates with nextCursor across pages without silently stopping at 50/60.
    const page1 = publicListSchema.parse(
      JSON.parse((await callTool('list_projects', { public: true })).content[0]!.text),
    );
    expect(page1.nextCursor).toBeTruthy();
    const page2 = publicListSchema.parse(
      JSON.parse((await callTool('list_projects', { public: true, cursor: page1.nextCursor! })).content[0]!.text),
    );
    expect(page2.projects.length).toBeGreaterThan(0);
    expect(new Set([...page1.projects, ...page2.projects].map((item) => item.project)).size).toBe(
      page1.projects.length + page2.projects.length,
    );

    // 3. Seed 10 more deployments (total 11) so the oldest deployment is outside the old limit=8 window, and return full >16 KB log.
    const oldestRuns = await db
      .prepare('SELECT id FROM project_deployments WHERE project_id = ? ORDER BY created_at ASC LIMIT 1')
      .bind('11111111-1111-4111-8111-111111111111')
      .first<{ id: string }>();
    for (let i = 0; i < 10; i += 1) {
      const dep = await claimDeployment(db, {
        projectId: '11111111-1111-4111-8111-111111111111',
        userId: alice.id,
        defaultBranch: 'main',
        branch: 'main',
        commit: `${String(i).padStart(2, '0')}${'b'.repeat(38)}`,
        now: 10_000 + i * 1_000,
      });
      await reportDeployment(db, {
        id: dep.deployment.id,
        userId: alice.id,
        state: 'succeeded',
        now: 10_500 + i * 1_000,
      });
    }
    const longBuildLog = `HEAD_MARKER\n${'log-line\n'.repeat(3_000)}TAIL_MARKER`;
    expect(longBuildLog.length).toBeGreaterThan(16_000);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/v1/projects/deploy-log')) {
          return new Response(longBuildLog, { status: 200 });
        }
        if (url.includes('/v1/projects/blob')) {
          return Response.json({
            path: new URL(url).searchParams.get('path'),
            binary: false,
            text: 'ok',
            truncated: false,
          });
        }
        if (url.includes('/v1/projects/commit')) {
          return Response.json(
            { commit: 'c'.repeat(40), branch: 'main', unchanged: false, deployable: false },
            { status: 201 },
          );
        }
        return new Response('not found', { status: 404 });
      }),
    );

    const oldLogRes = await callTool('get_deploy_status', {
      project: 'alice/palette-studio',
      includeLog: true,
      deploymentId: oldestRuns!.id,
    });
    expect(oldLogRes.isError).toBeUndefined();
    const oldLogPayload = deployStatusSchema.parse(JSON.parse(oldLogRes.content[0]!.text));
    expect(oldLogPayload.deployments.length).toBe(11);
    expect(oldLogPayload.buildLog).toContain('HEAD_MARKER');
    expect(oldLogPayload.buildLog).toContain('TAIL_MARKER');
    expect(oldLogPayload.buildLog.length).toBe(longBuildLog.length);

    // Unknown deploymentId fails visibly instead of silently omitting buildLog.
    const missingDepRes = await callTool('get_deploy_status', {
      project: 'alice/palette-studio',
      includeLog: true,
      deploymentId: '99999999-9999-4999-8999-999999999999',
    });
    expect(missingDepRes.isError).toBe(true);

    // 4. read_file and push_files accept >300-char paths, >200 files, and >500-char commit messages.
    const deepPath = `packages/${'nested/'.repeat(50)}file.ts`;
    expect(deepPath.length).toBeGreaterThan(300);
    const readDeep = await callTool('read_file', { project: 'alice/palette-studio', path: deepPath });
    expect(readDeep.isError).toBeUndefined();

    const manyFiles = Array.from({ length: 210 }, (_, idx) => ({
      path: `src/generated/item-${idx}.ts`,
      content: `export const n = ${idx};\n`,
    }));
    const longMessage = `Refactor\n\n${'Detailed explanation of changes. '.repeat(25)}`;
    expect(longMessage.length).toBeGreaterThan(500);
    const pushMany = await callTool('push_files', {
      project: 'alice/palette-studio',
      files: manyFiles,
      message: longMessage,
    });
    expect(pushMany.isError).toBeUndefined();

    // 5. get_runtime_logs rejects out-of-range limits explicitly instead of silently clamping to 200.
    const badLogs = await callTool('get_runtime_logs', { project: 'alice/palette-studio', limit: 2_001 });
    expect(badLogs.isError).toBe(true);
    expect(badLogs.content[0]!.text).toContain('2000');
  });

  it('resolves Claude CIMD metadata even if upstream WAF blocks Worker fetch (403 fallback)', async () => {
    const { env, cookie } = await setupWorld();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Just a moment...', { status: 403 })),
    );

    const clientId = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const verifier = 'b'.repeat(64);
    const challenge = await pkceChallenge(verifier);
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'claude-state',
      scope: 'ghostbuild',
      resource: `${ORIGIN}/mcp`,
    });

    const describeRes = await oauthDescribeAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/describe?${query.toString()}`),
      env,
    });
    expect(describeRes.status).toBe(200);
    expect(await describeRes.json()).toEqual({
      clientName: 'Claude',
      redirectHost: 'claude.ai',
      scope: 'ghostbuild',
    });

    // Rejects mismatched redirect URI even on the fallback client.
    const badRedirectQuery = new URLSearchParams(query);
    badRedirectQuery.set('redirect_uri', 'https://evil.example/cb');
    const badRes = await oauthDescribeAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/describe?${badRedirectQuery.toString()}`),
      env,
    });
    expect(badRes.status).toBe(400);

    const approveRes = await oauthApproveAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state: 'claude-state',
          scope: 'ghostbuild',
          resource: `${ORIGIN}/mcp`,
          decision: 'allow',
        }),
      }),
      env,
    });
    expect(approveRes.status).toBe(200);
    const { redirectTo } = z.object({ redirectTo: z.string() }).parse(await approveRes.json());
    const code = new URL(redirectTo).searchParams.get('code')!;

    const tokenRes = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        }).toString(),
      }),
      env,
    });
    expect(tokenRes.status).toBe(200);
  });
});
