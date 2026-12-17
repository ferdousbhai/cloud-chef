import { matchesIntegrity } from './integrity';
import { NPM_REGISTRY, type PackageRequest } from './protocol';

/**
 * Reads packages from the npm registry for a build, in a worker of the page whose own headers let it reach the
 * registry and nothing else (`public/_headers`); the page itself may reach only GhostBuild. A version's package never
 * changes, so the browser keeps it for the next build.
 */

const AT_ONCE = 24;
const ATTEMPTS = 3;

const waiting: PackageRequest[] = [];
let running = 0;

addEventListener('message', ({ data }: MessageEvent<PackageRequest>) => {
  waiting.push(data);
  next();
});

function next(): void {
  while (running < AT_ONCE) {
    const wanted = waiting.shift();
    if (!wanted) {
      return;
    }
    const { integrity, url } = wanted;
    running += 1;
    void read(url)
      .then(async (read) => (read && (await matchesIntegrity(read, integrity)) ? read : null))
      .catch(() => null)
      .then((bytes) => {
        running -= 1;
        postMessage({ url, bytes }, { transfer: bytes ? [bytes] : [] });
        next();
      });
  }
}

async function read(url: string): Promise<ArrayBuffer | null> {
  if (!url.startsWith(`${NPM_REGISTRY}/`)) {
    return null;
  }
  const isPackage = url.endsWith('.tgz');
  const kept = await caches.open('tab-build-packages');
  const known = isPackage ? await kept.match(url) : undefined;
  if (known) {
    return known.arrayBuffer();
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, {
        credentials: 'omit',
        headers: isPackage ? {} : { accept: 'application/vnd.npm.install-v1+json' },
      });
      if (!response.ok) {
        return null;
      }
      const bytes = await response.arrayBuffer();
      if (isPackage) {
        await kept.put(url, new Response(bytes)).catch(() => undefined);
      }
      return bytes;
    } catch (error) {
      if (attempt === ATTEMPTS) {
        throw error;
      }
    }
  }
}
