// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThreads } from './Comments';
import { ShowcaseViewerProvider } from './ViewerContext';

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('useThreads', () => {
  it('fetches threads once when viewer hydrates from loading to signed in', async () => {
    let resolveViewer!: (response: Response) => void;
    const viewerPromise = new Promise<Response>((resolve) => {
      resolveViewer = resolve;
    });
    const threadFetches: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith('/api/showcase/viewer')) {
          return viewerPromise;
        }
        if (url.startsWith('/api/showcase/threads')) {
          threadFetches.push(url);
          return Promise.resolve(Response.json({ threads: [], open: 0 }));
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    function Probe() {
      useThreads('post-1');
      return null;
    }

    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => {
      root?.render(
        <ShowcaseViewerProvider postIds={['post-1']}>
          <Probe />
        </ShowcaseViewerProvider>,
      );
    });
    expect(threadFetches).toHaveLength(1);

    await act(async () => {
      resolveViewer(
        Response.json({
          signedIn: true,
          me: { username: 'ferdous', name: 'Ferdous', image: null, hasSpace: true },
          liked: [],
          managed: ['post-1'],
          editable: [],
          following: false,
          unread: 0,
        }),
      );
      await viewerPromise;
    });
    expect(threadFetches).toHaveLength(1);
  });

  it('defers fetching when deferLoad is true until enabled', async () => {
    const threadFetches: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith('/api/showcase/viewer')) {
          return Promise.resolve(Response.json({ signedIn: false }));
        }
        if (url.startsWith('/api/showcase/threads')) {
          threadFetches.push(url);
          return Promise.resolve(Response.json({ threads: [], open: 0 }));
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    function Probe({ deferLoad }: { deferLoad: boolean }) {
      const state = useThreads('post-2', undefined, { deferLoad });
      return <span data-count={state.threads?.length ?? -1} />;
    }

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <ShowcaseViewerProvider postIds={['post-2']}>
          <Probe deferLoad />
        </ShowcaseViewerProvider>,
      );
    });
    expect(threadFetches).toHaveLength(0);
    expect(host.querySelector('span')?.getAttribute('data-count')).toBe('0');

    await act(async () => {
      root?.render(
        <ShowcaseViewerProvider postIds={['post-2']}>
          <Probe deferLoad={false} />
        </ShowcaseViewerProvider>,
      );
    });
    expect(threadFetches).toHaveLength(1);
  });
});
