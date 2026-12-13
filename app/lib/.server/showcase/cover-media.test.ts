import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import {
  captureProjectCover,
  coverUrlFor,
  serveProjectCover,
  sniffCoverImageType,
  uploadProjectCover,
} from './cover-media';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const PRIVATE_PROJECT_ID = '22222222-2222-4222-8222-222222222222';

const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

function createFakeR2() {
  const store = new Map<string, { bytes: Uint8Array<ArrayBuffer>; contentType: string; etag: string }>();
  let version = 0;

  const bucket = {
    async put(key: string, value: Uint8Array | ArrayBuffer, options?: { httpMetadata?: { contentType?: string } }) {
      const source = value instanceof Uint8Array ? value : new Uint8Array(value);
      const copy = new Uint8Array(new ArrayBuffer(source.byteLength));
      copy.set(source);
      version += 1;
      store.set(key, {
        bytes: copy,
        contentType: options?.httpMetadata?.contentType ?? 'application/octet-stream',
        etag: `"etag-${version}"`,
      });
    },
    async head(key: string) {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      return { size: entry.bytes.byteLength, httpEtag: entry.etag };
    },
    async get(key: string, options?: { onlyIf?: Headers }) {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      if (options?.onlyIf?.get('If-None-Match') === entry.etag) {
        return { size: entry.bytes.byteLength, httpEtag: entry.etag };
      }
      return {
        size: entry.bytes.byteLength,
        httpEtag: entry.etag,
        body: new Blob([entry.bytes]).stream(),
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };

  return { store, bucket };
}

function seededEnv(screenshotBytes: Uint8Array<ArrayBuffer> | null = VALID_WEBP) {
  const { database, db } = controlPlaneDatabase();
  const r2 = createFakeR2();
  const quickAction = vi.fn(async () =>
    screenshotBytes ? new Response(screenshotBytes, { status: 200 }) : new Response('fail', { status: 500 }),
  );
  database.exec(`
    INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, username) VALUES
      ('sara', 'Sara', 'sara@example.test', 1, 1, 1, 'sara');
    INSERT INTO cloudflare_connections (id, user_id, account_id, status, created_at, updated_at)
      VALUES ('sara-account', 'sara', 'account', 'active', 1, 1);
    INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, visibility, created_by, site_url, created_at) VALUES
      ('${PROJECT_ID}', 'sara-account', 'Glossary', 'glossary', 'repo-1', 'zip', 'public', 'sara', 'https://glossary.example.workers.dev', 1),
      ('${PRIVATE_PROJECT_ID}', 'sara-account', 'Secret', 'secret', 'repo-2', 'zip', 'private', 'sara', 'https://secret.example.workers.dev', 2);
  `);
  // SAFETY: test double providing only the bindings `cover-media` reads (`DB`, `SHOWCASE_MEDIA`, `BROWSER`).
  const baseEnv = {} as Env;
  const env: Env = Object.assign(baseEnv, { DB: db, SHOWCASE_MEDIA: r2.bucket, BROWSER: { quickAction } });
  return { database, r2, quickAction, env };
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () => new Response('<!doctype html><h1>Live</h1>', { headers: { 'Content-Type': 'text/html' } }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sniffCoverImageType', () => {
  it('detects valid PNG, JPEG, and WebP headers and rejects non-images or oversized payloads', () => {
    expect(sniffCoverImageType(VALID_PNG)).toBe('image/png');
    expect(sniffCoverImageType(VALID_JPEG)).toBe('image/jpeg');
    expect(sniffCoverImageType(VALID_WEBP)).toBe('image/webp');
    expect(sniffCoverImageType(new TextEncoder().encode('<html><body>nope</body></html>'))).toBeNull();
    expect(sniffCoverImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffCoverImageType(new Uint8Array(4))).toBeNull();
    expect(sniffCoverImageType(new Uint8Array(4 * 1024 * 1024 + 1))).toBeNull();
  });
});

describe('captureProjectCover and uploadProjectCover', () => {
  it('blocks non-HTTPS and local/private URLs before calling Browser Rendering', async () => {
    const { env, quickAction } = seededEnv();
    expect(await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'http://example.com' })).toBeNull();
    expect(await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'https://localhost:8787' })).toBeNull();
    expect(await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'https://127.0.0.1/app' })).toBeNull();
    expect(await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'https://169.254.169.254/' })).toBeNull();
    expect(quickAction).not.toHaveBeenCalled();
  });

  it('skips Browser Rendering when the live site returns 404 or non-HTML content', async () => {
    const { env, quickAction } = seededEnv();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } }),
      ),
    );
    expect(
      await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'https://broken.example.workers.dev' }),
    ).toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => Response.json({ ok: true })),
    );
    expect(
      await captureProjectCover(env, { projectId: PROJECT_ID, siteUrl: 'https://api-only.example.workers.dev' }),
    ).toBeNull();
    expect(quickAction).not.toHaveBeenCalled();
  });

  it('captures WebP screenshots to R2, updates D1, and deletes replaced cover objects', async () => {
    const { database, r2, quickAction, env } = seededEnv();

    const firstUrl = await captureProjectCover(env, {
      projectId: PROJECT_ID,
      siteUrl: 'https://glossary.example.workers.dev',
    });
    expect(firstUrl).toMatch(new RegExp(`^/media/covers/${PROJECT_ID}/[0-9a-f-]+\\.webp$`));
    expect(quickAction).toHaveBeenCalledTimes(1);
    expect(r2.store.size).toBe(1);

    const uploaded = await uploadProjectCover(env, { projectId: PROJECT_ID, bytes: VALID_PNG });
    expect('coverUrl' in uploaded && uploaded.coverUrl).toMatch(
      new RegExp(`^/media/covers/${PROJECT_ID}/[0-9a-f-]+\\.png$`),
    );
    expect(r2.store.size).toBe(1);
    // SAFETY: query selects `cover_key` column created by migrations.
    const row = database.prepare('SELECT cover_key FROM org_projects WHERE id = ?').get(PROJECT_ID) as {
      cover_key: string | null;
    };
    expect(coverUrlFor(row.cover_key)).toBe('coverUrl' in uploaded ? uploaded.coverUrl : null);
  });

  it('rejects empty, oversized, and non-image uploads with clear statuses', async () => {
    const { env } = seededEnv();
    expect(await uploadProjectCover(env, { projectId: PROJECT_ID, bytes: new Uint8Array(0) })).toMatchObject({
      status: 400,
    });
    expect(
      await uploadProjectCover(env, { projectId: PROJECT_ID, bytes: new TextEncoder().encode('<svg>bad</svg>') }),
    ).toMatchObject({ status: 400 });
    expect(
      await uploadProjectCover(env, { projectId: PROJECT_ID, bytes: new Uint8Array(4 * 1024 * 1024 + 10) }),
    ).toMatchObject({ status: 413 });
  });
});

