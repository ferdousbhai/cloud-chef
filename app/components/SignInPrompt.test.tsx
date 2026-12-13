// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudflareAuthSession } from '~/lib/.server/auth';
import { SignInPrompt } from './SignInPrompt';

/** Sam, signed in with Google or an emailed link, with no Cloudflare account to build in yet. */
const signedInWithoutAccount: CloudflareAuthSession = {
  session: { id: 'session-1', userId: 'user-1', expiresAt: Date.now() + 86_400_000, createdAt: Date.now() },
  user: { id: 'user-1', name: 'Sam', email: 'sam@acme.com', image: null, username: null },
  context: null,
  contexts: [],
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

/** The prompt as the page shows it, with `/api/auth/session` answering `session`. */
async function renderPrompt(session: CloudflareAuthSession | null, props: { title: string; initialError?: string }) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => Response.json(session)),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <SignInPrompt
        title={props.title}
        description="Build in your own Cloudflare account."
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
  it('signs in the same way for everyone, with Google or an emailed link, and Cloudflare only as a small link', async () => {
    const { text, buttons } = await renderPrompt(null, { title: 'Sign in to CloudChef' });
    expect(text).toContain('Sign in to CloudChef');
    expect(text).toContain('Made your account with Cloudflare? Sign in with Cloudflare');
    expect(text).toContain('By continuing, you agree to the Terms and Privacy notice.');
    expect(buttons).toEqual(['Continue with Google', 'Continue with email', 'Sign in with Cloudflare']);
    expect(text).not.toContain('Workers Paid');
    expect(text).not.toContain('Last used');
  });

  it('marks how this browser signed in last', async () => {
    window.localStorage.setItem('cloudchef:last-sign-in', 'google');
    const { buttons } = await renderPrompt(null, { title: 'Sign in to CloudChef' });
    expect(buttons[0]).toBe('Continue with GoogleLast used');
    window.localStorage.clear();
  });

  it('asks someone signed in with nowhere to build where their projects should live, not to sign in again', async () => {
    const { text, buttons } = await renderPrompt(signedInWithoutAccount, { title: 'Sign in to open settings.' });
    expect(text).toContain('Where should your projects live?');
    expect(text).toContain("You're signed in as sam@acme.com.");
    expect(text).toContain("On someone else's project");
    expect(text).toContain('Ask the owner to share a project with sam@acme.com');
    // Their own account comes before an invitation: an invitation is the one they can't take up themselves.
    expect(text.indexOf('In your own Cloudflare account')).toBeLessThan(text.indexOf("On someone else's project"));
    expect(text).toContain('In your own Cloudflare account');
    expect(text).toContain('Cloudflare bills you for them');
    expect(text).toContain('What happens next');
    expect(buttons).toContain('Connect Cloudflare');
    expect(buttons).toContain('Sign out');
    expect(text).not.toContain('Continue with Google');
  });

  it("shows what happens on Cloudflare's site directly before connecting in one click", async () => {
    await renderPrompt(signedInWithoutAccount, { title: 'Sign in to open settings.' });
    const text = document.body.textContent ?? '';
    expect(text).toContain('What happens next');
    expect(text).toContain('Sign in to Cloudflare, or make a free account there.');
    expect(text).toContain('Workers Paid plan');
    expect(text).toContain('Approve CloudChef.');
    expect([...document.querySelectorAll('button')].map((button) => button.textContent)).toContain(
      'Connect Cloudflare',
    );
  });

  it('asks for a username first, as GitHub does, with a suggestion that can be saved as it is', async () => {
    await renderPrompt(signedInWithoutAccount, { title: 'Sign in to open settings.' });
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Choose your username');
    expect(dialog?.querySelector('input')?.value).toBe('sam');
    expect(dialog?.querySelector('button[type="submit"]')?.hasAttribute('disabled')).toBe(false);
    expect(dialog?.querySelector('[aria-label="Close dialog"]')).toBeNull();
  });

  it('shows a focused Connect your Cloudflare account flow for collaborators who already work on shared projects', async () => {
    const collaboratorSession: CloudflareAuthSession = {
      session: { id: 'session-2', userId: 'user-2', expiresAt: Date.now() + 86_400_000, createdAt: Date.now() },
      user: { id: 'user-2', name: 'Sara', email: 'sara@acme.com', image: null, username: 'sara' },
      context: {
        connectionId: 'conn-owner',
        accountName: 'Owner',
        orgId: 'org-owner',
        orgName: "Owner's account",
        role: 'member',
        solo: false,
        personal: false,
      },
      contexts: [
        {
          connectionId: 'conn-owner',
          accountName: 'Owner',
          orgId: 'org-owner',
          orgName: "Owner's account",
          role: 'member',
          solo: false,
          personal: false,
        },
      ],
    };
    const { text, buttons } = await renderPrompt(collaboratorSession, { title: 'Sign in to CloudChef' });
    expect(text).toContain('Connect your Cloudflare account');
    expect(text).toContain('Projects shared with sara@acme.com stay right where they are.');
    expect(text).toContain('Back to your projects');
    expect(text).not.toContain("On someone else's project");
    expect(buttons).toContain('Connect Cloudflare');
  });
});
