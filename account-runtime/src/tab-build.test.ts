import { describe, expect, it } from 'vitest';
import { zipStream } from '../../app/lib/zip-archive';
import { TabBuilds } from './tab-build';

const encoder = new TextEncoder();
const request = { deploymentId: 'd-1', commit: 'a'.repeat(40), outputDir: null };

async function zipped(files: Record<string, string>): Promise<Uint8Array> {
  const entries = Object.entries(files).map(([path, text]) => ({
    path,
    mode: 0o644,
    read: async () => encoder.encode(text),
  }));
  return new Uint8Array(await new Response(zipStream(entries, new Date(0))).arrayBuffer());
}

describe('TabBuilds', () => {
  it('waits only for a tab that asked lately', () => {
    const tabs = new TabBuilds();
    expect(tabs.available(0)).toBe(false);
    expect(tabs.ask('tab-a', 1_000)).toBeNull();
    expect(tabs.available(20_000)).toBe(true);
    expect(tabs.available(30_000)).toBe(false);
  });

  it('gives a build to the first tab that asks, and keeps what it sends for the publish', async () => {
    const tabs = new TabBuilds();
    tabs.wait(request, 0);
    expect(tabs.outcome('d-1', 1_000)).toBe('waiting');
    expect(tabs.ask('tab-a', 2_000)).toEqual(request);
    expect(tabs.ask('tab-b', 2_500)).toBeNull();
    // Asked again, the same tab is told again: it may have lost the first answer.
    expect(tabs.ask('tab-a', 3_000)).toEqual(request);

    const site = await zipped({ 'index.html': '<h1>hi</h1>', 'assets/a.js': '1' });
    expect(await tabs.finish({ deploymentId: 'another', log: '', site })).toBe(false);
    expect(await tabs.finish({ deploymentId: 'd-1', log: 'built', site })).toBe(true);
    expect(await tabs.finish({ deploymentId: 'd-1', log: 'again', site })).toBe(false);
    expect(tabs.ask('tab-a', 4_000)).toBeNull();

    expect(tabs.outcome('d-1', 5_000)).toEqual({ log: 'built', files: ['site/index.html', 'site/assets/a.js'] });
    expect(new TextDecoder().decode(await tabs.reader('d-1')?.('site/index.html'))).toBe('<h1>hi</h1>');
    tabs.forget('d-1');
    expect(tabs.reader('d-1')).toBeNull();
  });

  it('leaves the build to the machine when the tab fails, goes away, or takes too long', async () => {
    const failed = new TabBuilds();
    failed.wait(request, 0);
    await failed.finish({ deploymentId: 'd-1', log: 'Vite failed', site: null });
    expect(failed.outcome('d-1', 1_000)).toEqual({ log: 'Vite failed', files: null });

    const gone = new TabBuilds();
    gone.wait(request, 0);
    gone.ask('tab-a', 1_000);
    gone.ask('tab-b', 24_000);
    expect(gone.outcome('d-1', 25_500)).toMatchObject({ files: null });

    const slow = new TabBuilds();
    slow.wait(request, 0);
    slow.ask('tab-a', 119_000);
    expect(slow.outcome('d-1', 119_500)).toBe('waiting');
    expect(slow.outcome('d-1', 120_000)).toMatchObject({ files: null });

    const damaged = new TabBuilds();
    damaged.wait(request, 0);
    await damaged.finish({ deploymentId: 'd-1', log: 'built', site: encoder.encode('not a zip') });
    expect(damaged.outcome('d-1', 1_000)).toMatchObject({ files: null, log: expect.stringContaining('ZIP') });
  });

  it('doesn’t ask tabs again for a while after one gave up', () => {
    const tabs = new TabBuilds();
    tabs.wait(request, 0);
    tabs.giveUp('d-1', 0);
    tabs.ask('tab-a', 59 * 60_000);
    expect(tabs.available(59 * 60_000)).toBe(false);
    tabs.ask('tab-a', 60 * 60_000);
    expect(tabs.available(60 * 60_000)).toBe(true);
  });

  it('knows nothing of a build a fresh instance was not asked to wait for', () => {
    expect(new TabBuilds().outcome('d-1')).toMatchObject({ files: null });
  });
});
