// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  it('clones a project by its name through CloudChef, with no token in the command, and copies it', async () => {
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

    expect(command('cloudchef command')).toBe('cloudchef repo clone sara/booking-site');
    expect(command('git command')).toBe(`git clone ${window.location.origin}/sara/booking-site.git`);
    expect(document.body.textContent).not.toContain('artifacts');

    const copy = document.querySelector<HTMLButtonElement>('button[aria-label="Copy the cloudchef command"]');
    await act(async () => copy?.click());
    expect(writeText).toHaveBeenCalledWith('cloudchef repo clone sara/booking-site');
    expect(document.body.textContent).toContain('Copied');
  });

  it('falls back to the project id when it has no username/slug full name yet', async () => {
    await render(<CloneDialog projectId={TEAM_PROJECT} name="Booking site" onClose={() => undefined} />);

    expect(command('cloudchef command')).toBe(`cloudchef repo clone ${TEAM_PROJECT}`);
    expect(command('git command')).toBe(`git clone ${window.location.origin}/git/${TEAM_PROJECT}.git`);
  });
});
