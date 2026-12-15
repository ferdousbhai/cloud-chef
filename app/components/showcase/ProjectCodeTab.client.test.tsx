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
      root?.render(<ProjectCodeTab projectId="proj-1" projectName="Demo" fullName="ada/demo" />);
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
    expect(host.textContent).toContain('Preview truncated');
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
