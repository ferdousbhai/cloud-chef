import { boundedBytes, concatBytes, pktLine, readPktLines, type GitFetch } from './repository-wire';

/**
 * A repository elsewhere (GitHub) read over git's smart HTTP, protocol version 2, as an import needs it:
 * which commit a branch is at, and that branch's whole history as one pack, handed on as it arrives so a
 * large repository never sits in memory. The pack is what `git clone --single-branch --no-tags` receives;
 * the repository it is pushed into checks it whole (its checksum and every object it names) before any
 * ref moves, so a copy cut off partway leaves nothing behind.
 */

/** Where to read from: an https address, and an `Authorization` header value for a private repository. */
export type GitSource = { url: string; authorization: string | null };

/** `no_repository`: the host has no repository at that address, or (GitHub, for a private one) won't say. */
/** `refused`: the source answered in a way that trying again won't change. */
type GitSourceFailure = 'auth_required' | 'no_repository' | 'not_found' | 'refused' | 'too_large' | 'unavailable';

export class GitSourceError extends Error {
  constructor(
    readonly reason: GitSourceFailure,
    message: string,
  ) {
    super(message);
    this.name = 'GitSourceError';
  }
}

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_ADVERTISEMENT_BYTES = 256 * 1024;
const MAX_LS_REFS_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
/** pkt-line lengths below 4 are markers: flush, delimiter, and response end. */
const FLUSH = 0;
const BAND_DATA = 1;
const BAND_PROGRESS = 2;
const BAND_ERROR = 3;

/** The commit a branch of the source is at. */
export async function readSourceBranch(fetchGit: GitFetch, source: GitSource, branch: string): Promise<string> {
  const advertisement = await sourceRequest(fetchGit, source, '/info/refs?service=git-upload-pack', {});
  const lines = [...readPktLines(await sourceBytes(advertisement, MAX_ADVERTISEMENT_BYTES))].map(text);
  if (!lines.includes('version 2')) {
    throw new GitSourceError('refused', "GitHub sent something CloudChef couldn't read");
  }
  const wanted = `refs/heads/${branch}`;
  const body = concatBytes([pktLine('command=ls-refs\n'), delimiter(), pktLine(`ref-prefix ${wanted}\n`), flush()]);
  const response = await sourceRequest(fetchGit, source, '/git-upload-pack', { body });
  for (const line of readPktLines(await sourceBytes(response, MAX_LS_REFS_BYTES))) {
    const [oid = '', name = ''] = text(line).split(' ');
    if (/^[0-9a-f]{40}$/.test(oid) && name === wanted) {
      return oid;
    }
  }
  // The branch is the one GitHub showed as the repository's default when the project was added.
  throw new GitSourceError(
    'not_found',
    `the branch GitHub showed as its default (${branch.slice(0, 256)}) is empty or was removed`,
  );
}

/** A source's small answer, read within its bound; a read that breaks off or runs over is the source's failure. */
async function sourceBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  try {
    return await boundedBytes(response, maxBytes);
  } catch {
    throw new GitSourceError('unavailable', 'GitHub stopped answering partway');
  }
}

/** A pack as it arrives from the source, and why it broke off, once it has. */
type SourcePack = { stream: ReadableStream<Uint8Array>; failure: () => GitSourceError | null };

/**
 * Everything `oid` reaches (with `tipOnly`, that commit alone with its files), as the pack the source sends, read only as fast as it is passed on. The stream
 * fails, and `failure()` says why, when the source reports an error, stops before the pack ends, or sends
 * more than `maxBytes`.
 */
export async function fetchSourcePack(
  fetchGit: GitFetch,
  source: GitSource,
  oid: string,
  options: { ofsDelta: boolean; tipOnly?: boolean; maxBytes: number; timeoutMs: number },
): Promise<SourcePack> {
  const body = concatBytes([
    pktLine('command=fetch\n'),
    delimiter(),
    pktLine(`want ${oid}\n`),
    ...(options.ofsDelta ? [pktLine('ofs-delta\n')] : []),
    ...(options.tipOnly ? [pktLine('deepen 1\n')] : []),
    pktLine('no-progress\n'),
    pktLine('done\n'),
    flush(),
  ]);
  const response = await sourceRequest(fetchGit, source, '/git-upload-pack', { body, timeoutMs: options.timeoutMs });
  if (!response.body) {
    throw new GitSourceError('unavailable', 'GitHub sent no history');
  }
  return demultiplexPack(response.body, options.maxBytes);
}

/**
 * The pack inside an upload-pack answer: past its other sections to `packfile`, then side-band band 1
 * (band 2 is progress, band 3 an error), until the flush that ends it.
 */
