import * as z from 'zod/mini';
import type { BlobReader } from '../../app/lib/.server/cloudflare/project-repository';
import { abortableSleep } from '../../app/lib/abortable-sleep';
import { forEachConcurrently } from '../../app/lib/for-each-concurrently';
import { bytesToBase64, sha256Hex } from '../../app/lib/hex-digest';
import { DEFAULT_COMPATIBILITY_DATE, isPublishedPath, missingOutputReason } from './cf-deploy';
import { parseJson } from './parse-json';

/**
 * Publishing a static site with no container: a plain one (`static-raw`) straight from the repository, since it has
 * nothing to install or build, and one a member's open tab built (`tab-build/`), from what that sent. The files go to Cloudflare as `cf deploy --prebuilt` sends an assets-only Worker: a manifest,
 * the files Cloudflare doesn't have yet, then the Worker itself. What this doesn't cover goes through the container
 * as before: links, a `.assetsignore`, and sites larger than one Durable Object should hold.
 */

/** What one Durable Object publishes itself; `maxFileBytes` is Cloudflare's own limit for one file. */
export const STATIC_SITE_LIMITS = {
  maxFiles: 2_000,
  maxFileBytes: 25 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
};
const ATTEMPTS = 3;

/** Served without a content type, so the browser decides, as `cf` uploads a file whose type it doesn't know. */
const UNKNOWN_TYPE = 'application/null';

const CONTENT_TYPES = new Map(
  Object.entries({
    aac: 'audio/aac',
    apng: 'image/apng',
    avif: 'image/avif',
    bmp: 'image/bmp',
    css: 'text/css; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    eot: 'application/vnd.ms-fontobject',
    flac: 'audio/x-flac',
    gif: 'image/gif',
    glb: 'model/gltf-binary',
    gltf: 'model/gltf+json',
    htm: 'text/html; charset=utf-8',
    html: 'text/html; charset=utf-8',
    ico: 'image/x-icon',
    ics: 'text/calendar; charset=utf-8',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    js: 'text/javascript; charset=utf-8',
    json: 'application/json',
    jsonld: 'application/ld+json',
    m4a: 'audio/mp4',
    m4v: 'video/x-m4v',
    map: 'application/json',
    md: 'text/markdown; charset=utf-8',
    mjs: 'text/javascript; charset=utf-8',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    oga: 'audio/ogg',
    ogg: 'audio/ogg',
    ogv: 'video/ogg',
    opus: 'audio/ogg',
    otf: 'font/otf',
    pdf: 'application/pdf',
    png: 'image/png',
    svg: 'image/svg+xml',
    ttf: 'font/ttf',
    txt: 'text/plain; charset=utf-8',
    vtt: 'text/vtt; charset=utf-8',
    wasm: 'application/wasm',
    wav: 'audio/wav',
    weba: 'audio/webm',
    webm: 'video/webm',
    webmanifest: 'application/manifest+json',
    webp: 'image/webp',
    woff: 'font/woff',
    woff2: 'font/woff2',
    xml: 'text/xml; charset=utf-8',
    zip: 'application/zip',
  }),
);

const staticSiteSchema = z.object({
  files: z.array(z.object({ path: z.string(), oid: z.string(), hash: z.string(), size: z.number(), type: z.string() })),
  spa: z.boolean(),
  /** The site's own `_headers` and `_redirects`, which Cloudflare takes as settings rather than files. */
  headers: z.optional(z.string()),
  redirects: z.optional(z.string()),
  /** Built by a member's open tab: the files are the ones it sent, which the builder holds only in memory. */
  fromTab: z.optional(z.boolean()),
});

/** A static site as the deploy step publishes it, kept with the job between its steps. */
export type StaticSite = z.infer<typeof staticSiteSchema>;

/** The site a job kept as its deploy settings, or null when they are a container's. */
export function keptStaticSite(deployConfig: string | null): StaticSite | null {
  return (deployConfig && parseJson(deployConfig, staticSiteSchema)) || null;
}

function contentType(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return (dot < 0 ? undefined : CONTENT_TYPES.get(name.slice(dot + 1).toLowerCase())) ?? UNKNOWN_TYPE;
}

/**
 * Reads the site under `outputDir` from a commit's files: what each is served as and its hash, by which Cloudflare
 * knows the ones it already has. Null when the site needs the container, `refusal` when it can't be published at all.
 */
export async function readStaticSite(args: {
  files: readonly { path: string; mode: string; oid: string }[];
  outputDir: string;
  spa: boolean;
  read: BlobReader;
}): Promise<StaticSite | { refusal: string } | null> {
  const folder = args.outputDir
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .join('/');
  const prefix = folder ? `${folder}/` : '';
  const inFolder = args.files
    .filter((file) => file.path.startsWith(prefix) && file.mode !== '160000')
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
  if (inFolder.length === 0) {
    return { refusal: missingOutputReason(args.outputDir) };
  }
  const published = inFolder.filter((file) => isPublishedPath(file.path, folder === ''));
  if (
    published.length > STATIC_SITE_LIMITS.maxFiles ||
    published.some((file) => file.mode === '120000' || file.path === '.assetsignore')
  ) {
    return null;
  }
  const site: StaticSite = { files: [], spa: args.spa };
  const files: (StaticSite['files'][number] | undefined)[] = published.map(() => undefined);
  let total = 0;
  let tooLarge: string | null = null;
  await forEachConcurrently(published, async (file, index) => {
    if (total > STATIC_SITE_LIMITS.maxTotalBytes) {
      return;
    }
    const bytes = await args.read(file.oid);
    total += bytes.length;
    if (file.path === '_headers') {
      site.headers = new TextDecoder().decode(bytes);
    } else if (file.path === '_redirects') {
      site.redirects = new TextDecoder().decode(bytes);
    } else {
      tooLarge ??= bytes.length > STATIC_SITE_LIMITS.maxFileBytes ? file.path : null;
      const type = contentType(file.path);
      // Cloudflare keeps a file's type with its hash, so the same bytes served as another type hash differently.
      const hash = (await sha256Hex(`${await sha256Hex(bytes)} ${type}`)).slice(0, 32);
      files[index] = { path: `/${file.path}`, oid: file.oid, hash, size: bytes.length, type };
    }
  });
  if (tooLarge !== null) {
    return { refusal: `${tooLarge} is larger than 25 MB, the most one published file can be.` };
  }
  if (total > STATIC_SITE_LIMITS.maxTotalBytes) {
    return null;
  }
  site.files = files.filter((file) => file !== undefined);
  return site;
}

