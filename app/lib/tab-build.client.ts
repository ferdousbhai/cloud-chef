import { messageOf } from '~/lib/json-request';
import {
  askForTabBuild,
  loadProjectArchive,
  loadProjectDeployments,
  sendTabBuild,
  type TabBuild,
} from '~/lib/cloudflare/projects.client';
import { TAB_ASKS_MS, TAB_BUILD_TOOLS, type FrameStart, type FromBuild, type ToBuild } from '../../tab-build/protocol';

/**
 * Builds a project's site or server app in this tab (`tab-build/`), so that publishing it needs no build machine. While someone who
 * may publish a project has its page open, the tab asks whether there is a build to do; what it can't do, the build
 * machine does (`account-runtime/src/tab-build.ts`).
 */

/** As long as a build waits for a tab. */
const BUILD_TIMEOUT_MS = 2 * 60_000;
/** When the tools take longer than this, the build machine does this build; they go on loading for the next. */
const TOOLS_TIMEOUT_MS = 20_000;
/** A tab nobody has looked at for this long stops asking. */
const FORGOTTEN_MS = 30 * 60_000;
const PUBLISH_CHECKS = 40;
const PUBLISH_CHECK_MS = 3_000;

declare global {
  // Chromium's own, which the DOM types leave out.
  interface Navigator {
    readonly connection?: { readonly saveData: boolean };
    readonly deviceMemory?: number;
    readonly userAgentData?: {
      readonly brands: readonly { readonly brand: string; readonly version: string }[];
      readonly mobile: boolean;
    };
  }
}

/** Whether a build could run here: Chromium on a computer with room for it, which may download the tools. */
function canBuildHere(): boolean {
  const { connection, deviceMemory = 0, hardwareConcurrency, userAgentData } = navigator;
  // The first with Document-Isolation-Policy, which gives the sandboxed frame its shared memory.
  const isolates = userAgentData?.brands.some(({ brand, version }) => brand === 'Chromium' && Number(version) >= 137);
  return (
    isolates === true &&
    !userAgentData?.mobile &&
    deviceMemory >= 4 &&
    hardwareConcurrency >= 4 &&
    connection?.saveData !== true
  );
}

export type TabBuildStatus = 'building' | 'publishing' | null;

/** Does a project's builds in this tab until `signal` ends it; `onPublished` is called when one is live. */
export function buildInThisTab(
  projectId: string,
  signal: AbortSignal,
  { onPublished, onStatus }: { onPublished: () => void; onStatus: (status: TabBuildStatus) => void },
): void {
  if (!canBuildHere()) {
    return;
  }
  const tab = crypto.randomUUID();
  /** The build this tab did last, until there is none to do: publishing it again later is a build of its own. */
  let did: string | undefined;
  let building = false;
  let seenAt = Date.now();

  const build = async (wanted: TabBuild) => {
    building = true;
    did = wanted.deploymentId;
    onStatus('building');
    try {
      const result = await buildSite(projectId, wanted, signal);
      await sendTabBuild(projectId, tab, wanted.deploymentId, result);
      if (result.site) {
        onStatus('publishing');
        if (await published(projectId, wanted.deploymentId, signal)) {
          onPublished();
        }
      }
    } finally {
      building = false;
      onStatus(null);
    }
  };
  const ask = async () => {
    if (document.visibilityState === 'visible') {
      seenAt = Date.now();
    }
    if (!building && Date.now() - seenAt > FORGOTTEN_MS) {
      return;
    }
    const wanted = await askForTabBuild(projectId, tab);
    if (!wanted) {
      did = undefined;
    } else if (!building && did !== wanted.deploymentId && !signal.aborted) {
      await build(wanted);
    }
  };
  const quietly = () => {
    // The build machine does what this tab doesn't, so nobody needs to hear of it.
    ask().catch((error) => console.warn(messageOf(error, 'This tab could not build the site.')));
  };
  // A worker's timer keeps its pace in a tab that is open behind others, where the page's own nearly stops.
  const clock = new Worker(
    URL.createObjectURL(
      new Blob([`setInterval(() => postMessage(null), ${TAB_ASKS_MS})`], { type: 'text/javascript' }),
    ),
  );
  clock.addEventListener('message', quietly);
  signal.addEventListener('abort', () => clock.terminate(), { once: true });
  quietly();
}

