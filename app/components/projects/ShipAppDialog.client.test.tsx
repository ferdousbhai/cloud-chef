// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_DOWNLOAD_URL } from '~/lib/ai-prompts';
import { refreshSession } from '~/lib/auth-client';
import { ShipAppDialog } from './ShipAppDialog.client';

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(null)),
  );
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function renderDialog() {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ShipAppDialog onClose={() => undefined} /> }),
    history: createMemoryHistory(),
  });
  await router.load();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<RouterProvider router={router} />));
}

describe('ShipAppDialog', () => {
  it('defaults to With AI with 1-click prompt copying, intent toggle, Antigravity download, and manual CLI toggle', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await renderDialog();

    expect(document.querySelector(`a[href="${ANTIGRAVITY_DOWNLOAD_URL}"]`)?.textContent).toContain(
      'Download Antigravity',
    );

    const promptText = () => document.querySelector('[aria-label="AI prompt"]')?.textContent ?? '';
    expect(promptText()).toContain('personalized project');

    const saveButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Save a local folder',
    );
    await act(async () => saveButton?.click());
    expect(promptText()).toContain('save this folder as a project');

    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ai prompt"]');
    await act(async () => copyButton?.click());
    expect(writeText).toHaveBeenCalledWith(promptText());

    const installToggle = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Install CLI manually',
    );
    await act(async () => installToggle?.click());
    expect(document.querySelector('[aria-label="CLI install command"]')?.textContent).toContain(
      '/install.sh | bash && cloudchef auth login',
    );
  });

  it('offers a 1-click Connect Cloudflare upgrade when an invited collaborator clicks New project', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          session: { id: 's1', userId: 'u-sara', expiresAt: Date.now() + 60_000, createdAt: Date.now() },
          user: { id: 'u-sara', name: 'Sara', email: 'sara@example.com', image: null, username: 'sara' },
          context: {
            connectionId: 'conn-ferdous',
            accountName: 'Ferdous',
            orgId: 'org-ferdous',
            orgName: "Ferdous's account",
            role: 'member',
            solo: false,
            personal: false,
          },
          contexts: [
            {
              connectionId: 'conn-ferdous',
              accountName: 'Ferdous',
              orgId: 'org-ferdous',
              orgName: "Ferdous's account",
              role: 'member',
              solo: false,
              personal: false,
            },
          ],
        }),
      ),
    );
    await refreshSession();
    await renderDialog();

    expect(document.body.textContent).toContain('Create your own projects');
    expect(document.body.textContent).toContain('Projects shared with you stay right where they are.');
    expect([...document.querySelectorAll('button')].map((button) => button.textContent)).toContain(
      'Connect Cloudflare',
    );
  });
});
