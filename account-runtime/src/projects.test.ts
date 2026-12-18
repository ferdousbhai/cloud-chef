import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeArtifacts } from '../../app/test/fake-artifacts';
import { ACCOUNT_RUNTIME_MAX_FILES, ACCOUNT_RUNTIME_MAX_PATH_LENGTH } from './protocol';
import {
  accountProjectBlobsAction,
  accountProjectCommitAction,
  accountProjectOverviewAction,
  accountProjectSafetyScanAction,
  accountProjectSearchAction,
  accountProjectTabBuildAction,
  type AccountProjectsEnv,
} from './projects';
import type { TabBuildResult } from './tab-build';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

function envWithBindings(bindings: Partial<AccountProjectsEnv>): AccountProjectsEnv {
  // SAFETY: tests supply every binding the handler reads (no deployable files are committed, so PROJECT_BUILDER is unread).
  return bindings as AccountProjectsEnv;
}

function fakeEnv(artifacts: Artifacts): AccountProjectsEnv {
  return envWithBindings({
    ARTIFACTS: artifacts,
    CONTROL_PLANE_SECRET: 's'.repeat(32),
    CLOUDCHEF_CONTROL_PLANE_ENDPOINT: 'https://ghostbuild.dev',
    CLOUDFLARE_ACCOUNT_ID: 'acct-1',
    CLOUDCHEF_CONNECTION_ID: 'conn-1',
    CLOUDCHEF_CONNECTION_GENERATION: '1',
    CLOUDCHEF_ACCOUNT_RUNTIME: '1',
  });
}

