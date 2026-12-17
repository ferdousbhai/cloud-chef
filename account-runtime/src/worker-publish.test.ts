import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { publishSite } from './site-publish';
import { applyMigrations, readTabWorker } from './worker-publish';

const encoder = new TextEncoder();

/** The settings the recorded upload below was made from. */
const CONFIG = {
  name: 'site',
  compatibilityDate: '2026-10-01',
  compatibilityFlags: ['nodejs_compat'],
  placement: { mode: 'smart' },
  limits: { cpuMs: 50, subrequests: 100 },
  observability: {
    enabled: true,
    headSamplingRate: 0.5,
    redactQueryString: true,
    logs: { enabled: true, headSamplingRate: 1, invocationLogs: false },
  },
  workersDev: true,
  previewUrls: false,
  assets: { htmlHandling: 'none', notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
  env: {
    TOKEN: { type: 'secret' },
    NOTE: { type: 'text', value: 'hello' },
    OPTS: { type: 'json', value: { a: [1] } },
    KV: { type: 'kv', id: '99999999999999999999999999999999' },
    MAIL: { type: 'send-email', destinationAddress: 'a@b.c' },
    FILES: { type: 'r2', name: 'p-aaaaaaaaaaaa-files' },
    DB: { type: 'd1', name: 'p-aaaaaaaaaaaa-db', id: '99999999-9999-4999-8999-999999999999' },
    LIMIT: { type: 'rate-limit', namespace: '1001', simple: { limit: 3, period: 60 } },
    V: { type: 'version-metadata' },
    ASSETS: { type: 'assets' },
  },
  manifest: {
    type: 'partial',
    mainModule: 'index.js',
    modules: { 'assets/m.wasm': { type: 'wasm' }, 'assets/t.txt': { type: 'text' } },
  },
};

/** What `cf deploy --prebuilt` 1.0.0 sent for it. */
const RECORDED = {
  main_module: 'index.js',
  bindings: [
    { name: 'TOKEN', type: 'inherit' },
    { name: 'NOTE', type: 'plain_text', text: 'hello' },
    { name: 'OPTS', type: 'json', json: { a: [1] } },
    { name: 'KV', type: 'kv_namespace', namespace_id: '99999999999999999999999999999999' },
    { name: 'MAIL', type: 'send_email', destination_address: 'a@b.c' },
    { name: 'FILES', type: 'r2_bucket', bucket_name: 'p-aaaaaaaaaaaa-files' },
    { name: 'DB', type: 'd1', database_id: '99999999-9999-4999-8999-999999999999' },
    { name: 'LIMIT', type: 'ratelimit', namespace_id: '1001', simple: { limit: 3, period: 60 } },
    { name: 'V', type: 'version_metadata' },
    { name: 'ASSETS', type: 'assets' },
  ],
  compatibility_date: '2026-10-01',
  compatibility_flags: ['nodejs_compat'],
  keep_bindings: ['secret_text', 'secret_key'],
  placement: { mode: 'smart' },
  limits: { cpu_ms: 50, subrequests: 100 },
  assets: {
    jwt: 'donejwt',
    config: {
      html_handling: 'none',
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*'],
    },
  },
  observability: {
    enabled: true,
    head_sampling_rate: 0.5,
    redact_query_string: true,
    logs: { enabled: true, head_sampling_rate: 1, invocation_logs: false },
  },
};

const BUNDLE = {
  'bundle/index.js': 'export default {}',
  'bundle/assets/x.js': '1',
  'bundle/assets/x.js.map': '{}',
  'bundle/assets/m.wasm': 'wasm',
  'bundle/assets/t.txt': 'hi',
  'bundle/assets/unused.css': 'a{}',
};

/** What a tab sends, under the folder the builder keeps it in. */
function sent(config: string, others: readonly string[] = []) {
  const contents = new Map([
    ['site/config.json', '{}'],
    ['site/workers/default/worker.config.json', config],
    ...Object.entries(BUNDLE).map(([path, text]): [string, string] => [`site/workers/default/${path}`, text]),
    ...others.map((path): [string, string] => [path, '{}']),
  ]);
  const read = async (path: string) => encoder.encode(contents.get(path) ?? '');
  return { files: [...contents.keys()], folder: 'site', hasMigrations: false, read };
}

const uploadSchema = z.record(z.string(), z.unknown());

async function uploaded(config: string, kind: 'production' | 'preview') {
  const build = sent(config);
  const built = await readTabWorker(build);
  if (!built) {
    throw new Error('The tab’s Worker should be one the builder publishes itself.');
  }
  const requests: { request: string; body: unknown; modules: [string, string][] }[] = [];
  await publishSite({
    site: {
      files: [{ path: '/index.html', oid: 'index', hash: 'h', size: 1, type: 'text/html' }],
      spa: false,
      worker: built.worker,
    },
    workerName: 'site',
    kind,
    alias: 'feature',
    read: build.read,
    beforeLive: async () => undefined,
    send: async (path, init) => {
      const { body } = init;
      const form = body instanceof FormData ? body : null;
      requests.push({
        request: `${init.method} ${path}`,
        body: uploadSchema.parse(JSON.parse(String(form ? (form.get('metadata') ?? '{}') : body))),
        modules: [...(form ?? [])].flatMap(([name, value]) => (value instanceof File ? [[name, value.type]] : [])),
      });
      return Response.json({ result: path.includes('assets') ? { jwt: 'donejwt', buckets: [] } : {} });
    },
  });
  return requests;
}

describe('a server app a tab built', () => {
  it('goes up as cf would send it', async () => {
    const [, worker, address] = await uploaded(JSON.stringify(CONFIG), 'production');
    expect(worker).toEqual({
      request: 'PUT /workers/scripts/site?excludeScript=true&bindings_inherit=strict',
      body: RECORDED,
      modules: [
        ['index.js', 'application/javascript+module'],
        ['assets/x.js', 'application/javascript+module'],
        ['assets/x.js.map', 'application/source-map'],
        ['assets/m.wasm', 'application/wasm'],
        ['assets/t.txt', 'text/plain'],
      ],
    });
    expect(address).toMatchObject({
      request: 'POST /workers/scripts/site/subdomain',
      body: { enabled: true, previews_enabled: false },
    });
  });

  it('goes up as a version with an address of its own from another branch', async () => {
    const requests = await uploaded(JSON.stringify(CONFIG), 'preview');
    expect(requests.map(({ request }) => request)).toEqual([
      'POST /workers/scripts/site/assets-upload-session',
      'POST /workers/scripts/site/versions?bindings_inherit=strict',
    ]);
    expect(requests.at(-1)?.body).toEqual({ ...RECORDED, annotations: { 'workers/alias': 'feature' } });
  });

  it('keeps its address as it is when its settings don’t say', async () => {
    const { previewUrls: _previews, workersDev: _dev, ...config } = CONFIG;
    expect((await uploaded(JSON.stringify(config), 'production')).at(-1)?.body).toEqual({ enabled: true });
  });

  it('never takes a domain from its settings, and says so', async () => {
    const built = await readTabWorker(sent(JSON.stringify({ ...CONFIG, domains: ['example.com'] })));
    expect(built?.worker.config).not.toHaveProperty('domains');
    expect(built?.notes.join()).toContain('domains and routes');
  });

  it('is left to the build machine when it is more than the builder knows', async () => {
    const binding = (MORE: { type: string; [setting: string]: string }) => ({ env: { ...CONFIG.env, MORE } });
    const settings = [
      binding({ type: 'durable-object', exportName: 'Room' }),
      binding({ type: 'worker', worker: 'another' }),
      binding({ type: 'r2', name: 'files', jurisdiction: 'eu' }),
      { exports: { Room: { type: 'durable-object', storage: 'sqlite' } } },
      { triggers: [{ type: 'scheduled', schedule: '* * * * *' }] },
      { placement: { region: 'aws:us-east-1' } },
      { tailConsumers: [{ worker: 'another' }] },
      { manifest: { ...CONFIG.manifest, mainModule: 'missing.js' } },
      { manifest: { ...CONFIG.manifest, modules: { 'assets/t.txt': { type: 'python' } } } },
    ];
    const known = JSON.stringify(CONFIG);
    for (const build of [
      ...settings.map((changed) => sent(JSON.stringify({ ...CONFIG, ...changed }))),
      sent(known, ['site/workers/second/worker.config.json']),
      sent(known, ['site/containers/app/container.config.json']),
      { ...sent(known), files: ['site/index.html'] },
    ]) {
      expect(await readTabWorker(build)).toBeNull();
    }
  });
});

describe('applyMigrations', () => {
  const FILES = new Map([
    ['10_later.sql', 'CREATE TABLE c (id);'],
    ['0002_it.sql', "-- it's second\r\nINSERT INTO a VALUES ('x\r\ny');\r\n"],
    ['0001_first.sql', 'CREATE TABLE a (t);'],
  ]);

  function database(recorded: string[], failing?: string) {
    const ran: string[] = [];
    const query = async (sql: string) => {
      ran.push(sql);
      if (failing && sql.includes(failing)) {
        return Response.json({ errors: [{ message: 'near "broken": syntax error' }] }, { status: 400 });
      }
      const results = sql.startsWith('SELECT') ? recorded.map((name) => ({ name })) : [];
      return Response.json({ result: [{ results }] });
    };
    return { ran, query };
  }

  it('applies, in order, the ones the database hasn’t had, and records each with it', async () => {
    const { query, ran } = database(['0001_first.sql']);
    expect(await applyMigrations({ files: FILES, query })).toEqual(['0002_it.sql', '10_later.sql']);
    expect(ran[0]).toContain('CREATE TABLE IF NOT EXISTS "d1_migrations"');
    expect(ran.slice(2)).toEqual([
      "-- it's second\nINSERT INTO a VALUES ('x\r\ny');\n\nINSERT INTO \"d1_migrations\" (name) VALUES ('0002_it.sql');",
      'CREATE TABLE c (id);\nINSERT INTO "d1_migrations" (name) VALUES (\'10_later.sql\');',
    ]);
  });

  it('stops at one that fails, with what the database said', async () => {
    const { query, ran } = database([], '0002_it');
    await expect(applyMigrations({ files: FILES, query })).rejects.toThrow(/0002_it\.sql failed \(400\).*syntax error/);
    expect(ran.some((sql) => sql.includes('10_later'))).toBe(false);
  });
});
