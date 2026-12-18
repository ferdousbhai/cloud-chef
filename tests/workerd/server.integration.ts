/// <reference types="@cloudflare/vitest-plugin/types" />

import { exports, env } from 'cloudflare:workers';
import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

type WorkerdTestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const rootWorker = exports as unknown as { default: Fetcher };
const testEnv = env as unknown as WorkerdTestEnv;

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

describe('root Worker in workerd', () => {
  it('dispatches the health route with application security headers', async () => {
    const response = await rootWorker.default.fetch('https://cloudchef.test/api/health');

    expect(response.status).toBe(200);
    expect(response.headers.has('Cross-Origin-Opener-Policy')).toBe(false);
    expect(response.headers.has('Cross-Origin-Embedder-Policy')).toBe(false);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    await expect(response.json()).resolves.toMatchObject({ status: 'healthy' });
  });

  it('enforces route methods and API cache policy', async () => {
    const response = await rootWorker.default.fetch('https://cloudchef.test/api/health', { method: 'POST' });

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ error: 'Method not allowed' });
  });

  it('loads only the root identity and Cloudflare connection bindings', async () => {
    const migration = await testEnv.DB.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1').first<{
      name: string;
    }>();
    expect(migration?.name).toBe(testEnv.TEST_MIGRATIONS.at(-1)?.name);
  });

  it('exposes deployment metadata through the Worker entrypoint', async () => {
    const response = await rootWorker.default.fetch('https://cloudchef.test/api/version');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      sha: 'workerd-test-sha',
      oauthConfigured: true,
    });
  });

  it('serves RFC 9728 / RFC 8414 /mcp discovery metadata, CORS preflights, and /mcp/ without redirect', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/mcp',
      '/.well-known/openid-configuration',
      '/.well-known/openid-configuration/mcp',
    ]) {
      const getRes = await rootWorker.default.fetch(`https://cloudchef.test${path}`);
      expect(getRes.status, path).toBe(200);
      expect(getRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

      const optRes = await rootWorker.default.fetch(`https://cloudchef.test${path}`, { method: 'OPTIONS' });
      expect(optRes.status, `OPTIONS ${path}`).toBe(204);
      expect(optRes.headers.get('Access-Control-Expose-Headers')).toContain('WWW-Authenticate');
    }

    const trailingSlashPost = await rootWorker.default.fetch('https://cloudchef.test/mcp/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(trailingSlashPost.status).toBe(401);
    expect(trailingSlashPost.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(trailingSlashPost.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource');
  });

  it('advertises agent discovery via Accept: text/markdown and MCP server cards', async () => {
    const mdHome = await rootWorker.default.fetch('https://cloudchef.test/', {
      headers: { accept: 'text/markdown' },
    });
    expect(mdHome.status).toBe(200);
    expect(mdHome.headers.get('Content-Type')).toContain('text/markdown');
    expect(mdHome.headers.get('Link')).toContain('</llms.txt>; rel="describedby"');
    expect(mdHome.headers.get('Link')).toContain('</.well-known/mcp/server-card.json>; rel="service-desc"');
    expect(mdHome.headers.get('Vary')).toContain('Accept');
    expect(await mdHome.text()).toContain('https://ghostbuild.dev/mcp');

    for (const cardPath of ['/.well-known/mcp/server-card.json', '/.well-known/mcp.json']) {
      const cardRes = await rootWorker.default.fetch(`https://cloudchef.test${cardPath}`);
      expect(cardRes.status, cardPath).toBe(200);
      expect(cardRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
      await expect(cardRes.json()).resolves.toMatchObject({
        name: 'ghostbuild',
        endpoint: 'https://ghostbuild.dev/mcp',
        transport: 'streamable-http',
      });

      const cardOpt = await rootWorker.default.fetch(`https://cloudchef.test${cardPath}`, { method: 'OPTIONS' });
      expect(cardOpt.status, `OPTIONS ${cardPath}`).toBe(204);
    }
  });
});
