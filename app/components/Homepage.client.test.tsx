// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { Homepage } from './Homepage.client';

const signedInSession: CloudflareAuthSession = {
  session: { id: 'session-1', userId: 'user-1', expiresAt: Date.now() + 86_400_000, createdAt: Date.now() },
  user: { id: 'user-1', name: 'Sam', email: 'sam@acme.com', image: null, username: 'sam' },
  context: null,
  contexts: [],
};

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/');
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function renderHome(session: CloudflareAuthSession | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/api/auth/session')) {
        return Response.json(session);
      }
      if (url.includes('/api/projects/shared-with-me')) {
        return Response.json({ projects: [] });
      }
      return Response.json({ ok: true });
    }),
  );
  const rootRoute = createRootRoute({ component: Homepage });
  const router = createRouter({ routeTree: rootRoute, history: createBrowserHistory() });
  await router.load();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<RouterProvider router={router} />));
  await vi.waitFor(() => {
    const text = document.body.textContent ?? '';
    if (session) {
      expect(text).toContain('Get started');
    } else {
      expect(text).toContain('Sign in to CloudChef');
    }
  });
  return (document.body.textContent ?? '').replace(/\s+/g, ' ');
}

describe('Homepage', () => {
  it('shows the sign-in card and 3-step overview (covering both own Cloudflare and shared projects) when signed out', async () => {
    const text = await renderHome(null);
    expect(text).toContain('Sign in to CloudChef');
    expect(text).toContain('Continue with Google');
    expect(text).toContain('no Cloudflare needed');
    expect(text).toContain('Antigravity');
    expect(text).not.toContain('Feed');
    expect(text).not.toContain('My apps');
    expect(document.querySelector('a[href="/explore"]')).toBeNull();
  });

  it('shows both shared-project and own-Cloudflare onboarding paths when signed in with no projects yet', async () => {
    const text = await renderHome(signedInSession);
    expect(text).toContain('Get started');
    expect(text).toContain('Work on a shared project');
    expect(text).toContain('No Cloudflare account needed');
    expect(text).toContain('Build your own projects');
    expect(text).toContain('Connect Cloudflare');
    expect(text).not.toContain('Sign in to CloudChef');
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('a[href="/explore"]')).toBeNull();
  });
});
