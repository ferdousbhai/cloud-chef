import type { FrameStart } from './protocol';

/**
 * The sandboxed frame a build runs in (`/tab-build/frame.html`, whose headers are in `public/_headers`). It has an
 * origin of its own, so no cookie or stored data of GhostBuild's, and no network; being isolated from the page also
 * gives it the shared memory that the tools' threads need. The build itself runs in a worker here, which ends with
 * the frame.
 */

addEventListener(
  'message',
  ({ data }: MessageEvent<FrameStart>) => {
    const urls = Object.fromEntries(
      Object.entries(data.tools).map(([name, tool]) => {
        const type = name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
        return [name, URL.createObjectURL(new Blob([tool], { type }))];
      }),
    );
    // A module worker can't start from a blob here, so this one imports the kernel instead.
    const start = `
      self.tabBuildTools = ${JSON.stringify(urls)};
      const port = new Promise((resolve) => { self.onmessage = ({ data }) => resolve(data); });
      const failed = async (error) => (await port).postMessage({ kind: 'failed', reason: String(error?.stack ?? error) });
      self.onunhandledrejection = ({ reason }) => failed(reason);
      import(self.tabBuildTools['kernel.js']).then(async ({ run }) => run(await port)).catch(failed);`;
    const worker = new Worker(URL.createObjectURL(new Blob([start], { type: 'text/javascript' })));
    worker.postMessage(data.port, [data.port]);
  },
  { once: true },
);
