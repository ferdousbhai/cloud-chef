import { getAuthSession } from '~/lib/.server/auth';
import { findAccessibleProject } from '~/lib/cloudflare/data/org-projects.server';

const VIEWPORT = { width: 1280, height: 800 } as const;
const NAVIGATION_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 5_000;
const BACKFILL_RETRY_INTERVAL_MS = 24 * 60 * 60_000;
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const HIDE_DIALOGS_CSS = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]{display:none!important}';
const COVER_PATH = /^\/media\/covers\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.(webp|png|jpeg)$/;

export type CoverContentType = 'image/webp' | 'image/png' | 'image/jpeg';

function mimeForExt(ext: string): CoverContentType | null {
  switch (ext) {
    case 'webp':
      return 'image/webp';
    case 'png':
      return 'image/png';
    case 'jpeg':
      return 'image/jpeg';
    default:
      return null;
  }
}

const MIME_TO_EXT = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpeg',
} as const;

/** Public/authenticated URL for a stored `org_projects.cover_key`, or null when none is stored. */
export function coverUrlFor(coverKey: string | null | undefined): string | null {
  if (!coverKey || !coverKey.startsWith('covers/')) {
    return null;
  }
  return `/media/${coverKey}`;
}

export function isCoverMediaPath(pathname: string): boolean {
  return pathname.startsWith('/media/covers/');
}

/** Verifies PNG/JPEG/WebP magic bytes so arbitrary payloads are never stored or served as images. */
export function sniffCoverImageType(bytes: Uint8Array): CoverContentType | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_COVER_BYTES) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function isCapturableHttpsUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host === '::1'
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

async function saveCoverObject(
  env: Pick<Env, 'DB' | 'SHOWCASE_MEDIA'>,
  projectId: string,
  bytes: Uint8Array,
  contentType: CoverContentType,
): Promise<string> {
  const existing = await env.DB.prepare('SELECT cover_key FROM org_projects WHERE id = ?')
    .bind(projectId)
    .first<{ cover_key: string | null }>();
  const key = `covers/${projectId}/${crypto.randomUUID()}.${MIME_TO_EXT[contentType]}`;
  await env.SHOWCASE_MEDIA.put(key, bytes, { httpMetadata: { contentType } });
  const now = Date.now();
  await env.DB.prepare('UPDATE org_projects SET cover_key = ?, cover_updated_at = ? WHERE id = ?')
    .bind(key, now, projectId)
    .run();
  if (existing?.cover_key && existing.cover_key !== key) {
    await env.SHOWCASE_MEDIA.delete(existing.cover_key).catch(() => undefined);
  }
  return key;
}

async function isLiveHtmlPage(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      return false;
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    return contentType.includes('text/html');
  } catch {
    return false;
  }
}

/**
 * Captures a fresh 1280x800 WebP screenshot of `siteUrl` via Cloudflare Browser Rendering, saves it to
 * `SHOWCASE_MEDIA`, and updates `org_projects.cover_key`. Returns the cover URL or null if capture failed
 * or if the URL does not serve a live 2xx HTML document (avoiding 404/error page thumbnails).
 */
export async function captureProjectCover(
  env: Env,
  args: { projectId: string; siteUrl: string },
): Promise<string | null> {
  if (!env.BROWSER || !env.SHOWCASE_MEDIA) {
    return null;
  }
  const targetUrl = isCapturableHttpsUrl(args.siteUrl);
  if (!targetUrl) {
    return null;
  }
  if (!(await isLiveHtmlPage(targetUrl))) {
    return null;
  }
  try {
    const response = await env.BROWSER.quickAction('screenshot', {
      url: targetUrl,
      viewport: VIEWPORT,
      gotoOptions: { waitUntil: 'networkidle0', timeout: NAVIGATION_TIMEOUT_MS },
      bestAttempt: true,
      cacheTTL: 0,
      addStyleTag: [{ content: HIDE_DIALOGS_CSS }],
      screenshotOptions: { type: 'webp', quality: 82 },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const detected = sniffCoverImageType(bytes);
    if (!detected) {
      return null;
    }
    const key = await saveCoverObject(env, args.projectId, bytes, detected);
    return coverUrlFor(key);
  } catch (error) {
    console.warn(
      '[Cover] Screenshot capture failed',
      args.projectId,
      error instanceof Error ? error.message : 'unknown error',
    );
    return null;
  }
}

/** Validates and stores a user-uploaded custom cover image (PNG, JPEG, or WebP up to 4 MB). */
export async function uploadProjectCover(
  env: Env,
  args: { projectId: string; bytes: Uint8Array },
): Promise<{ coverUrl: string } | { error: string; status: 400 | 413 | 503 }> {
  if (!env.SHOWCASE_MEDIA) {
    return { error: 'Cover storage is unavailable right now.', status: 503 };
  }
  if (args.bytes.byteLength === 0) {
    return { error: 'Choose an image file to upload.', status: 400 };
  }
  if (args.bytes.byteLength > MAX_COVER_BYTES) {
    return { error: 'Cover images must be 4 MB or smaller.', status: 413 };
  }
  const detected = sniffCoverImageType(args.bytes);
  if (!detected) {
    return { error: 'Upload a PNG, JPEG, or WebP image.', status: 400 };
  }
  const key = await saveCoverObject(env, args.projectId, args.bytes, detected);
  return { coverUrl: coverUrlFor(key)! };
}

/** Removes a project's stored cover object from R2 best-effort when the project is deleted. */
export async function deleteProjectCoverBestEffort(env: Env, coverKey: string | null | undefined): Promise<void> {
  if (!coverKey || !env.SHOWCASE_MEDIA) {
    return;
  }
  await env.SHOWCASE_MEDIA.delete(coverKey).catch(() => undefined);
}

function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) {
    return false;
  }
  const normalized = etag.replace(/^W\//, '');
  return ifNoneMatch.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === '*' || token.replace(/^W\//, '') === normalized;
  });
}