function stubFetchWith(
  artifactsFetch: (input: string, init?: RequestInit) => Promise<Response>,
  role: 'edit' | 'view' = 'edit',
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('https://artifacts.test/')) {
        return artifactsFetch(url, init);
      }
      if (url.endsWith('/api/cloudflare/runtime-projects/open')) {
        return Response.json({
          orgProjectId: PROJECT_ID,
          name: 'Large Repo',
          repo: 't-large',
          defaultBranch: 'main',
          role,
          member: { name: 'Ada', email: 'ada@example.com' },
        });
      }
      if (url.endsWith('/api/cloudflare/runtime-projects/push')) {
        return new Response(null, { status: 204 });
      }
      return new Response('unexpected', { status: 500 });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('account-runtime projects limits', { timeout: 30_000 }, () => {
  it('commits edits to repos with >1,000 existing files and accepts >200 files, >300-char paths, and >500-char messages', async () => {
    const artifacts = fakeArtifacts();
    await artifacts.create('t-large');
    const initialFiles: Record<string, string> = {};
    for (let index = 0; index < ACCOUNT_RUNTIME_MAX_FILES + 50; index += 1) {
      initialFiles[`src/existing/file-${index}.ts`] = `export const existing = ${index};\n`;
    }
    await artifacts.commitDirect('t-large', 'main', initialFiles);
    stubFetchWith(artifacts.fetch);

    const deepPath = `packages/${'nested/'.repeat(50)}module.ts`;
    expect(deepPath.length).toBeGreaterThan(300);
    expect(deepPath.length).toBeLessThan(ACCOUNT_RUNTIME_MAX_PATH_LENGTH);

    const newFiles = [
      { path: deepPath, content: 'export const deep = true;\n' },
      ...Array.from({ length: 205 }, (_, index) => ({
        path: `src/batch/item-${index}.ts`,
        content: `export const n = ${index};\n`,
      })),
    ];
    const longMessage = `Bulk update\n\n${'Explain change in detail. '.repeat(30)}`;
    expect(longMessage.length).toBeGreaterThan(500);

    const response = await accountProjectCommitAction({
      request: new Request('https://runtime.test/v1/projects/commit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          branch: 'main',
          message: longMessage,
          files: newFiles,
        }),
      }),
      env: fakeEnv(artifacts),
      userId: 'ada',
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({ branch: 'main', unchanged: false });
    const filesAfter = await artifacts.filesAt('t-large', 'main');
    expect(Object.keys(filesAfter)).toHaveLength(ACCOUNT_RUNTIME_MAX_FILES + 50 + 206);
    expect(filesAfter[deepPath]).toBe('export const deep = true;\n');
  });

  it('reports ok: false and complete: false from /v1/projects/safety-scan when a blob cannot be read', async () => {
    const artifacts = fakeArtifacts();
    await artifacts.create('t-large');
    const head = await artifacts.commitDirect('t-large', 'main', { 'src/app.ts': 'export const ok = true;\n' });
    // The commit can't be fetched whole, so it is read file by file.
    stubFetchWith(async () => new Response('busy', { status: 503 }));

    const brokenArtifacts: Artifacts = {
      ...artifacts,
      async get(name: string) {
        const handle = await artifacts.get(name);
        return {
          ...handle,
          readBlob: async () => {
            throw new Error('blob read failed');
          },
        };
      },
    };

    const response = await accountProjectSafetyScanAction({
      url: new URL(`https://runtime.test/v1/projects/safety-scan?project=${PROJECT_ID}`),
      env: fakeEnv(brokenArtifacts),
      userId: 'ada',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      commit: head,
      ok: false,
      complete: false,
      skippedFiles: 1,
      findings: [],
    });
  });

  it('searches text files with prefix, regex, case sensitivity, and skips binary blobs', async () => {
    const artifacts = fakeArtifacts();
    await artifacts.create('t-large');
    const head = await artifacts.commitDirect('t-large', 'main', {
      'README.md': 'Price is $10\n',
      'src/pricing.ts': 'export const formatPrice = (n: number) => `$${n}`;\nexport const CURRENCY = "USD";\n',
      'src/other.ts': 'export const label = "price";\n',
      'assets/icon.bin': '\u0000\u0001price\u0002',
    });
    stubFetchWith(artifacts.fetch);

    const res = await accountProjectSearchAction({
      url: new URL(`https://runtime.test/v1/projects/search?project=${PROJECT_ID}&q=price&prefix=src`),
      env: fakeEnv(artifacts),
      userId: 'ada',
      readOnly: false,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      commit: head,
      ref: 'main',
      query: 'price',
      truncated: false,
      scannedFiles: 2,
      skippedFiles: 0,
      matches: [
        { path: 'src/other.ts', line: 1, text: 'export const label = "price";' },
        { path: 'src/pricing.ts', line: 1, text: 'export const formatPrice = (n: number) => `$${n}`;' },
      ],
    });

    const regexRes = await accountProjectSearchAction({
      url: new URL(
        `https://runtime.test/v1/projects/search?project=${PROJECT_ID}&q=${encodeURIComponent('CURRENCY.*USD')}&regex=1&caseSensitive=1`,
      ),
      env: fakeEnv(artifacts),
      userId: 'ada',
      readOnly: true,
      scopedProjectId: PROJECT_ID,
    });
    expect(regexRes.status).toBe(200);
    expect(await regexRes.json()).toMatchObject({
      commit: head,
      skippedFiles: 1,
      matches: [{ path: 'src/pricing.ts', line: 2 }],
    });
  });

  it('applies surgical edits in-runtime on /v1/projects/commit, batch-reads via /v1/projects/blobs, and summarizes via /v1/projects/overview', async () => {
    const artifacts = fakeArtifacts();
    await artifacts.create('t-large');
    await artifacts.commitDirect('t-large', 'main', {
      'package.json': '{"name":"demo","scripts":{"build":"vite build"}}\n',
      'src/App.tsx': 'const title = "Shop";\nconst price = "$10";\nconst note = "Shop";\n',
      'assets/icon.bin': '\u0000\u0001\u0002',
    });
    stubFetchWith(artifacts.fetch);

    // 1. Ambiguous edit is refused cleanly with 422.
    const ambiguous = await accountProjectCommitAction({
      request: new Request('https://runtime.test/v1/projects/commit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          edits: [{ path: 'src/App.tsx', oldText: 'Shop', newText: 'Store' }],
        }),
      }),
      env: fakeEnv(artifacts),
      userId: 'ada',
    });
    expect(ambiguous.status).toBe(422);
    expect(await ambiguous.text()).toContain('2 matches');

    // 2. Binary file edit is refused with 422.
    const binaryErr = await accountProjectCommitAction({
      request: new Request('https://runtime.test/v1/projects/commit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          edits: [{ path: 'assets/icon.bin', oldText: 'a', newText: 'b' }],
        }),
      }),
      env: fakeEnv(artifacts),
      userId: 'ada',
    });
    expect(binaryErr.status).toBe(422);

    // 3. Valid sequential edits apply in one hop, preserving `$&` / `$1` verbatim.
    const committed = await accountProjectCommitAction({
      request: new Request('https://runtime.test/v1/projects/commit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          message: 'Update price and brand',
          edits: [
            { path: 'src/App.tsx', oldText: '"$10"', newText: '"$& / $1 / €20"' },
            { path: 'src/App.tsx', oldText: 'Shop', newText: 'Store', replaceAll: true },
          ],
        }),
      }),
      env: fakeEnv(artifacts),
      userId: 'ada',
    });
    expect(committed.status).toBe(201);
    expect(await committed.json()).toMatchObject({
      branch: 'main',
      unchanged: false,
      editedFiles: [{ path: 'src/App.tsx', replacements: 3 }],
    });
    const filesAfter = await artifacts.filesAt('t-large', 'main');
    expect(filesAfter['src/App.tsx']).toBe(
      'const title = "Store";\nconst price = "$& / $1 / €20";\nconst note = "Store";\n',
    );

    // 4. Batch blobs reads existing + reports missing paths in one call.
    const blobsRes = await accountProjectBlobsAction({
      request: new Request('https://runtime.test/v1/projects/blobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          paths: ['package.json', 'src/App.tsx', 'missing.txt'],
        }),
      }),
      env: fakeEnv(artifacts),
      userId: 'ada',
      readOnly: true,
      scopedProjectId: PROJECT_ID,
    });
    expect(blobsRes.status).toBe(200);
    expect(await blobsRes.json()).toMatchObject({
      ref: 'main',
      files: [
        { path: 'package.json', binary: false },
        {
          path: 'src/App.tsx',
          content: 'const title = "Store";\nconst price = "$& / $1 / €20";\nconst note = "Store";\n',
        },
        { path: 'missing.txt', missing: true },
      ],
    });

    // 5. Project overview returns sorted file list + keyFiles (`package.json`) in one call.
    const overviewRes = await accountProjectOverviewAction({
      url: new URL(`https://runtime.test/v1/projects/overview?project=${PROJECT_ID}`),
      env: fakeEnv(artifacts),
      userId: 'ada',
      readOnly: true,
      scopedProjectId: PROJECT_ID,
    });
    expect(overviewRes.status).toBe(200);
    expect(await overviewRes.json()).toMatchObject({
      ref: 'main',
      totalFiles: 3,
      truncated: false,
      files: ['assets/icon.bin', 'package.json', 'src/App.tsx'],
      keyFiles: {
        'package.json': { content: '{"name":"demo","scripts":{"build":"vite build"}}\n', truncated: false },
      },
    });
  });

  it('requests inline publish for static-raw commits when waitForStaticPublish is set and returns liveUrl', async () => {
    const artifacts = fakeArtifacts();
    await artifacts.create('t-large');
    await artifacts.commitDirect('t-large', 'main', { 'index.html': '<h1>Hello</h1>\n' });
    stubFetchWith(artifacts.fetch);

    const enqueue = vi.fn(async () => ({
      queued: true,
      deploymentId: 'dep-static-1',
      state: 'live' as const,
      liveUrl: 'https://demo.ghostbuild.dev',
    }));
    const builders = Object.assign(Object.create(null), {
      idFromName: String,
      get: () => ({ enqueue }),
    });

    const response = await accountProjectCommitAction({
      request: new Request('https://runtime.test/v1/projects/commit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgProjectId: PROJECT_ID,
          edits: [{ path: 'index.html', oldText: 'Hello', newText: 'World' }],
          waitForStaticPublish: true,
        }),
      }),
      env: { ...fakeEnv(artifacts), PROJECT_BUILDER: builders },
      userId: 'ada',
    });

    expect(response.status).toBe(201);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        orgProjectId: PROJECT_ID,
        branch: 'main',
        runInline: true,
      }),
    );
    expect(await response.json()).toMatchObject({
      branch: 'main',
      deployable: true,
      deployState: 'live',
      liveUrl: 'https://demo.ghostbuild.dev',
    });
  });
});

