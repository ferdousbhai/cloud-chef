import { describe, expect, it } from 'vitest';
import {
  addedResources,
  boundDatabases,
  collaboratorRefusal,
  deployApiDecision,
  deployBindingsCheck,
  deployTenantIsolationCheck,
  isDatabaseAllowedForProject,
  isProjectScopedResourceName,
  managedWorkerName,
  projectResourcePrefix,
} from './deploy-api-policy';
import {
  buildPlan,
  deployWorkerName,
  hasCloudflareConfig,
  hasDeployableProjectFiles,
  readBuildPlan,
  unpublishedPreviewRefusal,
} from './project-build-plan';

const PACKAGE = JSON.stringify({ scripts: { build: 'cf build' } });

describe("a project's build plan", () => {
  it('builds a cf project with its lockfile package manager and build script', () => {
    const plan = buildPlan({
      'package.json': PACKAGE,
      'package-lock.json': '{}',
      'cloudflare.config.ts': '',
    });
    expect(plan).toEqual({
      deployable: true,
      mode: 'cloudflare',
      packageManager: 'npm',
      install: 'npm ci',
      build: 'npm run build',
      outputDir: null,
      entry: null,
      spa: false,
      workerName: '',
      migrations: [],
    });
  });

  it('installs with the package manager declared in package.json or inferred from its lockfile', () => {
    expect(
      buildPlan({
        'package.json': JSON.stringify({ packageManager: 'pnpm@10.27.0', scripts: { build: 'vite build' } }),
        'pnpm-lock.yaml': 'lockfileVersion: 9',
        'cloudflare.config.ts': '',
      }),
    ).toEqual({
      deployable: true,
      mode: 'cloudflare',
      packageManager: 'pnpm',
      install: 'pnpm install --frozen-lockfile',
      build: 'pnpm run build',
      outputDir: null,
      entry: null,
      spa: false,
      workerName: '',
      migrations: [],
    });
    expect(buildPlan({ 'package.json': PACKAGE, 'cloudflare.config.mjs': '' })).toMatchObject({
      install: 'npm install',
    });
    expect(
      buildPlan({ 'package.json': PACKAGE, 'yarn.lock': '', '.yarnrc.yml': '', 'cloudflare.config.ts': '' }),
    ).toMatchObject({
      install: 'yarn install --immutable',
    });
  });

  it('auto-detects pure static HTML sites with zero config', () => {
    expect(buildPlan({ 'index.html': '<h1>Hi</h1>' })).toMatchObject({
      deployable: true,
      mode: 'static-raw',
      install: null,
      build: null,
      outputDir: '.',
    });
  });

  it('auto-detects standard Vite/React/Astro web apps without ghostbuild.json', () => {
    const plan = buildPlan({
      'package.json': JSON.stringify({
        dependencies: { react: '^19.0.0' },
        devDependencies: { vite: '^6.0.0' },
        scripts: { build: 'vite build' },
      }),
      'pnpm-lock.yaml': 'lockfileVersion: 9',
    });
    expect(plan).toMatchObject({
      deployable: true,
      mode: 'static-build',
      packageManager: 'pnpm',
      install: 'pnpm install --frozen-lockfile',
      build: 'pnpm run build',
      outputDir: null,
      spa: true,
    });
  });

  it('supports provider-agnostic ghostbuild.json for static, server, managed add-ons, and opt-out', () => {
    expect(buildPlan({ 'ghostbuild.json': JSON.stringify({ deploy: false }), 'index.html': '<h1>Hi</h1>' })).toEqual({
      deployable: false,
      reason: 'This project is set to code-only in ghostbuild.json.',
    });

    expect(
      buildPlan({
        'ghostbuild.json': JSON.stringify({
          type: 'server',
          entry: 'src/server.ts',
          output: 'dist',
          database: true,
          storage: true,
          kv: true,
        }),
        'package.json': JSON.stringify({ scripts: { build: 'vite build' } }),
      }),
    ).toMatchObject({
      deployable: true,
      mode: 'server-build',
      entry: 'src/server.ts',
      outputDir: 'dist',
      addons: { database: true, storage: true, kv: true },
    });

    expect(buildPlan({ 'ghostbuild.json': JSON.stringify({ type: 'server' }) })).toMatchObject({
      deployable: false,
      reason: expect.stringContaining('entry'),
    });

    const longBuild = `pnpm --filter @org/web --filter @org/shared ${'--define FOO=bar '.repeat(20)}build`;
    const deepOutput = `packages/${'nested/'.repeat(35)}dist`;
    expect(longBuild.length).toBeGreaterThan(240);
    expect(deepOutput.length).toBeGreaterThan(200);
    expect(
      buildPlan({
        'ghostbuild.json': JSON.stringify({
          type: 'static',
          build: longBuild,
          output: deepOutput,
        }),
        'package.json': JSON.stringify({ scripts: { build: 'vite build' } }),
      }),
    ).toMatchObject({
      deployable: true,
      mode: 'static-build',
      build: longBuild,
      outputDir: deepOutput,
    });

    expect(
      buildPlan({
        'ghostbuild.json': JSON.stringify({ build: 'echo hi\necho bye', output: 'dist' }),
      }),
    ).toMatchObject({
      deployable: false,
      reason: expect.stringContaining('single line'),
    });
  });

  it('keeps pure code-only projects (Python, Go, Node libraries) as code only', () => {
    expect(buildPlan({})).toMatchObject({ deployable: false });
    expect(buildPlan({ 'package.json': JSON.stringify({ name: 'my-lib', main: 'index.js' }) })).toMatchObject({
      deployable: false,
    });
  });

  it('keeps a project without package.json, cloudflare.config.ts, or a build script as code only, saying why', () => {
    expect(buildPlan({ 'package.json': PACKAGE })).toMatchObject({ deployable: false });
    expect(buildPlan({ 'cloudflare.config.ts': '' })).toMatchObject({ deployable: false });
    expect(buildPlan({ 'package.json': '{}', 'cloudflare.config.ts': '' })).toMatchObject({
      deployable: false,
      reason: expect.stringContaining('no build script'),
    });
    expect(buildPlan({ 'package.json': '{ not json', 'cloudflare.config.ts': '' })).toMatchObject({
      deployable: false,
    });
  });
});

