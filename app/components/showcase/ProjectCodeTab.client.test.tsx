// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectCodeTab } from './ProjectCodeTab.client';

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

describe('ProjectCodeTab commit diff truncation visibility', () => {
  it('shows truncation banner for partial server-truncated files and expands diffs past 200 lines', async () => {
    const commitHash = 'a'.repeat(40);
    const afterText = Array.from({ length: 245 }, (_, index) => `line ${index + 1}`).join('\n');

    const commitObject = {
      hash: commitHash,
      message: 'Add large file',
      author: { name: 'Ada', email: 'ada@example.com' },
      committedAt: 1_700_000_000,
      parents: [],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/branches')) {
          return Response.json({ defaultBranch: 'main', branches: [{ name: 'main', commit: commitHash }] });
        }
        if (url.includes('/tree')) {
          return Response.json({
            commit: commitObject,
            files: [{ path: 'src/big.ts', mode: '100644', oid: '1'.repeat(40) }],
          });
        }
        if (url.includes('/blob')) {
          return Response.json({
            path: 'src/big.ts',
            oid: '1'.repeat(40),
            size: 10,
            binary: false,
            truncated: false,
            content: 'ok',
          });
        }
        if (url.includes('/commits')) {
          return Response.json({ commits: [commitObject] });
        }
        if (url.includes('/main-changes')) {
          return Response.json({ changes: [], publishes: {} });
        }
        if (url.includes('/commit-diff')) {
          return Response.json({
            commit: commitObject,
            parent: null,
            totalChanged: 1,
            files: [
              {
                path: 'src/big.ts',
                status: 'added',
                before: null,
                after: afterText,
                binary: false,
                truncated: true,
              },
            ],
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root?.render(<ProjectCodeTab projectId="proj-1" projectName="Demo" fullName="ada/demo" publishes={0} />);
    });

    // Switch to History tab and click the commit to inspect its diff.
    const historyBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('History'));
    expect(historyBtn).toBeTruthy();
    await act(async () => {
      historyBtn?.click();
    });

    const changesBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Changes');
    expect(changesBtn).toBeTruthy();
    await act(async () => {
      changesBtn?.click();
    });

    // Server-side partial truncation notice must be shown even though `after` is non-null.
    expect(host.textContent).toContain('Only part of this file is shown because it’s large.');
    // Line count indicator and expand toggle must appear instead of silently dropping lines 201..245.
    expect(host.textContent).toContain('Showing 200 of 245 lines (+45 hidden)');
    expect(host.textContent).not.toContain('line 245');

    const expandBtn = [...host.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes('Show all 245 lines'),
    );
    expect(expandBtn).toBeTruthy();
    await act(async () => {
      expandBtn?.click();
    });
    expect(host.textContent).toContain('line 245');
  });
});

describe('ProjectCodeTab after a publish', () => {
  it('shows the new files, and keeps the one that was open', async () => {
    let files: { path: string; mode: string; oid: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input), 'https://ghostbuild.dev');
        if (url.pathname.endsWith('/branches')) {
          return Response.json({ defaultBranch: 'main', branches: [] });
        }
        if (url.pathname.endsWith('/tree')) {
          return Response.json({ commit: null, files });
        }
        const file = files.find(({ path }) => path === url.searchParams.get('path'));
        const content = `${file?.path} as ${file?.oid.slice(0, 1)}`;
        return Response.json({ path: file?.path, oid: file?.oid, size: 1, binary: false, truncated: false, content });
      }),
    );
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const show = (publishes: number) =>
      act(async () =>
        root?.render(
          <ProjectCodeTab projectId="proj-1" projectName="Demo" fullName="ada/demo" publishes={publishes} />,
        ),
      );
    const file = (path: string, oid: string) => ({ path, mode: '100644', oid: oid.repeat(40) });

    await show(0);
    expect(host.textContent).toContain('No files yet');

    files = [file('a.ts', '1'), file('b.ts', '1')];
    await show(1);
    expect(host.textContent).not.toContain('No files yet');
    const open = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'b.ts');
    await act(async () => open?.click());
    expect(host.textContent).toContain('b.ts as 1');

    files = [file('a.ts', '1'), file('b.ts', '2')];
    await show(2);
    expect(host.textContent).toContain('b.ts as 2');
  });
});
