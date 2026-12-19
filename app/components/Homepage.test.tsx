// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import type { PublicProjectView } from '~/lib/showcase';
import { Homepage } from './Homepage';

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

async function renderHome(session: CloudflareAuthSession | null, featuredProjects: PublicProjectView[] = []) {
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
  const rootRoute = createRootRoute({ component: () => <Homepage featuredProjects={featuredProjects} /> });
  const router = createRouter({ routeTree: rootRoute, history: createBrowserHistory() });
  await router.load();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<RouterProvider router={router} />));
  await vi.waitFor(() => {
    const text = document.body.textContent ?? '';
    if (session) {
      expect(text).toContain('Start your first project');
    } else {
      expect(text).toContain('Continue with Google');
    }
  });
  return (document.body.textContent ?? '').replace(/\s+/g, ' ');
}

describe('Homepage', () => {
  it('shows the minimalist hero and Google sign-in card when signed out', async () => {
    const text = await renderHome(null);
    expect(text).toContain('Use your own AI. Ship live.');
    expect(text).toContain('Continue with Google');
    expect(text).toContain('$5/mo');
    expect(text).toContain('Connect your AI');
    expect(text).not.toContain('—');
    expect(text).not.toContain('Cloudflare');
    expect(text).not.toContain('Feed');
    expect(document.querySelector('a[href="/explore"]')).toBeNull();

    const mcpLink = document.querySelector<HTMLAnchorElement>('a[href="/support#connect-your-ai-app"]');
    expect(mcpLink).not.toBeNull();
    await act(async () => {
      mcpLink?.click();
    });
    await vi.waitFor(() => {
      const geminiLink = document.querySelector<HTMLAnchorElement>(
        'a[href^="https://gemini.google.com/customize/connectors?mcp_url="]',
      );
      expect(geminiLink?.textContent).toContain('Connect in Gemini');
    });

    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    await act(async () => {
      tabs.find((tab) => tab.textContent === 'Claude')?.click();
    });
    expect(
      document.querySelector<HTMLAnchorElement>('a[href="https://claude.ai/directory/ghostbuild"]')?.textContent,
    ).toContain('Connect in Claude');

    await act(async () => {
      tabs.find((tab) => tab.textContent === 'ChatGPT')?.click();
    });
    expect(
      document.querySelector<HTMLAnchorElement>('a[href="https://chatgpt.com/#settings/Connectors"]')?.textContent,
    ).toContain('Open ChatGPT Connectors');
  });

  it('renders the Live on GhostBuild visual showcase strip when featured projects exist', async () => {
    const text = await renderHome(null, [
      {
        id: '11111111-1111-4111-8111-111111111111',
        postId: null,
        name: 'Glossary',
        slug: 'glossary',
        path: '/ferdous/glossary',
        description: 'Interactive policy glossary.',
        isPublic: true,
        siteUrl: 'https://glossary.example.workers.dev',
        siteFrameable: true,
        coverUrl: '/media/covers/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.webp',
        pinned: false,
        likeCount: 4,
        owner: { username: 'ferdous', name: 'Ferdous', image: null },
        updatedAt: Date.now() - 60_000,
        commentCount: 0,
        copyCount: 0,
        remixedFrom: null,
      },
    ]);
    expect(text).toContain('Live on GhostBuild');
    expect(text).toContain('Glossary');
    expect(text).toContain('@ferdous');
    expect(document.querySelector('a[href="/explore"]')).not.toBeNull();
    expect(document.querySelector('img[src*="/media/covers/"]')).not.toBeNull();
  });

  it('shows first-project AI onboarding when signed in with no projects yet', async () => {
    const text = await renderHome(signedInSession);
    expect(text).toContain('1. Connect your AI');
    expect(text).toContain('2. Start your first project');
    expect(text).toContain('Make something new');
    expect(text).toContain('Put a folder online');
    expect(text).toContain('For developers: terminal install');
    expect(text).not.toContain('Connect Cloudflare');
    expect(document.querySelector('[role="tablist"]')).not.toBeNull();
    expect(document.querySelector('a[href="/explore"]')).toBeNull();
  });
});
