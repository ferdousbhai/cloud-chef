// @vitest-environment jsdom

import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { authClient, createSameOriginReturnURL, refreshSession, retrySession, signInWithGoogle } from './auth-client';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('Google sign-in start', () => {
  test('surfaces the server error when sign-in cannot start', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: 'Google sign-in is unavailable.' }, { status: 503 })),
    );

    await expect(signInWithGoogle('http://localhost/')).rejects.toThrow('Google sign-in is unavailable.');
  });
});

describe('Same-origin return URL', () => {
  test('returns OAuth directly to the same-origin destination', () => {
    expect(
      createSameOriginReturnURL('https://cloudchef.build/ada/shop?tab=deploys#top', 'https://cloudchef.build'),
    ).toBe('https://cloudchef.build/ada/shop?tab=deploys#top');
  });

  test('rejects external and protocol-relative continuations', () => {
    expect(createSameOriginReturnURL('https://attacker.example/path', 'https://cloudchef.build')).toBe(
      'https://cloudchef.build/',
    );
    expect(createSameOriginReturnURL('https://cloudchef.build//attacker.example', 'https://cloudchef.build')).toBe(
      'https://cloudchef.build/',
    );
  });

  test('resumes the original destination after a failed sign-in', () => {
    expect(
      createSameOriginReturnURL(
        'https://cloudchef.build/sign-in?continue=%2Fada%2Fshop&google_sign_in=failed',
        'https://cloudchef.build',
      ),
    ).toBe('https://cloudchef.build/ada/shop');
    expect(
      createSameOriginReturnURL(
        'https://cloudchef.build/sign-in?continue=%2F%5Cattacker.example&google_sign_in=failed',
        'https://cloudchef.build',
      ),
    ).toBe('https://cloudchef.build/sign-in');
  });
});

describe('a session that could not be checked', () => {
  test('is reported as an error, not as being signed out, until a retry succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Network down'))
        .mockImplementation(async () =>
          Response.json({
            session: { id: 's', userId: 'u', expiresAt: 2, createdAt: 1 },
            user: { id: 'u', name: 'Sam', email: 'sam@acme.com', image: null, username: 'sam' },
            context: null,
            contexts: [],
          }),
        ),
    );
    const seen: Array<{ email: string | null; error: string | null; isPending: boolean }> = [];
    function Probe() {
      const { data, error, isPending } = authClient.useSession();
      seen.push({ email: data?.user.email ?? null, error, isPending });
      return null;
    }
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(document.createElement('div'));

    await act(async () => root.render(createElement(Probe)));
    expect(seen.at(-1)).toEqual({ email: null, error: "Couldn't check your session.", isPending: false });

    await act(async () => retrySession());
    await refreshSession();
    expect(seen.at(-1)).toEqual({ email: 'sam@acme.com', error: null, isPending: false });
    await act(async () => root.unmount());
  });

  test('reuses a recently loaded session across mounts until refreshed', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        session: { id: 's', userId: 'u', expiresAt: 2, createdAt: 1 },
        user: { id: 'u', name: 'Sam', email: 'sam@acme.com', image: null, username: 'sam' },
        context: null,
        contexts: [],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    function Probe() {
      authClient.useSession();
      return null;
    }
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const first = createRoot(document.createElement('div'));
    await act(async () => first.render(createElement(Probe)));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = createRoot(document.createElement('div'));
    await act(async () => second.render(createElement(Probe)));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => refreshSession());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      first.unmount();
      second.unmount();
    });
  });

  test('skips /api/auth/session network fetch when SSR emits ghostbuild-session-hint=0', async () => {
    const meta = document.createElement('meta');
    meta.name = 'ghostbuild-session-hint';
    meta.content = '0';
    document.head.appendChild(meta);
    const fetchMock = vi.fn(async () => Response.json(null));
    vi.stubGlobal('fetch', fetchMock);
    const seen: Array<{ data: unknown; isPending: boolean }> = [];
    function Probe() {
      const { data, isPending } = authClient.useSession();
      seen.push({ data, isPending });
      return null;
    }
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(seen.at(-1)).toEqual({ data: null, isPending: false });

      await act(async () => refreshSession());
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      meta.remove();
    }
  });
});
