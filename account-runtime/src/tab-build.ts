import type { BlobReader } from '../../app/lib/.server/cloudflare/project-repository';
import { extractZip } from '../../app/lib/.server/cloudflare/zip-extract';
import { TAB_ASKS_MS } from '../../tab-build/protocol';
import { STATIC_SITE_LIMITS } from './static-publish';

/**
 * Builds done by a member's own browser tab (`tab-build/`), so no build machine starts. A tab that shows a project to
 * someone who may publish it asks every few seconds whether there is a build to do, and by asking shows it is there.
 * A build waits for such a tab only while it keeps asking; whatever else happens (it fails, goes away, takes too
 * long), the build machine does the work as it always did. What a tab sends is its member's to publish anyway, as
 * their pushes are.
 */

/** A tab that asked this recently is there. */
const TAB_THERE_MS = 4 * TAB_ASKS_MS;
/** A tab slower than this is slower than the build machine. */
const TAB_BUILD_MS = 2 * 60_000;
/** After a build no tab managed, the project's next ones go straight to the build machine for a while. */
const TABS_REST_MS = 60 * 60_000;
const MAX_LOG_CHARACTERS = 16 * 1024;
/** The folder a tab's files are kept under here. */
export const TAB_SITE_FOLDER = 'site';

export type TabBuildRequest = { deploymentId: string; commit: string; outputDir: string | null };
export type TabBuildResult = { deploymentId: string; log: string; site: Uint8Array | null };

type Waiting = {
  request: TabBuildRequest;
  since: number;
  /** The tab doing it, the first that asked, and when it last did. */
  tab: string | null;
  askedAt: number;
  result: { log: string; files: Map<string, Uint8Array<ArrayBuffer>> | null } | null;
};

export class TabBuilds {
  #askedAt = -Infinity;
  #restsUntil = -Infinity;
  #waiting: Waiting | null = null;

  /** Whether a build should wait for a tab now. */
  available(now = Date.now()): boolean {
    return now >= this.#restsUntil && now - this.#askedAt < TAB_THERE_MS;
  }

  wait(request: TabBuildRequest, now = Date.now()): void {
    this.#waiting = { request, since: now, tab: null, askedAt: now, result: null };
  }

  /** The build `tab` should do, if any. */
  ask(tab: string, now = Date.now()): TabBuildRequest | null {
    this.#askedAt = now;
    const waiting = this.#waiting;
    if (!waiting || waiting.result || (waiting.tab ?? tab) !== tab) {
      return null;
    }
    waiting.tab = tab;
    waiting.askedAt = now;
    return waiting.request;
  }

  /** Takes what a tab made, or that it couldn't; false when nothing waits for it any more. */
  async finish(result: TabBuildResult): Promise<boolean> {
    const waiting = this.#waitingFor(result.deploymentId);
    if (!waiting || waiting.result) {
      return false;
    }
    const log = result.log.slice(-MAX_LOG_CHARACTERS);
    waiting.result = { log, files: null };
    if (result.site) {
      waiting.result = await extractZip(result.site, STATIC_SITE_LIMITS).then(
        (files) => ({ log, files: new Map(files.map(({ path, bytes }) => [`${TAB_SITE_FOLDER}/${path}`, bytes])) }),
        (error: Error) => ({ log: `${log}\n${error.message}`, files: null }),
      );
    }
    return true;
  }

  /** How the wait stands: still going, or over with what the tab sent (no files: the build machine takes over). */
  outcome(deploymentId: string, now = Date.now()): 'waiting' | { log: string; files: string[] | null } {
    const waiting = this.#waitingFor(deploymentId);
    if (waiting?.result) {
      return { log: waiting.result.log, files: waiting.result.files && [...waiting.result.files.keys()] };
    }
    return waiting && now - waiting.askedAt < TAB_THERE_MS && now - waiting.since < TAB_BUILD_MS
      ? 'waiting'
      : { log: 'The browser tab went away or took too long.', files: null };
  }

  /** Reads the files a tab sent for this deploy, by their path; null when they are no longer here. */
  reader(deploymentId: string): BlobReader | null {
    const files = this.#waitingFor(deploymentId)?.result?.files;
    return files
      ? async (path) => {
          const bytes = files.get(path);
          if (!bytes) {
            throw new Error(`${path} is not among the files the tab sent.`);
          }
          return bytes;
        }
      : null;
  }

  /** Leaves this build, and the next ones for a while, to the build machine. */
  giveUp(deploymentId: string, now = Date.now()): void {
    this.#restsUntil = now + TABS_REST_MS;
    this.forget(deploymentId);
  }

  /** Lets go of a finished deploy's files. */
  forget(deploymentId: string): void {
    if (this.#waitingFor(deploymentId)) {
      this.#waiting = null;
    }
  }

  #waitingFor(deploymentId: string): Waiting | null {
    return this.#waiting?.request.deploymentId === deploymentId ? this.#waiting : null;
  }
}
