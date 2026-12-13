// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCommit } from '~/lib/cloudflare/projects.client';
import { ProjectHistoryDialog } from './ProjectHistoryDialog.client';

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);
const TEAM_PROJECT = '55555555-5555-4555-8555-555555555555';
const commits: ProjectCommit[] = [
  {
    hash: FIRST,
    message: 'Add a booking form\n\nCloudChef-Revision: 1234',
    author: { name: 'Ada', email: 'ada@example.com' },
    committedAt: Math.floor(Date.now() / 1_000) - 3_600,
    parents: [SECOND],
  },
  {
    hash: SECOND,
    message: 'First publish',
    author: { name: '', email: 'grace@example.com' },
    committedAt: Math.floor(Date.now() / 1_000) - 86_400,
    parents: [],
  },
];

const commitRequests: string[] = [];
const archiveRequests: string[] = [];

/** The control-plane project history and archive routes as the browser reaches them. */
async function server(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  if (url.startsWith(`/api/projects/${TEAM_PROJECT}/commits?`)) {
    commitRequests.push(url);
    return Response.json({ commits });
  }
  if (url === `/api/projects/${TEAM_PROJECT}/main-changes?limit=100`) {
    return Response.json({
      changes: [
        {
          kind: 'push',
          by: { id: 'u-sara', name: 'Sara' },
          // Main's first push, which brought both versions.
          oldCommit: null,
          newCommit: FIRST,
          at: Date.now() - 600_000,
        },
      ],
      publishes: { [FIRST]: 'live' },
    });
  }
  if (url.startsWith(`/api/projects/${TEAM_PROJECT}/archive?`)) {
    archiveRequests.push(url);
    return new Response(new Blob(['zip']), { headers: { 'Content-Type': 'application/zip' } });
  }
  return Response.json({ error: 'Not here.' }, { status: 404 });
}

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(server));
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:archive' });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
  commitRequests.length = 0;
  archiveRequests.length = 0;
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function render() {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root?.render(<ProjectHistoryDialog projectId={TEAM_PROJECT} name="Booking site" onClose={() => undefined} />),
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain('Add a booking form'));
}

function labelled(name: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  if (!found) {
    throw new Error(`No button labelled ${name}`);
  }
  return found;
}

describe('ProjectHistoryDialog', () => {
  it('lists each commit by its first line, author and short hash', async () => {
    await render();

    expect(commitRequests).toEqual([`/api/projects/${TEAM_PROJECT}/commits?ref=main&limit=30&offset=0`]);
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('CloudChef-Revision');
    expect(text).toContain('Ada');
    expect(text).toContain('grace@example.com');
    expect(text).toContain('aaaaaaa');
  });

  it('says who published a version and which one is live, from the control plane', async () => {
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Published by Sara 10 minutes ago'));
    const versions = [...document.querySelectorAll('li')].map((item) => item.textContent ?? '');
    expect(versions[0]).toContain('Live');
    // The older version reached main in the same push, as its earlier commit.
    expect(versions[1]).not.toContain('Live');
    expect(versions[1]).not.toContain('Published by');
    expect(versions[1]).toContain('Went live with a later version');
  });

  it("downloads a commit's files from the archive route", async () => {
    await render();

    await act(async () => labelled('Download ZIP of aaaaaaa').click());

    await vi.waitFor(() => expect(archiveRequests).toEqual([`/api/projects/${TEAM_PROJECT}/archive?ref=${FIRST}`]));
  });
});
