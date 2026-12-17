import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { keptStaticSite, publishStaticSite, readStaticSite, type StaticSite } from './static-publish';

const encoder = new TextEncoder();
const manifestSchema = z.object({ manifest: z.record(z.string(), z.object({ hash: z.string() })) });

/** A commit's files, each stored under its path as its blob id. */
function commit(contents: Record<string, string>, modes: Record<string, string> = {}) {
  return {
    files: Object.keys(contents).map((path) => ({ path, mode: modes[path] ?? '100644', oid: path })),
    read: async (oid: string) => encoder.encode(contents[oid] ?? ''),
  };
}

async function siteOf(contents: Record<string, string>, outputDir = '.', spa = false): Promise<StaticSite> {
  const site = await readStaticSite({ ...commit(contents), outputDir, spa });
  if (!site || 'refusal' in site) {
    throw new Error('The site should be one the Worker publishes itself.');
  }
  return site;
}

type Sent = { method: string; path: string; authorization: string | null; body: unknown };

/** Cloudflare's side of a publish: it wants the files in `buckets` (every file, one bucket, by default). */
function hosting(options: { buckets?: string[][]; answer?: (sent: Sent) => Response | undefined } = {}) {
  const sent: Sent[] = [];
  const send = async (path: string, init: RequestInit): Promise<Response> => {
    const body =
      init.body instanceof FormData
        ? Object.fromEntries(
            await Promise.all(
              [...init.body].map(async ([name, value]) => [
                name,
                value instanceof File ? { type: value.type, text: atob(await value.text()) } : JSON.parse(value),
              ]),
            ),
          )
        : JSON.parse(String(init.body));
    const request = {
      method: init.method ?? 'GET',
      path,
      authorization: new Headers(init.headers).get('authorization'),
      body,
    };
    sent.push(request);
    const answered = options.answer?.(request);
    if (answered) {
      return answered;
    }
    if (path.endsWith('/assets-upload-session')) {
      const hashes = Object.values(manifestSchema.parse(body).manifest).map((file) => file.hash);
      return Response.json({ result: { jwt: 'session', buckets: options.buckets ?? [hashes] } });
    }
    if (path.startsWith('/workers/assets/upload')) {
      return Response.json({ result: { jwt: 'finished' } }, { status: 201 });
    }
    return Response.json({ success: true, result: {} });
  };
  return { sent, send };
}

const publish = (site: StaticSite, contents: Record<string, string>, send: ReturnType<typeof hosting>['send']) => ({
  site,
  workerName: 'cc-demo-eb652428',
  kind: 'production' as const,
  alias: 'main',
  read: commit(contents).read,
  send,
  beforeLive: async () => undefined,
});

