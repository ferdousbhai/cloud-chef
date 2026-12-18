// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { SignInPrompt } from './SignInPrompt';

const signedInWithoutUsername: CloudflareAuthSession = {
  session: { id: 'session-1', userId: 'user-1', expiresAt: Date.now() + 86_400_000, createdAt: Date.now() },
  user: { id: 'user-1', name: 'Sam', email: 'sam@acme.com', image: null, username: null },
  context: null,
  contexts: [],
};

const signedInWithUsername: CloudflareAuthSession = {
  ...signedInWithoutUsername,
  user: { ...signedInWithoutUsername.user, username: 'sam' },
};

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/sign-in');
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function renderPrompt(session: CloudflareAuthSession | null, props: { title: string; initialError?: string }) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => Response.json(session)),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <SignInPrompt
        title={props.title}
        description="Your space for code and live apps."
        initialError={props.initialError}
      />
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createBrowserHistory() });
  await router.load();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<RouterProvider router={router} />));
  await act(async () => undefined);
  return {
    text: (document.body.textContent ?? '').replace(/\s+/g, ' '),
    buttons: Array.from(document.querySelectorAll('button'), (button) => button.textContent?.trim()),
  };
}

describe('the sign-in prompt', () => {
  it('signs everyone in with Google OAuth only, with no Cloudflare or email-link flows', async () => {
    const { text, buttons } = await renderPrompt(null, { title: 'Sign in to CloudChef' });
    expect(text).toContain('Sign in to CloudChef');
    expect(buttons).toEqual(['Continue with Google']);
    expect(text).not.toContain('Cloudflare');
    expect(text).not.toContain('Continue with email');
  });

  it('shows the ready state without prompting to sign in again when already signed in', async () => {
    const { text, buttons } = await renderPrompt(signedInWithUsername, { title: 'Sign in to CloudChef' });
    expect(text).toContain('You’re signed in');
    expect(text).not.toContain('Your space is ready.');
    expect(buttons).not.toContain('Continue with Google');
    expect(text).not.toContain('Cloudflare');
  });

  it('asks for a username first when the user has not chosen one yet, with a suggestion that can be saved as it is', async () => {
    await renderPrompt(signedInWithoutUsername, { title: 'Sign in to open settings.' });
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Choose your username');
    expect(dialog?.querySelector('input')?.value).toBe('sam');
    expect(dialog?.querySelector('button[type="submit"]')?.hasAttribute('disabled')).toBe(false);
    expect(dialog?.querySelector('[aria-label="Close dialog"]')).toBeNull();
  });
});