describe('serveProjectCover', () => {
  it('serves public covers with immutable caching, ETag 304, HEAD support, and gates private covers', async () => {
    const { env } = seededEnv();
    const publicCoverUrl = await captureProjectCover(env, {
      projectId: PROJECT_ID,
      siteUrl: 'https://glossary.example.workers.dev',
    });
    const privateCoverUrl = await captureProjectCover(env, {
      projectId: PRIVATE_PROJECT_ID,
      siteUrl: 'https://secret.example.workers.dev',
    });
    expect(publicCoverUrl).toBeTruthy();
    expect(privateCoverUrl).toBeTruthy();

    const getRes = await serveProjectCover(new Request(`https://cloudchef.build${publicCoverUrl}`), env);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Content-Type')).toBe('image/webp');
    expect(getRes.headers.get('Cache-Control')).toContain('immutable');
    const etag = getRes.headers.get('ETag');
    expect(etag).toBeTruthy();

    const notModified = await serveProjectCover(
      new Request(`https://cloudchef.build${publicCoverUrl}`, { headers: { 'If-None-Match': etag! } }),
      env,
    );
    expect(notModified.status).toBe(304);

    const headRes = await serveProjectCover(
      new Request(`https://cloudchef.build${publicCoverUrl}`, { method: 'HEAD' }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Length')).toBe(String(VALID_WEBP.byteLength));

    const staleRes = await serveProjectCover(
      new Request(`https://cloudchef.build/media/covers/${PROJECT_ID}/00000000-0000-4000-8000-000000000000.webp`),
      env,
    );
    expect(staleRes.status).toBe(404);

    // Anonymous requests cannot read private project covers.
    const privateRes = await serveProjectCover(new Request(`https://cloudchef.build${privateCoverUrl}`), env);
    expect(privateRes.status).toBe(404);
  });
});