describe('readStaticSite', () => {
  it('publishes the site’s files, never its secrets, history or tooling', async () => {
    const site = await siteOf({
      'index.html': '<h1>hi</h1>',
      'css/site.css': 'a{}',
      '.well-known/security.txt': 'x',
      LICENSE: 'MIT',
      '.env': 'KEY=1',
      'api/.env.local': 'KEY=1',
      '.dev.vars': 'KEY=1',
      'ghostbuild.json': '{}',
      'node_modules/a/index.js': '1',
      'pnpm-lock.yaml': '',
      _headers: '/*\n  X-A: b\n',
      _redirects: '/old /new 301\n',
    });
    expect(site.files.map(({ path, type }) => [path, type])).toEqual([
      ['/index.html', 'text/html; charset=utf-8'],
      ['/css/site.css', 'text/css; charset=utf-8'],
      ['/.well-known/security.txt', 'text/plain; charset=utf-8'],
      ['/LICENSE', 'application/null'],
    ]);
    expect(site.headers).toBe('/*\n  X-A: b\n');
    expect(site.redirects).toBe('/old /new 301\n');
    expect(site.files.every((file) => /^[0-9a-f]{32}$/.test(file.hash))).toBe(true);
  });

  it('serves only the output folder when the project names one, and says when it isn’t there', async () => {
    const contents = { 'index.html': 'root', 'site/index.html': 'site', 'site/package-lock.json': '{}' };
    for (const outputDir of ['site', './site/']) {
      const site = await siteOf(contents, outputDir);
      expect(site.files.map((file) => file.path)).toEqual(['/index.html', '/package-lock.json']);
    }
    expect(await readStaticSite({ ...commit(contents), outputDir: 'dist', spa: false })).toEqual({
      refusal: 'Build output folder "dist" was not found. Check "output" in ghostbuild.json.',
    });
  });

  it('hashes the same bytes differently when they are served as another type', async () => {
    const site = await siteOf({ 'a.txt': 'same', 'b.txt': 'same', 'c.css': 'same' });
    const [a, b, c] = site.files.map((file) => file.hash);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('leaves links, .assetsignore and very large sites to the container', async () => {
    const contents = { 'index.html': 'x', link: 'index.html' };
    expect(await readStaticSite({ ...commit(contents, { link: '120000' }), outputDir: '.', spa: false })).toBeNull();
    expect(
      await readStaticSite({ ...commit({ 'index.html': 'x', '.assetsignore': '*.md' }), outputDir: '.', spa: false }),
    ).toBeNull();
    const many = Object.fromEntries(Array.from({ length: 2_001 }, (_, index) => [`${index}.txt`, 'x']));
    expect(await readStaticSite({ ...commit(many), outputDir: '.', spa: false })).toBeNull();
    const large = { files: ['a', 'b', 'c'].map((oid) => ({ path: `${oid}.bin`, mode: '100644', oid })) };
    const bytes = new Uint8Array(12 * 1024 * 1024);
    expect(await readStaticSite({ ...large, read: async () => bytes, outputDir: '.', spa: false })).toBeNull();
  });

  it('refuses a file larger than one published file can be', async () => {
    expect(
      await readStaticSite({
        files: [{ path: 'big.mp4', mode: '100644', oid: 'big' }],
        read: async () => new Uint8Array(25 * 1024 * 1024 + 1),
        outputDir: '.',
        spa: false,
      }),
    ).toEqual({ refusal: 'big.mp4 is larger than 25 MB, the most one published file can be.' });
  });

  it('keeps a site between steps, and tells it from a container’s settings', async () => {
    const site = await siteOf({ 'index.html': 'x', _headers: '/*\n' });
    expect(keptStaticSite(JSON.stringify(site))).toEqual(site);
    expect(keptStaticSite('/opt/cloudchef/publish/worker.config.json')).toBeNull();
    expect(keptStaticSite(null)).toBeNull();
  });
});

describe('publishStaticSite', () => {
  // The requests and settings `cf deploy --prebuilt` (1.0.0) sends for an assets-only Worker, recorded 2026-12-17.
  it('puts a site live with the requests cf sends', async () => {
    const contents = { 'index.html': '<h1>héllo</h1>', _headers: '/*\n  X-A: b\n', _redirects: '/old /new 301\n' };
    const site = await siteOf(contents);
    const { sent, send } = hosting();
    expect(await publishStaticSite(publish(site, contents, send))).toBe(1);

    const [file] = site.files;
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/workers/scripts/cc-demo-eb652428/assets-upload-session',
        authorization: null,
        body: { manifest: { '/index.html': { hash: file?.hash, size: 15 } } },
      },
      {
        method: 'POST',
        path: '/workers/assets/upload?base64=true',
        authorization: 'Bearer session',
        body: {
          [file?.hash ?? '']: {
            type: 'text/html; charset=utf-8',
            text: String.fromCharCode(...encoder.encode('<h1>héllo</h1>')),
          },
        },
      },
      {
        method: 'PUT',
        path: '/workers/scripts/cc-demo-eb652428?excludeScript=true&bindings_inherit=strict',
        authorization: null,
        body: {
          metadata: {
            assets: {
              jwt: 'finished',
              config: {
                html_handling: 'auto-trailing-slash',
                not_found_handling: '404-page',
                _redirects: '/old /new 301\n',
                _headers: '/*\n  X-A: b\n',
              },
            },
            compatibility_date: '2026-07-21',
            compatibility_flags: [],
          },
        },
      },
      {
        method: 'POST',
        path: '/workers/scripts/cc-demo-eb652428/subdomain',
        authorization: null,
        body: { enabled: true, previews_enabled: true },
      },
    ]);
  });

  it('uploads a branch as a preview version and leaves the live site alone', async () => {
    const contents = { 'index.html': 'x' };
    const { sent, send } = hosting();
    await publishStaticSite({
      ...publish(await siteOf(contents, '.', true), contents, send),
      kind: 'preview',
      alias: 'feat-1',
    });
    expect(sent.map(({ method, path }) => `${method} ${path}`).slice(2)).toEqual([
      'POST /workers/scripts/cc-demo-eb652428/versions?bindings_inherit=strict',
    ]);
    expect(sent.at(-1)?.body).toMatchObject({
      metadata: {
        annotations: { 'workers/alias': 'feat-1' },
        assets: { config: { not_found_handling: 'single-page-application' } },
      },
    });
  });

  it('uploads nothing Cloudflare already has', async () => {
    const contents = { 'index.html': 'x' };
    const { sent, send } = hosting({ buckets: [] });
    expect(await publishStaticSite(publish(await siteOf(contents), contents, send))).toBe(0);
    expect(sent.some(({ path }) => path.startsWith('/workers/assets/upload'))).toBe(false);
    expect(sent[1]?.body).toMatchObject({ metadata: { assets: { jwt: 'session' } } });
  });

  it('does not go live once the publish was superseded', async () => {
    const contents = { 'index.html': 'x' };
    const { sent, send } = hosting();
    await expect(
      publishStaticSite({
        ...publish(await siteOf(contents), contents, send),
        beforeLive: async () => {
          throw new Error('superseded');
        },
      }),
    ).rejects.toThrow('superseded');
    expect(sent.some(({ method }) => method === 'PUT')).toBe(false);
  });

  it('tries again when the hosting service is briefly unavailable, and reports a refusal at once', async () => {
    const contents = { 'index.html': 'x' };
    let failures = 1;
    const flaky = hosting({
      answer: ({ method }) => (method === 'PUT' && failures-- > 0 ? new Response('busy', { status: 503 }) : undefined),
    });
    await publishStaticSite(publish(await siteOf(contents), contents, flaky.send));
    expect(flaky.sent.filter(({ method }) => method === 'PUT')).toHaveLength(2);

    const refusing = hosting({
      answer: ({ method }) => (method === 'PUT' ? new Response('bad headers file', { status: 400 }) : undefined),
    });
    await expect(publishStaticSite(publish(await siteOf(contents), contents, refusing.send))).rejects.toThrow(
      'Publishing the site failed (400): bad headers file',
    );
    expect(refusing.sent.filter(({ method }) => method === 'PUT')).toHaveLength(1);
  });
});