/** Whether the build went live, once that is known. */
async function published(projectId: string, deploymentId: string, signal: AbortSignal): Promise<boolean> {
  for (let check = 0; check < PUBLISH_CHECKS; check += 1) {
    const { deployments } = await loadProjectDeployments(projectId, signal);
    const state = deployments.find(({ id }) => id === deploymentId)?.state;
    if (state === 'succeeded') {
      return true;
    }
    if (state !== 'queued' && state !== 'building' && state !== 'deploying') {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, PUBLISH_CHECK_MS));
  }
  return false;
}

async function buildSite(
  projectId: string,
  { commit, outputDir }: TabBuild,
  signal: AbortSignal,
): Promise<{ log: string; site: ArrayBuffer | null }> {
  const ended = AbortSignal.any([signal, AbortSignal.timeout(BUILD_TIMEOUT_MS)]);
  try {
    const [project, tools] = await Promise.all([
      loadProjectArchive(projectId, commit, ended),
      Promise.race([loadTools(signal), toolsAreLate()]),
    ]);
    return await runInFrame({ kind: 'build', project, outputDir }, tools, ended);
  } catch (error) {
    const late = error instanceof DOMException && error.name === 'TimeoutError';
    return { log: late ? 'The tab took too long.' : messageOf(error, 'The tab could not build it.'), site: null };
  }
}

function toolsAreLate(): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(new Error('The build tools are still downloading to the tab.')), TOOLS_TIMEOUT_MS);
  });
}

async function loadTools(signal: AbortSignal): Promise<FrameStart['tools']> {
  return Object.fromEntries(
    await Promise.all(
      TAB_BUILD_TOOLS.map(async (name) => {
        const response = await fetch(`/tab-build/${name}`, { signal });
        if (!response.ok) {
          throw new Error(`${name} could not be loaded.`);
        }
        return [name, await response.blob()] as const;
      }),
    ),
  );
}

/**
 * One build in a fresh sandboxed frame, which is gone with everything in it afterwards. The project's own code runs in
 * there, so all it gets is packages from npm, and what it answers is only ever the project's site and log.
 */
async function runInFrame(
  build: Extract<ToBuild, { kind: 'build' }>,
  tools: FrameStart['tools'],
  signal: AbortSignal,
): Promise<{ log: string; site: ArrayBuffer | null }> {
  const fetcher = new Worker('/tab-build/fetcher.js');
  const frame = document.createElement('iframe');
  const { port1: port, port2: theirs } = new MessageChannel();
  const send = (message: ToBuild, transfer: Transferable[]) => port.postMessage(message, transfer);
  let log = '';
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error(`${log}\nThe tab took too long.`)), { once: true });
      fetcher.addEventListener('message', ({ data }: MessageEvent<{ url: string; bytes: ArrayBuffer | null }>) =>
        send({ kind: 'fetched', ...data }, data.bytes ? [data.bytes] : []),
      );
      port.addEventListener('message', ({ data }: MessageEvent<FromBuild>) => {
        switch (data.kind) {
          case 'log':
            log += data.text;
            break;
          case 'fetch':
            fetcher.postMessage({ url: data.url, integrity: data.integrity });
            break;
          case 'built':
            resolve({ log, site: data.site });
            break;
          case 'failed':
            resolve({ log: `${log}\n${data.reason}`, site: null });
        }
      });
      port.start();
      frame.addEventListener(
        'load',
        () => {
          const start: FrameStart = { tools, port: theirs };
          frame.contentWindow?.postMessage(start, '*', [theirs]);
          send(build, [build.project]);
        },
        { once: true },
      );
      frame.hidden = true;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.src = '/tab-build/frame';
      document.body.appendChild(frame);
    });
  } finally {
    fetcher.terminate();
    frame.remove();
    port.close();
  }
}
