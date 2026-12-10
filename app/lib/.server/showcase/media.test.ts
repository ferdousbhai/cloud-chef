import { describe, expect, it, vi } from 'vitest';
import { controlPlaneDatabase, envWith } from '~/test/control-plane-d1';
import { serveMediaAction } from './media';

const MEDIA_ID = '00000000-0000-4000-8000-000000000001';
const POST_ID = '00000000-0000-4000-8000-000000000010';
const PROJECT_ID = '00000000-0000-4000-8000-000000000020';
const ETAG = '"abc123"';
const BODY = new Uint8Array([1, 2, 3, 4]);

function setup() {
  const { database, db } = controlPlaneDatabase();
  database.exec(`
    INSERT INTO "user" (id, name, email, emailVerified, username, createdAt, updatedAt)
      VALUES ('ada', 'Ada', 'ada@example.com', 1, 'ada', 1, 1);
    INSERT INTO cloudflare_connections (id, user_id, account_id, status, created_at, updated_at)
      VALUES ('conn', 'ada', 'acct', 'active', 1, 1);
    INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, visibility, created_from, created_by, created_at)
      VALUES ('${PROJECT_ID}', 'conn', 'Demo', 'demo', 't-demo', 'public', 'zip', 'ada', 1);
    INSERT INTO posts (id, project_id, author_id, commit_sha, site_url, status, shown_at, created_at, updated_at)
      VALUES ('${POST_ID}', '${PROJECT_ID}', 'ada', '${'a'.repeat(40)}', 'https://demo.example', 'visible', 1, 1, 1);
    INSERT INTO post_media (id, post_id, kind, origin, r2_key, content_type, bytes, width, height, state, created_at)
      VALUES ('${MEDIA_ID}', '${POST_ID}', 'screenshot', 'automatic', 'posts/${POST_ID}/${MEDIA_ID}.webp', 'image/webp', 4, 1280, 800, 'ready', 1);
  `);
  const head = vi.fn(async (_key: string) => ({ httpEtag: ETAG, size: BODY.byteLength }));
  const get = vi.fn(async (_key: string, options?: { onlyIf?: Headers; range?: Headers }) => {
    if (options?.onlyIf?.get('If-None-Match') === ETAG) {
      return { httpEtag: ETAG, size: BODY.byteLength };
    }
    return {
      httpEtag: ETAG,
      size: BODY.byteLength,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(BODY);
          controller.close();
        },
      }),
    };
  });
  const getObject = (key: string, options?: R2GetOptions) => {
    const onlyIf = options?.onlyIf instanceof Headers ? options.onlyIf : undefined;
    // SAFETY: test double returning either R2Object (conditional 304) or R2ObjectBody (full 200).
    return get(key, onlyIf ? { onlyIf } : undefined) as Promise<R2ObjectBody | null>;
  };
  const bucket: Partial<R2Bucket> = {
    head: (key: string) => {
      // SAFETY: test double returning only the R2Object metadata fields `serveMediaAction` reads.
      return head(key) as Promise<R2Object | null>;
    },
    // SAFETY: `getObject` implements the two-argument overload of `R2Bucket['get']` that `serveMediaAction` calls.
    get: getObject as R2Bucket['get'],
  };
  // SAFETY: test double exposing only the R2 methods `serveMediaAction` touches.
  const env = envWith({ DB: db, SHOWCASE_MEDIA: bucket as R2Bucket });
  return { env, head, get };
}

describe('serveMediaAction', () => {
  it('serves GET with ETag, answers matching If-None-Match with 304, and uses HEAD without reading the body', async () => {
    const { env, head, get } = setup();
    const url = `https://cloudchef.build/media/${MEDIA_ID}.webp`;

    const full = await serveMediaAction({ request: new Request(url), env });
    expect(full.status).toBe(200);
    expect(full.headers.get('ETag')).toBe(ETAG);
    expect(full.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(BODY);

    const notModified = await serveMediaAction({
      request: new Request(url, { headers: { 'If-None-Match': ETAG } }),
      env,
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get('ETag')).toBe(ETAG);
    expect(await notModified.text()).toBe('');

    const headResponse = await serveMediaAction({ request: new Request(url, { method: 'HEAD' }), env });
    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get('Content-Length')).toBe('4');
    expect(await headResponse.text()).toBe('');
    expect(head).toHaveBeenCalledOnce();

    const headNotModified = await serveMediaAction({
      request: new Request(url, { method: 'HEAD', headers: { 'If-None-Match': `W/${ETAG}` } }),
      env,
    });
    expect(headNotModified.status).toBe(304);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported methods', async () => {
    const { env } = setup();
    const response = await serveMediaAction({
      request: new Request(`https://cloudchef.build/media/${MEDIA_ID}.webp`, { method: 'POST' }),
      env,
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, HEAD');
  });
});