function hasR2Body(object: R2Object | R2ObjectBody): object is R2ObjectBody {
  return 'body' in object;
}

/**
 * Serves `/media/covers/<projectId>/<file>.<ext>` directly from `SHOWCASE_MEDIA` R2.
 * Public projects get immutable 1-year edge caching; private projects require an authorized session.
 */
export async function serveProjectCover(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (!env.SHOWCASE_MEDIA) {
    return new Response('Not found', { status: 404 });
  }
  const pathname = new URL(request.url).pathname;
  const match = COVER_PATH.exec(pathname);
  if (!match) {
    return new Response('Not found', { status: 404 });
  }
  const [, projectId, fileId, ext] = match;
  const expectedKey = `covers/${projectId}/${fileId}.${ext}`;
  const contentType = mimeForExt(ext ?? '');
  if (!contentType) {
    return new Response('Not found', { status: 404 });
  }

  const row = await env.DB.prepare('SELECT visibility, cover_key FROM org_projects WHERE id = ?')
    .bind(projectId)
    .first<{ visibility: 'public' | 'private'; cover_key: string | null }>();
  if (!row || row.cover_key !== expectedKey) {
    return new Response('Not found', { status: 404 });
  }

  if (row.visibility !== 'public') {
    const session = await getAuthSession(env, request);
    if (!session || !(await findAccessibleProject(env.DB, projectId!, session.user.id))) {
      return new Response('Not found', { status: 404 });
    }
  }

  const cacheControl = row.visibility === 'public' ? 'public, max-age=31536000, immutable' : 'private, no-store';
  const ifNoneMatch = request.headers.get('If-None-Match');

  if (request.method === 'HEAD') {
    const head = await env.SHOWCASE_MEDIA.head(expectedKey);
    if (!head) {
      return new Response('Not found', { status: 404 });
    }
    const headers = new Headers({
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'Content-Length': String(head.size),
      ETag: head.httpEtag,
    });
    if (etagMatches(ifNoneMatch, head.httpEtag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(null, { status: 200, headers });
  }

  const object = await env.SHOWCASE_MEDIA.get(expectedKey, ifNoneMatch ? { onlyIf: request.headers } : undefined);
  if (!object) {
    return new Response('Not found', { status: 404 });
  }
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ETag: object.httpEtag,
  });
  if (!hasR2Body(object) || etagMatches(ifNoneMatch, object.httpEtag)) {
    if (hasR2Body(object)) {
      await object.body.cancel().catch(() => undefined);
    }
    return new Response(null, { status: 304, headers });
  }
  headers.set('Content-Length', String(object.size));
  return new Response(object.body, { status: 200, headers });
}

/**
 * Scheduled 15-minute backfill: captures WebP cover screenshots for up to 4 live projects that don't have one yet,
 * prioritizing public projects first and backing off 24h on broken/non-HTML URLs so they never starve healthy sites.
 */
export async function backfillMissingCoversBestEffort(env: Env): Promise<void> {
  if (!env.BROWSER || !env.SHOWCASE_MEDIA) {
    return;
  }
  try {
    const now = Date.now();
    const retryBefore = now - BACKFILL_RETRY_INTERVAL_MS;
    const { results } = await env.DB.prepare(
      `SELECT id, site_url
       FROM org_projects
       WHERE site_url IS NOT NULL AND cover_key IS NULL
         AND (cover_updated_at IS NULL OR cover_updated_at < ?1)
       ORDER BY visibility = 'public' DESC, created_at DESC
       LIMIT 4`,
    )
      .bind(retryBefore)
      .all<{ id: string; site_url: string }>();
    for (const row of results) {
      const captured = await captureProjectCover(env, { projectId: row.id, siteUrl: row.site_url });
      if (!captured) {
        await env.DB.prepare('UPDATE org_projects SET cover_updated_at = ?2 WHERE id = ?1 AND cover_key IS NULL')
          .bind(row.id, Date.now())
          .run()
          .catch(() => undefined);
      }
    }
  } catch (error) {
    console.warn('[Cover] Backfill sweep failed', error instanceof Error ? error.message : 'unknown error');
  }
}
