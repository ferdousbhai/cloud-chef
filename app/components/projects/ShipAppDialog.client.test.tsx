// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_DOWNLOAD_URL, ANTIGRAVITY_EFFORT, ANTIGRAVITY_MODEL } from '~/lib/ai-prompts';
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
  it('walks through downloading Antigravity, picking Gemini 4 Neon + XHigh, and switching example prompts', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await renderDialog();

    expect(document.querySelector(`a[href="${ANTIGRAVITY_DOWNLOAD_URL}"]`)?.textContent).toContain(
      'Download Antigravity',
    );
    expect(document.body.textContent).toContain(ANTIGRAVITY_MODEL);
    expect(document.body.textContent).toContain(ANTIGRAVITY_EFFORT);

    const promptText = () => document.querySelector('[aria-label="AI prompt"]')?.textContent ?? '';
    expect(promptText()).toContain('ship this app to my CloudChef account');

    const existingButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Work on a CloudChef project',
    );
    await act(async () => existingButton?.click());
    expect(promptText()).toContain('cloudchef repo list');

    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ai prompt"]');
    await act(async () => copyButton?.click());
    expect(writeText).toHaveBeenCalledWith(promptText());
  });
});
