// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectDeploysTab } from './ProjectDeploysTab.client';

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

describe('ProjectDeploysTab HealthSummaryCard', () => {
  it('renders an expander for >5 secret findings and shows all 5 server-returned recent errors', async () => {
    const findings = Array.from({ length: 7 }, (_, index) => ({
      path: `src/secret-${index + 1}.ts`,
      line: index + 1,
      kind: 'secret_value' as const,
      label: 'OpenAI API key',
    }));
    const recentErrors = Array.from({ length: 5 }, (_, index) => ({
      timestamp: 1_700_000_000_000 + index,
      statusCode: 500,
      outcome: 'exception',
      message: `Error number ${index + 1}`,
    }));

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/deployments')) {
          return Response.json({ deployments: [], canRetry: false, canViewLogs: true });
        }
        if (url.includes('/health')) {
          return Response.json({
            siteUrl: 'https://demo.ghostbuild.dev',
            siteFrameable: true,
            isPublic: false,
            workerName: 'cc-demo',
            secretsCount: 1,
            domains: [],
            safety: { status: 'warning', findings },
            runtime: { status: 'errors', errorCount24h: 5, recentErrors },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root?.render(<ProjectDeploysTab projectId="proj-1" projectName="Demo" fullName="ada/demo" canEdit />);
    });

    // All 5 runtime errors must be rendered immediately (no silent .slice(0, 3)).
    for (let i = 1; i <= 5; i += 1) {
      expect(host.textContent).toContain(`Error number ${i}`);
    }

    // Secret findings show 5 initially with an explicit expander for the remaining 2.
    expect(host.textContent).toContain('src/secret-5.ts:5');
    expect(host.textContent).not.toContain('src/secret-7.ts:7');
    const showMoreBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Show 2 more'));
    expect(showMoreBtn).toBeTruthy();

    await act(async () => {
      showMoreBtn?.click();
    });
    expect(host.textContent).toContain('src/secret-7.ts:7');
  });

  it('shows incomplete safety scan status visibly instead of No exposed secrets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/deployments')) {
          return Response.json({ deployments: [], canRetry: false, canViewLogs: true });
        }
        if (url.includes('/health')) {
          return Response.json({
            siteUrl: 'https://demo.ghostbuild.dev',
            siteFrameable: true,
            isPublic: false,
            workerName: 'cc-demo',
            secretsCount: 0,
            domains: [],
            safety: { status: 'incomplete', findings: [], skippedFiles: 3 },
            runtime: { status: 'ok', errorCount24h: 0, recentErrors: [] },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root?.render(<ProjectDeploysTab projectId="proj-1" projectName="Demo" fullName="ada/demo" canEdit />);
    });

    expect(host.textContent).toContain('Safety scan incomplete');
    expect(host.textContent).toContain('3 files not scanned');
    expect(host.textContent).not.toContain('No exposed secrets');
  });
});
