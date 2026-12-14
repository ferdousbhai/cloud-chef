// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { refreshSession } from '~/lib/auth-client';
import { Header } from './Header';

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/explore');
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('Header', () => {
  it('starts Google sign-in directly on click without going through an intermediate /sign-in page', async () => {
    const startCalls: Array<{ callbackURL: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return Response.json(null);
        }
        if (url === '/api/auth/google/start') {
          startCalls.push(z.object({ callbackURL: z.string() }).parse(JSON.parse(String(init?.body))));
          return Response.json({ error: 'redirect halted in test' }, { status: 400 });
        }
        return Response.json(null);
      }),
    );

    await refreshSession();
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <Header /> }),
      history: createMemoryHistory(),
    });
    await router.load();
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root?.render(<RouterProvider router={router} />));

    expect(document.querySelector('a[href="/sign-in"]')).toBeNull();
    const signInButton = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Sign in');
    expect(signInButton).toBeDefined();

    await act(async () => signInButton!.click());
    expect(startCalls).toEqual([{ callbackURL: `${window.location.origin}/explore` }]);
  });
});