describe('the Worker an uploaded project deploys as', () => {
  const project = 'eb652428-92ce-498e-8457-37e871c36aea';

  it('is the name its config gives, unless the account has a Worker by that name already, or it is CloudChef’s', () => {
    expect(
      deployWorkerName({ recorded: null, configName: 'glossary', projectId: project, configNameTaken: false }),
    ).toEqual({
      name: 'glossary',
      nameTaken: false,
    });
    expect(
      deployWorkerName({ recorded: null, configName: 'glossary', projectId: project, configNameTaken: true }),
    ).toEqual({
      name: 'glossary-eb65',
      nameTaken: true,
    });
    expect(
      deployWorkerName({ recorded: null, configName: 'cloudchef', projectId: project, configNameTaken: false }).name,
    ).toBe('site-cloudchef-eb65');
    // Once it has deployed, it keeps its Worker.
    expect(
      deployWorkerName({ recorded: 'glossary-eb65', configName: 'glossary', projectId: project, configNameTaken: true })
        .name,
    ).toBe('glossary-eb65');
  });
});

describe('a preview of a project that was never published', () => {
  it('is refused with what to do, only when Cloudflare says the Worker is not there', () => {
    expect(unpublishedPreviewRefusal('preview', 404)).toContain('Push to main first, then push this branch again');
    expect(unpublishedPreviewRefusal('preview', 200)).toBeNull();
    // An answer that says nothing of the Worker decides nothing: the upload goes ahead.
    expect(unpublishedPreviewRefusal('preview', 500)).toBeNull();
    expect(unpublishedPreviewRefusal('preview', 0)).toBeNull();
  });

  it('never stops a publish of main, which is what makes the Worker', () => {
    expect(unpublishedPreviewRefusal('production', 404)).toBeNull();
  });
});