function demultiplexPack(body: ReadableStream<Uint8Array>, maxBytes: number): SourcePack {
  const reader = body.getReader();
  let buffer: Uint8Array = new Uint8Array(0);
  let inPack = false;
  let sent = 0;
  let failed: GitSourceError | null = null;
  // Cancelled by the push (Artifacts answered early): what the source does then is not its failure.
  let cancelled = false;

  /** Whether `length` bytes are buffered, reading more until they are or the answer ends. */
  async function fill(length: number): Promise<boolean> {
    while (buffer.length < length) {
      const next = await reader.read();
      if (next.done) {
        return false;
      }
      buffer = buffer.length ? concatBytes([buffer, next.value]) : next.value;
    }
    return true;
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const fail = (error: GitSourceError) => {
          if (cancelled) {
            return;
          }
          failed = error;
          controller.error(error);
          void reader.cancel(error).catch(() => undefined);
        };
        try {
          for (;;) {
            if (!(await fill(4))) {
              fail(new GitSourceError('unavailable', 'the copy stopped before the whole history arrived'));
              return;
            }
            const length = Number.parseInt(new TextDecoder().decode(buffer.subarray(0, 4)), 16);
            if (!Number.isFinite(length) || length === 3) {
              fail(new GitSourceError('unavailable', "GitHub sent something CloudChef couldn't read"));
              return;
            }
            if (length < 4) {
              buffer = buffer.subarray(4);
              if (length === FLUSH) {
                if (inPack) {
                  controller.close();
                } else {
                  fail(new GitSourceError('unavailable', 'GitHub sent no history'));
                }
                return;
              }
              continue;
            }
            if (!(await fill(length))) {
              fail(new GitSourceError('unavailable', 'the copy stopped before the whole history arrived'));
              return;
            }
            const payload = buffer.subarray(4, length);
            buffer = buffer.subarray(length);
            if (!inPack) {
              const line = text(payload);
              if (line.startsWith('ERR ')) {
                fail(new GitSourceError('refused', `GitHub refused: ${line.slice(4, 204)}`));
                return;
              }
              inPack = line === 'packfile';
              continue;
            }
            const band = payload[0];
            if (band === BAND_DATA) {
              sent += payload.length - 1;
              if (sent > maxBytes) {
                fail(new GitSourceError('too_large', 'too large'));
                return;
              }
              controller.enqueue(payload.subarray(1));
              return;
            }
            if (band === BAND_ERROR) {
              fail(new GitSourceError('unavailable', `GitHub stopped: ${text(payload.subarray(1)).slice(0, 200)}`));
              return;
            }
            if (band !== BAND_PROGRESS) {
              fail(new GitSourceError('unavailable', "GitHub sent something CloudChef couldn't read"));
              return;
            }
          }
        } catch (error) {
          // The source's connection broke, or the copy ran out of its time: a copy that long would only run out
          // again, so that one isn't retried.
          console.warn({ event: 'project_import_source_broke', error: error instanceof Error ? error.name : 'error' });
          fail(
            error instanceof Error && error.name === 'TimeoutError'
              ? new GitSourceError('refused', 'copying its history took longer than the 30 minutes an import may take')
              : new GitSourceError('unavailable', 'the copy stopped before the whole history arrived'),
          );
        }
      },
      cancel(reason) {
        cancelled = true;
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, failure: () => failed };
}

/**
 * One request to the source's git service. Its credential goes in a header, never the address, and only to
 * the source's own origin: a redirect elsewhere is refused rather than followed with it.
 */
async function sourceRequest(
  fetchGit: GitFetch,
  source: GitSource,
  path: string,
  options: { body?: Uint8Array<ArrayBuffer>; timeoutMs?: number },
): Promise<Response> {
  const base = source.url.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  const headers = new Headers({ 'git-protocol': 'version=2', 'user-agent': 'git/cloudchef' });
  if (source.authorization) {
    headers.set('authorization', source.authorization);
  }
  if (options.body) {
    headers.set('content-type', 'application/x-git-upload-pack-request');
    headers.set('accept', 'application/x-git-upload-pack-result');
  }
  let url = `${base}${path}`;
  for (let redirects = 0; ; redirects += 1) {
    let response: Response;
    try {
      response = await fetchGit(url, {
        method: options.body ? 'POST' : 'GET',
        headers,
        body: options.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      console.warn({
        event: 'project_import_source_unreachable',
        error: error instanceof Error ? error.name : 'error',
      });
      throw new GitSourceError('unavailable', 'GitHub could not be reached');
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined);
      const next = new URL(location, url);
      if (next.origin !== origin || redirects >= MAX_REDIRECTS) {
        throw new GitSourceError('refused', "GitHub sent it to an address CloudChef doesn't follow");
      }
      url = next.href;
      continue;
    }
    if (response.ok) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new GitSourceError('auth_required', 'GitHub refused access');
    }
    if (response.status === 404) {
      throw new GitSourceError('no_repository', 'the repository was not found');
    }
    throw new GitSourceError('unavailable', `GitHub didn't answer properly (error ${response.status})`);
  }
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes).replace(/\n$/, '');
}

function delimiter(): Uint8Array {
  return new TextEncoder().encode('0001');
}

function flush(): Uint8Array {
  return new TextEncoder().encode('0000');
}
