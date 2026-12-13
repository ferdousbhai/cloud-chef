// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_DOWNLOAD_URL } from '~/lib/ai-prompts';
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
    routeTree: createRootRoute({ component: () => <ShipAppDialog onClose={() => undefined} initialMethod="ai" /> }),
    history: createMemoryHistory(),
  });
  await router.load();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<RouterProvider router={router} />));
}

describe('ShipAppDialog', () => {
  it('supports starting with Antigravity or another coding agent and switching prompts', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await renderDialog();

    expect(document.querySelector(`a[href="${ANTIGRAVITY_DOWNLOAD_URL}"]`)?.textContent).toContain(
      'Download Antigravity',
    );
    expect(document.body.textContent).toContain('Claude Code / Codex / Other');

    const promptText = () => document.querySelector('[aria-label="AI prompt"]')?.textContent ?? '';
    expect(promptText()).toContain('personalized project');

    const saveButton = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Save code');
    await act(async () => saveButton?.click());
    expect(promptText()).toContain('save this folder as a new project on my CloudChef account');

    const shipButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Ship live to Cloudflare',
    );
    await act(async () => shipButton?.click());
    expect(promptText()).toContain('working cloudflare.config.ts');

    const existingButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Work on an existing project',
    );
    await act(async () => existingButton?.click());
    expect(promptText()).toContain('cloudchef repo list');

    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ai prompt"]');
    await act(async () => copyButton?.click());
    expect(writeText).toHaveBeenCalledWith(promptText());
  });
});