describe("what a deploy may ask of Cloudflare's API", () => {
  const context = { accountId: 'acc', workerName: 'glossary' };
  const decide = (method: string, path: string) =>
    deployApiDecision({ method, pathname: `/client/v4${path}` }, context);

  it('writes only its own Worker, once its bindings are checked, and makes the resources its config asks for', () => {
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary')).toBe('check_bindings');
    expect(decide('POST', '/accounts/acc/workers/scripts/glossary/assets-upload-session')).toBe('check_bindings');
    expect(decide('POST', '/accounts/acc/workers/scripts/glossary/versions')).toBe('check_bindings');
    expect(decide('POST', '/accounts/acc/d1/database')).toBe('check_new_resource');
    expect(decide('POST', '/accounts/acc/queues')).toBe('check_new_resource');
    expect(decide('POST', '/accounts/acc/queues/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/consumers')).toBe(
      'check_queue_consumer',
    );
    expect(decide('PUT', '/accounts/acc/workflows/glossary-orders')).toBe('check_workflow');
    expect(decide('PUT', '/accounts/acc/workflows/cloudchef-project-deletion')).toBe('refused');
    expect(decide('GET', '/accounts/acc/d1/database/glossary-db')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/queues')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/workflows/glossary-orders')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/workflows/cloudchef-project-deletion')).toBe('refused');
    expect(decide('POST', '/accounts/acc/d1/database/11111111-1111-4111-8111-111111111111/query')).toBe(
      'check_database',
    );
    expect(decide('PUT', '/accounts/acc/workers/scripts/cloudchef')).toBe('refused');
    expect(decide('PUT', '/accounts/acc/workers/scripts/other-site')).toBe('refused');
    expect(decide('DELETE', '/accounts/acc/workers/scripts/glossary')).toBe('refused');
  });

  it('reads its own Worker and the resources by name, but no stored data, other Workers, nor another account', () => {
    expect(decide('GET', '/accounts/acc/workers/subdomain')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/workers/services/glossary')).toBe('with_token');
    // Wrangler reads its Worker's workers.dev settings through the newer Workers API.
    expect(decide('GET', '/accounts/acc/workers/workers/glossary')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/workers/workers/other-site')).toBe('refused');
    expect(decide('GET', '/memberships')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/storage/kv/namespaces')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/r2/buckets/glossary-files')).toBe('with_token');
    expect(decide('GET', '/accounts/acc/r2/buckets/glossary-files/objects/secret')).toBe('refused');
    expect(decide('GET', '/accounts/acc/storage/kv/namespaces/ns/values/secret')).toBe('refused');
    expect(decide('GET', '/accounts/acc/workers/scripts/other-site/settings')).toBe('refused');
    expect(decide('GET', '/accounts/acc/secrets_store/stores')).toBe('refused');
    expect(decide('GET', '/accounts/other/workers/scripts')).toBe('refused');
  });

  it('refuses encoded or dotted paths, and paths outside the API', () => {
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary/..%2fcloudchef')).toBe('refused');
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary/../cloudchef')).toBe('refused');
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary//x')).toBe('refused');
    expect(deployApiDecision({ method: 'GET', pathname: '/memberships' }, context)).toBe('refused');
  });

  it('sets its cron schedules, but claims no hostname through custom domains or routes', () => {
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary/schedules')).toBe('with_token');
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary/domains/records')).toBe('refused');
    expect(decide('PUT', '/accounts/acc/workers/scripts/glossary/routes')).toBe('refused');
  });

  it('sends asset uploads on with their own authorization', () => {
    expect(decide('POST', '/accounts/acc/workers/assets/upload')).toBe('as_sent');
  });
});

describe("a deployed Worker's bindings", () => {
  const check = (settings: Parameters<typeof deployBindingsCheck>[0]) => deployBindingsCheck(settings, 'glossary');

  it('may use the account’s own resources, which D1 and KV are looked up by id first', () => {
    expect(
      check({
        bindings: [
          { type: 'd1', name: 'DB', id: 'db-1' },
          { type: 'kv_namespace', name: 'CACHE', namespace_id: 'kv-1' },
          { type: 'r2_bucket', name: 'FILES', bucket_name: 'glossary-files' },
          { type: 'durable_object_namespace', name: 'ROOMS', class_name: 'Room' },
          { type: 'assets', name: 'ASSETS' },
        ],
      }),
    ).toEqual({ lookups: { databases: ['db-1'], namespaces: ['kv-1'] } });
  });

  it('never reaches CloudChef’s own Workers, Durable Objects, Secrets Store or resources', () => {
    for (const binding of [
      {
        type: 'durable_object_namespace',
        name: 'X',
        class_name: 'ProjectBuilder',
        script_name: 'cloudchef-workspace-a1',
      },
      { type: 'durable_object_namespace', name: 'X', namespace_id: 'abc' },
      { type: 'service', name: 'X', service: 'cloudchef-workspace-a1', entrypoint: 'DeployApiProxy' },
      { type: 'r2_bucket', name: 'X', bucket_name: 'cloudchef-files' },
      { type: 'workflow', name: 'X', workflow_name: 'cloudchef-project-deletion' },
      { type: 'secrets_store_secret', name: 'X', store_id: 's', secret_name: 'k' },
      { type: 'dispatch_namespace', name: 'X', namespace: 'n' },
      { type: 'hyperdrive', name: 'X', id: 'h' },
    ]) {
      expect(check({ bindings: [binding] })).toHaveProperty('refusal');
    }
    expect(check({ tail_consumers: [{ service: 'cloudchef' }] })).toHaveProperty('refusal');
    expect(
      check({
        migrations: {
          steps: [{ transferred_classes: [{ from: 'A', from_script: 'cloudchef-workspace-a1', to: 'B' }] }],
        },
      }),
    ).toHaveProperty('refusal');
  });
});

describe('what a collaborator’s publish would add to a project', () => {
  const live = {
    bindings: [
      { type: 'd1', name: 'DB', id: 'db-1' },
      { type: 'kv_namespace', name: 'CACHE', namespace_id: 'kv-1' },
      { type: 'r2_bucket', name: 'FILES', bucket_name: 'glossary-files' },
      { type: 'ai', name: 'AI' },
      { type: 'plain_text', name: 'GREETING', text: 'hello' },
    ],
  };
  const added = (bindings: { type: string; [field: string]: string }[], current: typeof live | null = live) =>
    addedResources({ bindings }, current, 'glossary');

  it('is nothing for what the live Worker already uses, however a binding is called', () => {
    expect(
      added([
        { type: 'd1', name: 'DATABASE', id: 'db-1' },
        { type: 'kv_namespace', name: 'CACHE', namespace_id: 'kv-1' },
        { type: 'r2_bucket', name: 'UPLOADS', bucket_name: 'glossary-files' },
        { type: 'ai', name: 'MODELS' },
      ]),
    ).toEqual([]);
  });

  it('is nothing for the Worker’s own settings, Durable Objects and Workflows', () => {
    expect(
      added([
        { type: 'plain_text', name: 'NEW_FLAG', text: 'on' },
        { type: 'secret_text', name: 'KEY', text: 's' },
        { type: 'inherit', name: 'OLD' },
        { type: 'assets', name: 'ASSETS' },
        { type: 'durable_object_namespace', name: 'ROOM', class_name: 'Room' },
        { type: 'durable_object_namespace', name: 'ROOM2', class_name: 'Room', script_name: 'glossary' },
        { type: 'workflow', name: 'FLOW', workflow_name: 'flow', class_name: 'Flow' },
        { type: 'service', name: 'SELF', service: 'glossary' },
      ]),
    ).toEqual([]);
  });

  it('names every other database, bucket, Worker, queue and product the upload reaches', () => {
    expect(
      added([
        { type: 'd1', name: 'DB', id: 'db-2' },
        { type: 'kv_namespace', name: 'CACHE', namespace_id: 'kv-2' },
        { type: 'r2_bucket', name: 'FILES', bucket_name: 'payroll' },
        { type: 'service', name: 'API', service: 'billing' },
        { type: 'queue', name: 'JOBS', queue_name: 'jobs' },
        { type: 'durable_object_namespace', name: 'ROOM', class_name: 'Room', script_name: 'chat' },
        { type: 'browser', name: 'BROWSER' },
        { type: 'send_email', name: 'MAIL' },
      ]),
    ).toEqual([
      'the D1 database db-2',
      'the KV namespace kv-2',
      'the R2 bucket payroll',
      'the Worker billing',
      'the queue jobs',
      'the Durable Object Room of the Worker chat',
      'Browser Rendering',
      'sending email',
    ]);
  });

  it('counts everything as new for a project never published, and a tail Worker as a resource', () => {
    expect(added([{ type: 'd1', name: 'DB', id: 'db-1' }], null)).toEqual(['the D1 database db-1']);
    expect(addedResources({ tail_consumers: [{ service: 'logs' }] }, live, 'glossary')).toEqual([
      'the tail Worker logs',
    ]);
  });

  it('lets SQL run only on the databases the live Worker binds', () => {
    expect([...boundDatabases(live)]).toEqual(['db-1']);
    expect([...boundDatabases(null)]).toEqual([]);
  });

  it('says who can publish a version that adds something', () => {
    expect(collaboratorRefusal(['the R2 bucket payroll', 'Workers AI'])).toBe(
      'This version adds the R2 bucket payroll, Workers AI to the project. Someone added to a project works with what it already has: its creator, or an admin of its space, publishes a version that adds something.',
    );
  });
});

describe('which builds a browser tab can do', () => {
  const VITE_APP = {
    scripts: { build: 'tsc -b && vite build' },
    dependencies: { react: '^19.0.0' },
    devDependencies: { vite: '^8.4.0' },
  };

  type Manifest = Partial<Record<'scripts' | 'dependencies' | 'devDependencies', Record<string, string>>> & {
    workspaces?: string[];
  };

  async function inTab(manifest: Manifest, others: string[] = ['index.html', 'pnpm-lock.yaml']): Promise<boolean> {
    const files = ['package.json', ...others].map((path) => ({ path, oid: path }));
    const plan = await readBuildPlan(files, async (oid) =>
      new TextEncoder().encode(oid === 'package.json' ? JSON.stringify(manifest) : '{}'),
    );
    return plan.deployable && plan.inTab === true;
  }

  it('takes a site that Vite alone builds, with any lockfile the tab reads or none', async () => {
    expect(await inTab(VITE_APP)).toBe(true);
    expect(await inTab(VITE_APP, ['index.html', 'package-lock.json'])).toBe(true);
    expect(await inTab(VITE_APP, ['index.html'])).toBe(true);
    expect(await inTab(VITE_APP, ['index.html', 'ghostbuild.json'])).toBe(true);
  });

  it('leaves everything else to a build machine', async () => {
    const withVite = (version: string) => ({ ...VITE_APP, devDependencies: { vite: version } });
    const building = (build: string) => ({ ...VITE_APP, scripts: { build } });
    const depending = (name: string, version: string) => ({ ...VITE_APP, dependencies: { [name]: version } });
    for (const manifest of [
      withVite('^7.0.0'),
      building('vite build && node scripts/pages.js'),
      building('astro build'),
      { ...VITE_APP, scripts: { ...VITE_APP.scripts, postinstall: 'node setup.js' } },
      depending('ui', 'github:someone/ui'),
      depending('ui', 'workspace:*'),
      depending('@cloudflare/vite-plugin', '^2.0.0'),
      depending('@tanstack/react-start', '^2.0.0'),
      { ...VITE_APP, workspaces: ['packages/*'] },
    ]) {
      expect(await inTab(manifest), JSON.stringify(manifest)).toBe(false);
    }
    expect(await inTab(VITE_APP, ['index.html', 'yarn.lock'])).toBe(false);
    expect(await inTab(VITE_APP, ['index.html', 'pnpm-lock.yaml', '.npmrc'])).toBe(false);
    expect(await inTab(VITE_APP, ['index.html', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])).toBe(true);
    expect(await inTab(VITE_APP, ['index.html', 'pnpm-workspace.yaml'])).toBe(false);
    expect(await inTab(VITE_APP, ['index.html', 'cloudflare.config.ts'])).toBe(false);
  });

  it('takes a server app that Cloudflare’s own Vite plugin builds', async () => {
    const serverApp = (build: string, plugin = '2.0.1') => ({
      scripts: { build },
      dependencies: { '@tanstack/react-start': '^1.170.1' },
      devDependencies: { vite: '^8.4.2', '@cloudflare/vite-plugin': plugin },
    });
    const files = ['cloudflare.config.ts', 'pnpm-lock.yaml', 'migrations/0001_first.sql'];
    expect(await inTab(serverApp('cf build'), files)).toBe(true);
    expect(await inTab(serverApp('tsc --noEmit && vite build'), files)).toBe(true);
    // Checks of the project's own are the build machine's to run.
    expect(await inTab(serverApp('pnpm run test && cf build'), files)).toBe(false);
    expect(await inTab(serverApp('cf build', '^1.20.0'), files)).toBe(false);
    expect(await inTab(serverApp('cf build'), ['cloudflare.config.mjs', 'pnpm-lock.yaml'])).toBe(false);
    expect(await inTab({ ...serverApp('cf build'), devDependencies: { vite: '^8.4.2' } }, files)).toBe(false);
  });
});

describe('hasCloudflareConfig & hasDeployableProjectFiles', () => {
  it('returns true only when a root cloudflare.config.{ts,mts,js,mjs} file is present', () => {
    expect(hasCloudflareConfig([{ path: 'cloudflare.config.ts' }])).toBe(true);
    expect(hasCloudflareConfig([{ path: 'README.md' }, { path: 'cloudflare.config.mts' }])).toBe(true);
    expect(hasCloudflareConfig([{ path: 'cloudflare.config.js' }])).toBe(true);
    expect(hasCloudflareConfig([{ path: 'cloudflare.config.mjs' }])).toBe(true);
    // Code-only projects or nested configs do not trigger shipping.
    expect(hasCloudflareConfig([{ path: 'README.md' }, { path: 'main.py' }])).toBe(false);
    expect(hasCloudflareConfig([{ path: 'packages/web/cloudflare.config.ts' }])).toBe(false);
    expect(hasCloudflareConfig([])).toBe(false);
  });

  it('detects zero-config static sites, ghostbuild.json, package.json, and cloudflare.config.*', () => {
    expect(hasDeployableProjectFiles([{ path: 'index.html' }])).toBe(true);
    expect(hasDeployableProjectFiles([{ path: 'ghostbuild.json' }])).toBe(true);
    expect(hasDeployableProjectFiles([{ path: 'cloudchef.json' }])).toBe(false);
    expect(hasDeployableProjectFiles([{ path: 'package.json' }])).toBe(true);
    expect(hasDeployableProjectFiles([{ path: 'cloudflare.config.ts' }])).toBe(true);
    expect(hasDeployableProjectFiles([{ path: 'README.md' }, { path: 'main.py' }])).toBe(false);
  });
});

describe('managed multi-tenant hosting isolation', () => {
  const projectId = 'eb652428-92ce-498e-8457-37e871c36aea';
  const prefix = projectResourcePrefix(projectId);

  it('computes deterministic unique managed worker names and per-project resource prefixes', () => {
    expect(prefix).toBe('p-eb65242892ce-');
    expect(isProjectScopedResourceName(`${prefix}db`, projectId)).toBe(true);
    expect(isProjectScopedResourceName('p-000000000000-db', projectId)).toBe(false);
    expect(isProjectScopedResourceName('other-db', projectId)).toBe(false);

    expect(managedWorkerName('My Cool App!', projectId)).toBe('cc-my-cool-app-eb652428');
    expect(managedWorkerName('cloudchef-admin', projectId)).toBe('cc-app-eb652428');
  });

  it('refuses cross-project D1/KV/R2/Queue/Workflow/Worker/DO and account-wide bindings on managed hosting', () => {
    const workerName = 'cc-app-eb652428';
    const check = (
      settings: Parameters<typeof deployTenantIsolationCheck>[0]['settings'],
      resolvedNames?: { databases?: Record<string, string>; namespaces?: Record<string, string> },
      live?: Parameters<typeof deployTenantIsolationCheck>[0]['liveSettings'],
    ) =>
      deployTenantIsolationCheck({
        settings,
        projectId,
        workerName,
        liveSettings: live ?? null,
        databaseNames: new Map(Object.entries(resolvedNames?.databases ?? {})),
        namespaceTitles: new Map(Object.entries(resolvedNames?.namespaces ?? {})),
      });

    // Allowed: project-scoped D1, KV, R2, Queue, self DO, self Workflow, plain/secret/assets.
    expect(
      check(
        {
          bindings: [
            { type: 'd1', name: 'DB', id: 'db-own' },
            { type: 'kv_namespace', name: 'KV', namespace_id: 'kv-own' },
            { type: 'r2_bucket', name: 'FILES', bucket_name: `${prefix}files` },
            { type: 'queue', name: 'Q', queue_name: `${prefix}jobs` },
            { type: 'durable_object_namespace', name: 'ROOM', class_name: 'Room' },
            { type: 'workflow', name: 'WF', workflow_name: `${prefix}flow`, class_name: 'Flow' },
            { type: 'assets', name: 'ASSETS' },
            { type: 'plain_text', name: 'MODE', text: 'prod' },
          ],
        },
        { databases: { 'db-own': `${prefix}db` }, namespaces: { 'kv-own': `${prefix}kv` } },
      ),
    ).toBeNull();

    // Refused: another tenant's D1, KV, R2, Queue, Service, DO, Workflow, tail consumer, or account-wide AI/email.
    expect(
      check({ bindings: [{ type: 'd1', name: 'DB', id: 'db-victim' }] }, { databases: { 'db-victim': 'victim-db' } }),
    ).toEqual({ refusal: expect.stringContaining('databases must be owned by this project') });
    expect(
      check(
        { bindings: [{ type: 'kv_namespace', name: 'KV', namespace_id: 'kv-victim' }] },
        { namespaces: { 'kv-victim': 'victim-kv' } },
      ),
    ).toEqual({ refusal: expect.stringContaining('KV namespaces must be owned by this project') });
    expect(check({ bindings: [{ type: 'r2_bucket', name: 'F', bucket_name: 'victim-bucket' }] })).toEqual({
      refusal: expect.stringContaining('storage buckets must be owned by this project'),
    });
    expect(check({ bindings: [{ type: 'queue', name: 'Q', queue_name: 'victim-queue' }] })).toEqual({
      refusal: expect.stringContaining('queues must be owned by this project'),
    });
    expect(check({ bindings: [{ type: 'service', name: 'SVC', service: 'other-worker' }] })).toEqual({
      refusal: expect.stringContaining('binding another service is not allowed'),
    });
    expect(
      check({
        bindings: [{ type: 'durable_object_namespace', name: 'DO', class_name: 'X', script_name: 'other-worker' }],
      }),
    ).toEqual({ refusal: expect.stringContaining('Durable Object') });
    expect(check({ bindings: [{ type: 'workflow', name: 'WF', workflow_name: 'other-wf', class_name: 'X' }] })).toEqual(
      { refusal: expect.stringContaining('workflows must be owned by this project') },
    );
    expect(check({ bindings: [{ type: 'ai', name: 'AI' }] })).toEqual({
      refusal: expect.stringContaining('not enabled on managed hosting'),
    });
    expect(check({ bindings: [{ type: 'send_email', name: 'MAIL' }] })).toEqual({
      refusal: expect.stringContaining('not enabled on managed hosting'),
    });
    expect(check({ tail_consumers: [{ service: 'other-tail' }] })).toEqual({
      refusal: expect.stringContaining('tailing to another service'),
    });

    // Grandfathered: an already-bound live Worker resource remains allowed exclusively for that project.
    const live = { bindings: [{ type: 'd1', name: 'DB', id: 'legacy-db-id' }] };
    expect(
      check(
        { bindings: [{ type: 'd1', name: 'DB', id: 'legacy-db-id' }] },
        { databases: { 'legacy-db-id': 'legacy-db' } },
        live,
      ),
    ).toBeNull();
  });

  it('restricts D1 SQL migrations/queries to project-scoped or grandfathered databases', () => {
    const live = { bindings: [{ type: 'd1', name: 'DB', id: 'legacy-db' }] };
    expect(
      isDatabaseAllowedForProject({
        databaseId: 'legacy-db',
        databaseName: 'old-name',
        projectId,
        liveSettings: live,
      }),
    ).toBe(true);
    expect(
      isDatabaseAllowedForProject({
        databaseId: 'new-own-db',
        databaseName: `${prefix}db`,
        projectId,
        liveSettings: null,
      }),
    ).toBe(true);
    expect(
      isDatabaseAllowedForProject({
        databaseId: 'victim-db',
        databaseName: 'p-ffffffffffff-db',
        projectId,
        liveSettings: live,
      }),
    ).toBe(false);
  });
});
