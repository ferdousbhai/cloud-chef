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
    expect(promptText()).toContain('build a project');

    const saveButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Save a local folder',
    );
    await act(async () => saveButton?.click());
    expect(promptText()).toContain('save this folder as a project');

    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ai prompt"]');
    await act(async () => copyButton?.click());
    expect(writeText).toHaveBeenCalledWith(promptText());

    const mcpToggle = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Connect AI app (MCP)',
    );
    await act(async () => mcpToggle?.click());
    expect(document.querySelector('[aria-label="Gemini MCP server URL"]')?.textContent).toContain('/mcp');
    const claudeTab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (button) => button.textContent === 'Claude',
    );
    await act(async () => claudeTab?.click());
    expect(document.querySelector('[aria-label="Claude MCP server URL"]')?.textContent).toContain('/mcp');
    const antigravityTab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (button) => button.textContent === 'Antigravity',
    );
    await act(async () => antigravityTab?.click());
    expect(document.querySelector('[aria-label="Antigravity MCP config"]')?.textContent).toContain('/mcp');
    const codexTab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (button) => button.textContent === 'ChatGPT / Codex',
    );
    await act(async () => codexTab?.click());
    expect(document.querySelector('[aria-label="ChatGPT MCP server URL"]')?.textContent).toContain('/mcp');
    expect(document.querySelector('a[href="https://chatgpt.com/#settings/Connectors"]')?.textContent).toContain(
      'Open ChatGPT Connectors',
    );
    const chromeTab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (button) => button.textContent === 'Chrome / Other',
    );
    await act(async () => chromeTab?.click());
    expect(document.querySelector('[aria-label="MCP server URL"]')?.textContent).toContain('/mcp');

    const installToggle = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Install CLI manually',
    );
    await act(async () => installToggle?.click());
    expect(document.querySelector('[aria-label="CLI install command"]')?.textContent).toContain(
      '/install.sh | bash && ghostbuild auth login',
    );
  });

  it('lets any signed-in user create their own project directly without any cloud account setup', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          session: { id: 's1', userId: 'u-sara', expiresAt: Date.now() + 60_000, createdAt: Date.now() },
          user: { id: 'u-sara', name: 'Sara', email: 'sara@example.com', image: null, username: 'sara' },
          context: {
            connectionId: 'conn-ferdous',
            accountName: 'CloudChef',
            orgId: 'org-ferdous',
            orgName: "Ferdous's space",
            role: 'member',
            solo: false,
            personal: false,
          },
          contexts: [
            {
              connectionId: 'conn-ferdous',
              accountName: 'CloudChef',
              orgId: 'org-ferdous',
              orgName: "Ferdous's space",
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

    expect(document.body.textContent).toContain('New project');
    expect(document.body.textContent).toContain('With AI');
    expect(document.body.textContent).not.toContain('Connect Cloudflare');
  });
});
