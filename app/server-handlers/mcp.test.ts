import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { createAuthSession } from '~/lib/.server/auth';
import { listCommandLineTokens, revokeCommandLineToken } from '~/lib/cloudflare/data/command-line-tokens.server';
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
  it('validates redirect URIs safely for desktop apps, Chrome extensions, Gemini, and web clients', () => {
    expect(isAllowedMcpRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('https://oauth-redirect.googleusercontent.com/r/ghostbuild')).toBe(true);
    expect(isAllowedMcpRedirectUri('https://vertexaisearch.cloud.google.com/oauth-redirect')).toBe(true);
    expect(isAllowedMcpRedirectUri('chrome-extension://abcdefghijklmnopabcdefghijklmnop/callback.html')).toBe(true);
    expect(isAllowedMcpRedirectUri('http://127.0.0.1:43210/oauth/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('http://localhost:8787/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('antigravity://oauth/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('gemini://oauth/callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('codex://callback')).toBe(true);
    expect(isAllowedMcpRedirectUri('vscode-insiders://oauth/callback')).toBe(true);

    expect(isAllowedMcpRedirectUri('chrome-extension:///callback')).toBe(false);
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

    // tools/list returns our 11 mobile-ready tools.
    const toolsRes = await callMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolsJson = z
      .object({ result: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) })
      .parse(await toolsRes.json());
    expect(toolsJson.result.tools.map((tool) => tool.name)).toEqual([
      'list_projects',
      'create_project',
      'list_files',
      'read_file',
      'search_files',
      'edit_files',
      'push_files',
      'get_deploy_status',
      'get_runtime_logs',
      'inspect_project',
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
      prefix?: string;
      startLine?: number;
      endLine?: number;
      includeLog?: boolean;
      deploymentId?: string;
      commit?: string;
      waitSeconds?: number;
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
            oid: '1'.repeat(40),
            size: 16,
            binary: false,
            content: 'line1\nline2\nline3',
            truncated: false,
          });
        }
        if (url.includes('/v1/projects/tree')) {
          return Response.json({
            commit: {
              hash: 'd'.repeat(40),
              message: 'init',
              author: { name: 'Alice', email: 'alice@example.com' },
              committedAt: 1,
              parents: [],
            },
            files: [
              { path: 'index.html', mode: '100644', oid: '2'.repeat(40) },
              { path: 'src/app.ts', mode: '100644', oid: '3'.repeat(40) },
              { path: 'src/lib/util.ts', mode: '100644', oid: '4'.repeat(40) },
            ],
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

    // 4. read_file returns real AccountRuntimeBlob `content` (with line slicing), list_files supports prefix + commit,
    // and push_files accepts >300-char paths, >200 files, and >500-char commit messages.
    const deepPath = `packages/${'nested/'.repeat(50)}file.ts`;
    expect(deepPath.length).toBeGreaterThan(300);
    const readDeep = await callTool('read_file', { project: 'alice/palette-studio', path: deepPath });
    expect(readDeep.isError).toBeUndefined();
    const readPayload = z
      .object({ content: z.string(), totalLines: z.number(), size: z.number() })
      .parse(JSON.parse(readDeep.content[0]!.text));
    expect(readPayload.content).toBe('line1\nline2\nline3');
    expect(readPayload.totalLines).toBe(3);

    const readSlice = await callTool('read_file', {
      project: 'alice/palette-studio',
      path: deepPath,
      startLine: 2,
      endLine: 2,
    });
    expect(readSlice.isError).toBeUndefined();
    expect(
      z
        .object({ content: z.string(), startLine: z.number(), endLine: z.number() })
        .parse(JSON.parse(readSlice.content[0]!.text)),
    ).toEqual({
      content: 'line2',
      startLine: 2,
      endLine: 2,
    });

    const filteredTree = await callTool('list_files', { project: 'alice/palette-studio', prefix: 'src/' });
    expect(filteredTree.isError).toBeUndefined();
    expect(
      z
        .object({ commit: z.string(), count: z.number(), files: z.array(z.string()) })
        .parse(JSON.parse(filteredTree.content[0]!.text)),
    ).toEqual({
      commit: 'ddddddd',
      count: 2,
      files: ['src/app.ts', 'src/lib/util.ts'],
    });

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

  it('infers Gemini and Chrome extension client names, accepts long Google state, and auto-includes failure build logs', async () => {
    const { db, env: baseEnv, alice, cookie } = await setupWorld();
    const env = { ...baseEnv, CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: btoa('0'.repeat(32)) };

    // Gemini Google redirect URIs infer client_name = "Gemini"
    for (const uri of [
      'https://oauth-redirect.googleusercontent.com/r/ghostbuild',
      'https://vertexaisearch.cloud.google.com/oauth-redirect',
    ]) {
      const regRes = await oauthRegisterAction({
        request: new Request(`${ORIGIN}/oauth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ redirect_uris: [uri] }),
        }),
        env,
      });
      expect(regRes.status).toBe(201);
      const reg = z.looseObject({ client_id: z.string(), client_name: z.string() }).parse(await regRes.json());
      expect(reg.client_name).toBe('Gemini');

      // Long Google OAuth state (>1024 chars) is accepted on approve.
      const longState = 'g'.repeat(2_048);
      const challenge = await pkceChallenge('c'.repeat(64));
      const approveRes = await oauthApproveAuthorizeAction({
        request: new Request(`${ORIGIN}/api/oauth/authorize/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
          body: JSON.stringify({
            client_id: reg.client_id,
            redirect_uri: uri,
            response_type: 'code',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            state: longState,
            scope: 'ghostbuild',
            resource: `${ORIGIN}/mcp`,
            decision: 'allow',
          }),
        }),
        env,
      });
      expect(approveRes.status).toBe(200);
      const { redirectTo } = z.object({ redirectTo: z.string() }).parse(await approveRes.json());
      expect(new URL(redirectTo).searchParams.get('state')).toBe(longState);
    }

    // Chrome extension redirect URI infers "Chrome extension".
    const extReg = await oauthRegisterAction({
      request: new Request(`${ORIGIN}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/oauth.html'] }),
      }),
      env,
    });
    expect(extReg.status).toBe(201);
    expect(z.looseObject({ client_name: z.string() }).parse(await extReg.json()).client_name).toBe('Chrome extension');

    // Failed deploy auto-includes build log tail and failureStage without requiring includeLog=true.
    const { createCommandLineToken } = await import('~/lib/cloudflare/data/command-line-tokens.server');
    const accessToken = (await createCommandLineToken(db, alice.id, 'gemini-test')).token;
    const failedAt = Date.now() + 10_000;
    const failedDep = await claimDeployment(db, {
      projectId: '11111111-1111-4111-8111-111111111111',
      userId: alice.id,
      defaultBranch: 'main',
      branch: 'main',
      commit: 'f'.repeat(40),
      now: failedAt,
    });
    await reportDeployment(db, {
      id: failedDep.deployment.id,
      userId: alice.id,
      state: 'failed',
      failureStage: 'build',
      reason: 'vite build failed',
      now: failedAt + 1_000,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Error: Cannot find module ./missing\n', { status: 200 })),
    );

    const statusRes = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_deploy_status', arguments: { project: 'alice/palette-studio' } },
        }),
      }),
      env,
    });
    const statusJson = z
      .object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) })
      .parse(await statusRes.json());
    const parsedStatus = z
      .looseObject({
        buildLog: z.string(),
        deployments: z.array(z.looseObject({ failureStage: z.nullable(z.string()) })),
      })
      .parse(JSON.parse(statusJson.result.content[0]!.text));
    expect(parsedStatus.buildLog).toContain('Cannot find module ./missing');
    expect(parsedStatus.deployments[0]?.failureStage).toBe('build');

    // JSON-RPC notification with id: null returns 202 Accepted.
    const nullNotif = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: null, method: 'notifications/initialized' }),
      }),
      env,
    });
    expect(nullNotif.status).toBe(202);
  });

  it('supports confidential DCR secrets (client_secret_basic/post), rotating refresh tokens, and Settings revocation cascade', async () => {
    const { db, env, alice, cookie } = await setupWorld();
    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/ghostbuild';

    // 1. Metadata advertises refresh_token and client_secret_basic.
    const asm = z
      .looseObject({
        grant_types_supported: z.array(z.string()),
        token_endpoint_auth_methods_supported: z.array(z.string()),
      })
      .parse(
        await oauthAuthorizationServerMetadataAction({
          request: new Request(`${ORIGIN}/.well-known/oauth-authorization-server/mcp`),
        }).json(),
      );
    expect(asm.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(asm.token_endpoint_auth_methods_supported).toEqual(['none', 'client_secret_post', 'client_secret_basic']);

    // 2. DCR with client_secret_basic issues a client_secret.
    const regRes = await oauthRegisterAction({
      request: new Request(`${ORIGIN}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: 'client_secret_basic',
        }),
      }),
      env,
    });
    expect(regRes.status).toBe(201);
    const reg = z
      .looseObject({
        client_id: z.string(),
        client_secret: z.string(),
        client_name: z.string(),
        grant_types: z.array(z.string()),
        token_endpoint_auth_method: z.string(),
      })
      .parse(await regRes.json());
    expect(reg.client_name).toBe('Gemini');
    expect(reg.client_secret).toMatch(/^gb_mcps_/);
    expect(reg.grant_types).toEqual(['authorization_code', 'refresh_token']);

    // 3. Approve + exchange code using HTTP Basic client authentication.
    const verifier = 'v'.repeat(64);
    const challenge = await pkceChallenge(verifier);
    const approveRes = await oauthApproveAuthorizeAction({
      request: new Request(`${ORIGIN}/api/oauth/authorize/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({
          client_id: reg.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state: 'gem-state',
          scope: 'ghostbuild',
          resource: `${ORIGIN}/mcp`,
          decision: 'allow',
        }),
      }),
      env,
    });
    const code = new URL(
      z.object({ redirectTo: z.string() }).parse(await approveRes.json()).redirectTo,
    ).searchParams.get('code')!;

    const basicHeader = `Basic ${btoa(`${encodeURIComponent(reg.client_id)}:${encodeURIComponent(reg.client_secret)}`)}`;
    const tokenRes = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicHeader },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`,
        }).toString(),
      }),
      env,
    });
    expect(tokenRes.status).toBe(200);
    const pair1 = z
      .looseObject({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number() })
      .parse(await tokenRes.json());
    expect(pair1.refresh_token).toMatch(/^gbr_/);
    expect(await listCommandLineTokens(db, alice.id)).toHaveLength(1);

    // 4. Refresh with wrong client_secret fails 401 without burning the refresh token.
    const badSecretRefresh = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: pair1.refresh_token,
          client_id: reg.client_id,
          client_secret: 'wrong',
        }).toString(),
      }),
      env,
    });
    expect(badSecretRefresh.status).toBe(401);

    // 5. Valid refresh rotates both access & refresh tokens in place (still 1 row in Settings) and retires old tokens.
    const refreshRes = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicHeader },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: pair1.refresh_token,
          resource: `${ORIGIN}/mcp`,
        }).toString(),
      }),
      env,
    });
    expect(refreshRes.status).toBe(200);
    const pair2 = z.looseObject({ access_token: z.string(), refresh_token: z.string() }).parse(await refreshRes.json());
    expect(pair2.access_token).not.toBe(pair1.access_token);
    expect(pair2.refresh_token).not.toBe(pair1.refresh_token);
    const tokensAfterRefresh = await listCommandLineTokens(db, alice.id);
    expect(tokensAfterRefresh).toHaveLength(1);

    // Old refresh token cannot be replayed; old access token no longer works; new access token works.
    const replayRefresh = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicHeader },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: pair1.refresh_token }).toString(),
      }),
      env,
    });
    expect(replayRefresh.status).toBe(400);

    const oldAccessCheck = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${pair1.access_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
    });
    expect(oldAccessCheck.status).toBe(401);

    const newAccessCheck = await mcpAction({
      request: new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${pair2.access_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
    });
    expect(newAccessCheck.status).toBe(200);

    // 6. Revoking the token in Settings cascades to invalidate the refresh token too.
    expect(await revokeCommandLineToken(db, alice.id, tokensAfterRefresh[0]!.id)).toBe(true);
    const afterRevokeRefresh = await oauthTokenAction({
      request: new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicHeader },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: pair2.refresh_token }).toString(),
      }),
      env,
    });
    expect(afterRevokeRefresh.status).toBe(400);
  });

  it('supports search_files, surgical edit_files, inspect_project, and mobile manage_project actions', async () => {
    const { db, env: baseEnv, alice } = await setupWorld();
    const env = { ...baseEnv, CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
    const { createCommandLineToken } = await import('~/lib/cloudflare/data/command-line-tokens.server');
    const accessToken = (await createCommandLineToken(db, alice.id, 'mobile-test')).token;

    let committedBody: string | null = null;
    let restoredBody: string | null = null;
    let searchStatus = 200;
    let blobReadCount = 0;
    let legacyCommitMode = false;
    const commitHashA = 'a'.repeat(40);
    const commitHashB = 'b'.repeat(40);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/v1/projects/search')) {
          if (searchStatus !== 200) {
            return new Response('Not found', { status: searchStatus });
          }
          return Response.json({
            commit: commitHashB,
            ref: 'main',
            query: 'price',
            truncated: false,
            scannedFiles: 3,
            skippedFiles: 0,
            matches: [{ path: 'src/App.tsx', line: 2, text: 'const price = "$10";' }],
          });
        }
        if (url.includes('/v1/projects/overview')) {
          return Response.json({
            commit: commitHashB,
            ref: 'main',
            totalFiles: 2,
            files: ['index.html', 'package.json'],
            truncated: false,
            keyFiles: { 'package.json': { content: '{"name":"palette-studio"}', truncated: false } },
          });
        }
        if (url.includes('/v1/projects/blobs')) {
          return Response.json({
            commit: commitHashB,
            ref: 'main',
            files: [
              {
                path: 'index.html',
                oid: '1'.repeat(40),
                size: 12,
                binary: false,
                truncated: false,
                content: '<h1>Hi</h1>',
              },
              { path: 'missing.ts', missing: true },
            ],
          });
        }
        if (url.includes('/v1/projects/tree')) {
          return Response.json({
            commit: { hash: commitHashB },
            files: [{ path: 'src/price-card.tsx' }, { path: 'index.html' }],
          });
        }
        if (url.includes('/v1/projects/blob')) {
          blobReadCount += 1;
          return Response.json({
            path: 'src/App.tsx',
            oid: '1'.repeat(40),
            size: 64,
            binary: false,
            truncated: false,
            content: 'const title = "Shop";\nconst price = "$10";\nconst note = "Shop";\n',
          });
        }
        if (url.includes('/v1/projects/commit-diff')) {
          return Response.json({
            commit: { hash: commitHashA, message: 'Initial' },
            parent: null,
            totalChanged: 1,
            files: [
              { path: 'src/App.tsx', status: 'added', before: null, after: 'hi', binary: false, truncated: false },
            ],
          });
        }
        if (url.includes('/v1/projects/commits')) {
          return Response.json({
            commits: [
              {
                hash: commitHashB,
                message: 'Second',
                author: { name: 'Alice', email: 'alice@example.com' },
                committedAt: 1_700_000_100,
                parents: [commitHashA],
              },
              {
                hash: commitHashA,
                message: 'Initial',
                author: { name: 'Alice', email: 'alice@example.com' },
                committedAt: 1_700_000_000,
                parents: [],
              },
            ],
          });
        }
        if (url.includes('/v1/projects/commit')) {
          committedBody = String(init?.body ?? '');
          const parsedBody = z
            .looseObject({ edits: z.optional(z.array(z.looseObject({ path: z.string() }))) })
            .safeParse(JSON.parse(committedBody));
          const hasEdits = Boolean(parsedBody.success && parsedBody.data.edits);
          if (legacyCommitMode && hasEdits) {
            return Response.json(
              { error: 'Provide orgProjectId and at least one file or deletePath.' },
              { status: 400 },
            );
          }
          return Response.json(
            {
              commit: 'e'.repeat(40),
              branch: 'main',
              unchanged: false,
              deployable: true,
              editedFiles: hasEdits ? [{ path: 'src/App.tsx', replacements: 3 }] : undefined,
            },
            { status: 201 },
          );
        }
        if (url.includes('/v1/projects/restore')) {
          restoredBody = String(init?.body ?? '');
          return Response.json(
            { oldCommit: commitHashB, newCommit: 'c'.repeat(40), sourceCommit: commitHashA },
            { status: 202 },
          );
        }
        if (url.includes('/v1/projects/branches')) {
          return Response.json({ defaultBranch: 'main', branches: [{ name: 'main', commit: commitHashB }] });
        }
        return new Response('not found', { status: 404 });
      }),
    );

    type MobileToolArgs = {
      project: string;
      query?: string;
      paths?: string[];
      edits?: Array<{ path: string; oldText: string; newText: string; replaceAll?: boolean }>;
      message?: string;
      what?: string;
      commit?: string;
      action?: string;
      body?: string;
    };

    const callTool = async (name: string, args: MobileToolArgs) => {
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

    // 1. search_files hits runtime search and returns structured matches.
    const searchRes = await callTool('search_files', { project: 'alice/palette-studio', query: 'price' });
    expect(searchRes.isError).toBeUndefined();
    expect(searchRes.content[0]!.text).toContain('src/App.tsx');

    // Batch read_file reads multiple paths in one /v1/projects/blobs call.
    const batchRead = await callTool('read_file', {
      project: 'alice/palette-studio',
      paths: ['index.html', 'missing.ts'],
    });
    expect(batchRead.isError).toBeUndefined();
    expect(batchRead.content[0]!.text).toContain('<h1>Hi</h1>');
    expect(batchRead.content[0]!.text).toContain('"missing": true');

    // Graceful fallback when runtime returns 404 for /v1/projects/search.
    searchStatus = 404;
    const fallbackSearch = await callTool('search_files', { project: 'alice/palette-studio', query: 'price' });
    expect(fallbackSearch.isError).toBeUndefined();
    expect(fallbackSearch.content[0]!.text).toContain('src/price-card.tsx');
    searchStatus = 200;

    // 2a. edit_files fast path sends surgical edits directly in one /v1/projects/commit hop (0 /v1/projects/blob reads).
    blobReadCount = 0;
    const fastEdited = await callTool('edit_files', {
      project: 'alice/palette-studio',
      edits: [
        { path: 'src/App.tsx', oldText: '"$10"', newText: '"$& / $1 / €20"' },
        { path: 'src/App.tsx', oldText: 'Shop', newText: 'Store', replaceAll: true },
      ],
      message: 'Update currency and brand',
    });
    expect(fastEdited.isError).toBeUndefined();
    expect(blobReadCount).toBe(0);
    expect(JSON.parse(committedBody ?? '{}')).toMatchObject({
      branch: 'main',
      message: 'Update currency and brand',
      edits: [
        { path: 'src/App.tsx', oldText: '"$10"', newText: '"$& / $1 / €20"' },
        { path: 'src/App.tsx', oldText: 'Shop', newText: 'Store', replaceAll: true },
      ],
    });

    // 2b. Legacy runtime fallback rejects ambiguous oldText unless replaceAll=true, and preserves `$&` / `$1` verbatim.
    legacyCommitMode = true;
    const ambiguous = await callTool('edit_files', {
      project: 'alice/palette-studio',
      edits: [{ path: 'src/App.tsx', oldText: 'Shop', newText: 'Store' }],
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0]!.text).toContain('2 matches');

    const edited = await callTool('edit_files', {
      project: 'alice/palette-studio',
      edits: [
        { path: 'src/App.tsx', oldText: '"$10"', newText: '"$& / $1 / €20"' },
        { path: 'src/App.tsx', oldText: 'Shop', newText: 'Store', replaceAll: true },
      ],
      message: 'Update currency and brand',
    });
    expect(edited.isError).toBeUndefined();
    expect(JSON.parse(committedBody ?? '{}')).toMatchObject({
      branch: 'main',
      message: 'Update currency and brand',
      files: [
        {
          path: 'src/App.tsx',
          content: 'const title = "Store";\nconst price = "$& / $1 / €20";\nconst note = "Store";\n',
        },
      ],
    });
    legacyCommitMode = false;

    // 3. inspect_project reads overview, commits, commit_diff (resolving short 7-char prefix), branches, and threads.
    const overviewRes = await callTool('inspect_project', { project: 'alice/palette-studio', what: 'overview' });
    expect(overviewRes.isError).toBeUndefined();
    expect(overviewRes.content[0]!.text).toContain('palette-studio');
    expect(overviewRes.content[0]!.text).toContain('package.json');
    const commitsRes = await callTool('inspect_project', { project: 'alice/palette-studio', what: 'commits' });
    expect(commitsRes.isError).toBeUndefined();
    expect(commitsRes.content[0]!.text).toContain('"commit": "aaaaaaa"');

    const diffRes = await callTool('inspect_project', {
      project: 'alice/palette-studio',
      what: 'commit_diff',
      commit: 'aaaaaaa',
    });
    expect(diffRes.isError).toBeUndefined();
    expect(diffRes.content[0]!.text).toContain('src/App.tsx');

    const branchesRes = await callTool('inspect_project', { project: 'alice/palette-studio', what: 'branches' });
    expect(branchesRes.isError).toBeUndefined();
    expect(branchesRes.content[0]!.text).toContain('"defaultBranch":"main"');

    // 4. manage_project restores main using a short commit prefix, and handles comment threads.
    const restoreRes = await callTool('manage_project', {
      project: 'alice/palette-studio',
      action: 'restore_version',
      commit: 'aaaaaaa',
    });
    expect(restoreRes.isError).toBeUndefined();
    expect(JSON.parse(restoredBody ?? '{}')).toEqual({
      orgProjectId: '11111111-1111-4111-8111-111111111111',
      commit: commitHashA,
    });

    const createdThread = await callTool('manage_project', {
      project: 'alice/palette-studio',
      action: 'create_thread',
      body: 'Fix header alignment on mobile',
    });
    expect(createdThread.isError).toBeUndefined();
    const listThreads = await callTool('inspect_project', { project: 'alice/palette-studio', what: 'threads' });
    expect(listThreads.isError).toBeUndefined();
    expect(listThreads.content[0]!.text).toContain('Fix header alignment on mobile');
  });
});
