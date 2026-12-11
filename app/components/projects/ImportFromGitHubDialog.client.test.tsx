// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCreatedResult } from '~/lib/cloudflare/projects.client';
import type { GitHubAccountToReuse, GitHubRepository } from '~/lib/github-app.client';
import { ImportFromGitHubDialog } from './ImportFromGitHubDialog.client';

let installed: GitHubRepository[] | null;
let reusable: GitHubAccountToReuse[];
let imported: ProjectCreatedResult;
const requests: { url: string; body: string | null }[] = [];

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  requests.push({ url, body: init?.body ? String(init.body) : null });
  if (url.startsWith('/api/organizations/github/repositories')) {
    return Response.json({ repositories: installed ?? [], reusable });
  }
  if (url === '/api/organizations/github/start') {
    return Response.json({ installUrl: '#github-install' });
  }
  if (url === '/api/organizations/github/reuse') {
    return Response.json({ authorizeUrl: '#github-authorize' }, { status: 201 });
  }
  if (url === '/api/projects/import') {
    return Response.json(imported, { status: 201 });
  }
  return Response.json({ error: 'Not here.' }, { status: 404 });
}

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(server));
  requests.length = 0;
  installed = null;
  reusable = [];
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function render(orgId: string | null, onOpenProject: (fullName: string | null) => void = () => undefined) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root?.render(<ImportFromGitHubDialog orgId={orgId} onOpenProject={onOpenProject} onClose={() => undefined} />),
  );
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Checking which repositories'));
}

async function typeAddress(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[inputmode="url"]');
  await act(async () => {
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

async function submit() {
  await act(async () => document.querySelector('form')?.requestSubmit());
}

function buttonWithText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.includes(text),
  );
}

function importBodies() {
  return requests.filter(({ url }) => url === '/api/projects/import').map(({ body }) => JSON.parse(body ?? 'null'));
}

describe('ImportFromGitHubDialog', () => {
  it('imports a pasted repository address and opens the project', async () => {
    imported = { projectId: 'proj-9', initialId: 'proj-9', fullName: 'acme/storefront' };
    const onOpenProject = vi.fn();
    await render(null, onOpenProject);

    await typeAddress('https://github.com/acme/storefront.git');
    await submit();

    await vi.waitFor(() => expect(onOpenProject).toHaveBeenCalledWith('acme/storefront'));
    expect(importBodies()).toEqual([{ url: 'https://github.com/acme/storefront' }]);
  });

  it('offers to install the GitHub App for private repositories', async () => {
    await render('org-1');

    expect(buttonWithText('Use my GitHub account here')).toBeUndefined();
    await act(async () => buttonWithText('Install CloudChef Import on GitHub')?.click());

    expect(requests[0]?.url).toBe('/api/organizations/github/repositories?orgId=org-1');
    const start = requests.find(({ url }) => url === '/api/organizations/github/start');
    expect(JSON.parse(start?.body ?? 'null')).toMatchObject({ orgId: 'org-1' });
    expect(JSON.parse(start?.body ?? 'null').callbackURL).toContain('import=github');
  });

  it('uses the GitHub account the App is already on, through GitHub confirming who it is', async () => {
    reusable = [{ installationId: 4242, accountLogin: 'ferdousbhai' }];
    await render(null);

    expect(document.body.textContent).toContain(
      "The App is already on your GitHub account (ferdousbhai). CloudChef will ask GitHub to confirm it's you, then you can import from it here too.",
    );
    expect(buttonWithText('Install CloudChef Import on GitHub')).toBeUndefined();
    await act(async () => buttonWithText('Use my GitHub account here')?.click());

    await vi.waitFor(() => expect(window.location.hash).toBe('#github-authorize'));
    const reuse = requests.find(({ url }) => url === '/api/organizations/github/reuse');
    expect(JSON.parse(reuse?.body ?? 'null')).toMatchObject({ installationId: 4242 });
    expect(JSON.parse(reuse?.body ?? 'null').callbackURL).toContain('import=github');
    expect(requests.some(({ url }) => url === '/api/organizations/github/start')).toBe(false);
  });

  it('lists the repositories the installed App can read', async () => {
    installed = [{ id: 1, fullName: 'acme/private-site', defaultBranch: 'main', private: true }];
    await render(null);

    expect(requests[0]?.url).toBe('/api/organizations/github/repositories');
    expect([...document.querySelectorAll('option')].map((option) => option.textContent)).toContain(
      'acme/private-site (private)',
    );
  });
});
