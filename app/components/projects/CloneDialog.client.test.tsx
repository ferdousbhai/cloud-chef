// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_DOWNLOAD_URL } from '~/lib/ai-prompts';
import { CloneDialog } from './CloneDialog.client';

const TEAM_PROJECT = '11111111-1111-4111-8111-111111111111';

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function render(element: ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(element));
}

const command = (label: string) => document.querySelector(`[aria-label="${label}"]`)?.textContent;

describe('CloneDialog', () => {
  it('supports Antigravity and other AI coding agents, plus copying the project prompt and CLI/git commands', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await render(
      <CloneDialog
        projectId={TEAM_PROJECT}
        name="Booking site"
        fullName="sara/booking-site"
        onClose={() => undefined}
      />,
    );

    expect(document.body.textContent).toContain('For developers: terminal install');
    const devToggle = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'For developers: terminal install',
    );
    await act(async () => devToggle?.click());
    const downloadLink = document.querySelector<HTMLAnchorElement>(`a[href="${ANTIGRAVITY_DOWNLOAD_URL}"]`);
    expect(downloadLink?.textContent).toContain('Download Antigravity');
    expect(command('AI prompt')).toContain('ghostbuild repo clone sara/booking-site');
    expect(command('ghostbuild command')).toBe('ghostbuild repo clone sara/booking-site');
    expect(command('git command')).toBe(`git clone ${window.location.origin}/sara/booking-site.git`);
    expect(document.body.textContent).not.toContain('artifacts');

    const copyPrompt = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ai prompt"]');
    await act(async () => copyPrompt?.click());
    expect(writeText).toHaveBeenCalledWith(command('AI prompt'));

    const copy = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the ghostbuild command"]');
    await act(async () => copy?.click());
    expect(writeText).toHaveBeenCalledWith('ghostbuild repo clone sara/booking-site');
    expect(document.body.textContent).toContain('Copied');
  });

  it('uses a remix prompt when the viewer cannot edit the project directly', async () => {
    await render(
      <CloneDialog
        projectId={TEAM_PROJECT}
        name="Booking site"
        fullName="sara/booking-site"
        canEdit={false}
        onClose={() => undefined}
      />,
    );

    expect(command('AI prompt')).toContain('ghostbuild repo fork sara/booking-site --clone');
    expect(command('ghostbuild remix command')).toBe('ghostbuild repo fork sara/booking-site --clone');
    expect(command('ghostbuild command')).toBe('ghostbuild repo clone sara/booking-site');
  });

  it('falls back to the project id when it has no username/slug full name yet', async () => {
    await render(<CloneDialog projectId={TEAM_PROJECT} name="Booking site" onClose={() => undefined} />);

    expect(command('AI prompt')).toContain(`ghostbuild repo clone ${TEAM_PROJECT}`);
    expect(command('ghostbuild command')).toBe(`ghostbuild repo clone ${TEAM_PROJECT}`);
    expect(command('git command')).toBe(`git clone ${window.location.origin}/git/${TEAM_PROJECT}.git`);
  });
});