describe('a build done in a member’s tab', () => {
  const TAB_ID = '22222222-2222-4222-8222-222222222222';
  const DEPLOYMENT_ID = '33333333-3333-4333-8333-333333333333';

  function deliver(finishTabBuild: (result: TabBuildResult) => Promise<boolean>): Promise<Response> {
    const form = new FormData();
    form.set('log', 'built');
    form.set('site', new Blob(['zip']));
    const url = new URL('https://runtime.test/v1/projects/tab-build');
    url.search = new URLSearchParams({ project: PROJECT_ID, tab: TAB_ID, deployment: DEPLOYMENT_ID }).toString();
    const builder = { finishTabBuild };
    // The action only looks a builder up by the project's id and hands it the result.
    const builders = Object.assign(Object.create(null), { idFromName: String, get: () => builder });
    return accountProjectTabBuildAction({
      request: new Request(url, { method: 'POST', body: form }),
      url,
      env: { ...fakeEnv(fakeArtifacts()), PROJECT_BUILDER: builders },
      userId: 'user-1',
    });
  }

  it('takes the site and the log from someone who may change the project', async () => {
    stubFetchWith(async () => new Response(null, { status: 404 }));
    const finish = vi.fn(async () => true);
    expect(await (await deliver(finish)).json()).toEqual({ accepted: true });
    expect(finish).toHaveBeenCalledWith({
      deploymentId: DEPLOYMENT_ID,
      log: 'built',
      site: new TextEncoder().encode('zip'),
    });
  });

  it('refuses it from someone who may only look', async () => {
    stubFetchWith(async () => new Response(null, { status: 404 }), 'view');
    const finish = vi.fn(async () => true);
    expect((await deliver(finish)).status).toBe(403);
    expect(finish).not.toHaveBeenCalled();
  });
});