/** A publish Cloudflare refused or never answered, with what it said for the project's log. */
class StaticPublishError extends Error {}

const sessionSchema = z.object({
  result: z.object({ jwt: z.string(), buckets: z.nullish(z.array(z.array(z.string()))) }),
});
const uploadSchema = z.object({ result: z.nullish(z.object({ jwt: z.nullish(z.string()) })) });
const answeredSchema = z.looseObject({});

/** One request to Cloudflare, sent again when it fails in a way that may pass. */
async function answer<T>(what: string, schema: z.ZodMiniType<T>, send: () => Promise<Response>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const { status, text } = await send()
      .then(async (response) => ({ status: response.status, text: await response.text() }))
      .catch((error: Error) => ({ status: 0, text: error.message }));
    if (status >= 200 && status < 300) {
      const parsed = parseJson(text, schema);
      if (parsed !== undefined) {
        return parsed;
      }
      throw new StaticPublishError(`${what}: the hosting service gave an answer GhostBuild couldn’t read.`);
    }
    const passing = status === 0 || status === 429 || status >= 500;
    if (!passing || attempt === ATTEMPTS) {
      throw new StaticPublishError(`${what} failed (${status || 'no answer'}): ${text.slice(0, 1_000)}`);
    }
    await abortableSleep(attempt * 1_000);
  }
}

/**
 * Publishes `site` as the Worker's only content: live for main, a version with a preview alias for another branch.
 * `send` reaches the account's API by a path below it, with the deploy's token unless the request carries its own.
 * `beforeLive` runs once the files are there and throws when the publish should not go live after all. Answers how
 * many files were new to Cloudflare.
 */
export async function publishStaticSite(args: {
  site: StaticSite;
  workerName: string;
  kind: 'production' | 'preview';
  alias: string;
  read: BlobReader;
  send: (path: string, init: RequestInit) => Promise<Response>;
  beforeLive: () => Promise<void>;
}): Promise<number> {
  const { site, send } = args;
  const script = `/workers/scripts/${args.workerName}`;
  const postJson = (body: string): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });

  const manifest = Object.fromEntries(site.files.map(({ path, hash, size }) => [path, { hash, size }]));
  const { result: session } = await answer('Starting the upload', sessionSchema, () =>
    send(`${script}/assets-upload-session`, postJson(JSON.stringify({ manifest }))),
  );
  const byHash = new Map(site.files.map((file) => [file.hash, file]));
  const buckets = session.buckets ?? [];
  // With nothing to upload, the session's own token already stands for the finished upload.
  let finished: string | null = buckets.length === 0 ? session.jwt : null;
  for (const bucket of buckets) {
    const form = new FormData();
    await forEachConcurrently([...new Set(bucket)], async (hash) => {
      const file = byHash.get(hash);
      if (!file) {
        throw new StaticPublishError('The hosting service asked for a file the site doesn’t have.');
      }
      form.append(hash, new File([bytesToBase64(await args.read(file.oid))], hash, { type: file.type }));
    });
    const uploaded = await answer('Uploading the files', uploadSchema, () =>
      send('/workers/assets/upload?base64=true', {
        method: 'POST',
        headers: { authorization: `Bearer ${session.jwt}` },
        body: form,
      }),
    );
    finished = uploaded.result?.jwt ?? finished;
  }
  if (finished === null) {
    throw new StaticPublishError('The hosting service didn’t confirm it has every file.');
  }

  const metadata = {
    assets: {
      jwt: finished,
      config: {
        html_handling: 'auto-trailing-slash',
        not_found_handling: site.spa ? 'single-page-application' : '404-page',
        ...(site.redirects === undefined ? undefined : { _redirects: site.redirects }),
        ...(site.headers === undefined ? undefined : { _headers: site.headers }),
      },
    },
    ...(args.kind === 'preview' ? { annotations: { 'workers/alias': args.alias } } : undefined),
    compatibility_date: DEFAULT_COMPATIBILITY_DATE,
    compatibility_flags: [],
  };
  const worker = (): FormData => {
    const form = new FormData();
    form.set('metadata', JSON.stringify(metadata));
    return form;
  };
  await args.beforeLive();
  if (args.kind === 'preview') {
    await answer('Publishing the preview', answeredSchema, () =>
      send(`${script}/versions?bindings_inherit=strict`, { method: 'POST', body: worker() }),
    );
  } else {
    await answer('Publishing the site', answeredSchema, () =>
      send(`${script}?excludeScript=true&bindings_inherit=strict`, { method: 'PUT', body: worker() }),
    );
    await answer('Turning on the site’s address', answeredSchema, () =>
      send(`${script}/subdomain`, postJson(JSON.stringify({ enabled: true, previews_enabled: true }))),
    );
  }
  return buckets.flat().length;
}
