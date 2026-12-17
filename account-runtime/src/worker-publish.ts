import * as z from 'zod/mini';
import type { BlobReader } from '../../app/lib/.server/cloudflare/project-repository';
import { cfBuiltWorker, type SealedWorkerConfig } from './cf-deploy';
import { cfBuildOutput } from './cf-project-build';
import { parseJson } from './parse-json';

/**
 * A server app that a member's open tab built (`tab-build/`), published with no container: its Build Output is read
 * here into the upload that `cf deploy --prebuilt` would send for it. This knows the settings a Worker that answers
 * requests has. One with anything else (its own Durable Objects, Workflows, queues, schedules) is for the build
 * machine, whose `cf` knows them all.
 */

const BUILT = cfBuildOutput('v1');

const dev = z.optional(z.unknown());
const bindingSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), value: z.string() }),
  z.strictObject({ type: z.literal('json'), value: z.unknown() }),
  z.strictObject({ type: z.literal('secret'), dev }),
  z.strictObject({ type: z.literal('assets') }),
  z.strictObject({ type: z.literal('version-metadata') }),
  z.strictObject({ type: z.literal('d1'), id: z.optional(z.string()), name: z.optional(z.string()), dev }),
  z.strictObject({ type: z.literal('kv'), id: z.optional(z.string()), dev }),
  z.strictObject({ type: z.literal('r2'), name: z.optional(z.string()), dev }),
  z.strictObject({
    type: z.literal('rate-limit'),
    namespace: z.string(),
    simple: z.strictObject({ limit: z.number(), period: z.number() }),
  }),
  z.strictObject({
    type: z.literal('send-email'),
    allowedSenderAddresses: z.optional(z.array(z.string())),
    allowedDestinationAddresses: z.optional(z.array(z.string())),
    destinationAddress: z.optional(z.string()),
    dev,
  }),
]);

const sampledSchema = {
  enabled: z.optional(z.boolean()),
  headSamplingRate: z.optional(z.number()),
  persist: z.optional(z.boolean()),
  destinations: z.optional(z.array(z.string())),
};

const configSchema = z.strictObject({
  name: z.string(),
  compatibilityDate: z.string(),
  compatibilityFlags: z.optional(z.array(z.string())),
  workersDev: z.optional(z.boolean()),
  previewUrls: z.optional(z.boolean()),
  placement: z.optional(z.strictObject({ mode: z.literal('smart') })),
  limits: z.optional(z.strictObject({ cpuMs: z.optional(z.number()), subrequests: z.optional(z.number()) })),
  observability: z.optional(
    z.strictObject({
      enabled: z.optional(z.boolean()),
      headSamplingRate: z.optional(z.number()),
      redactQueryString: z.optional(z.boolean()),
      logs: z.optional(z.strictObject({ ...sampledSchema, invocationLogs: z.optional(z.boolean()) })),
      traces: z.optional(z.strictObject(sampledSchema)),
    }),
  ),
  assets: z.optional(
    z.strictObject({
      htmlHandling: z.optional(z.string()),
      notFoundHandling: z.optional(z.string()),
      runWorkerFirst: z.optional(z.union([z.boolean(), z.array(z.string())])),
    }),
  ),
  env: z.optional(z.record(z.string(), bindingSchema)),
  manifest: z.strictObject({
    type: z.enum(['partial', 'complete']),
    mainModule: z.string(),
    modules: z.record(z.string(), z.strictObject({ type: z.string() })),
  }),
});

/** What each type of module is uploaded as. */
const MODULE_TYPES = new Map([
  ['esm', 'application/javascript+module'],
  ['wasm', 'application/wasm'],
  ['text', 'text/plain'],
  ['data', 'application/octet-stream'],
  ['sourcemap', 'application/source-map'],
]);

export const tabWorkerSchema = z.object({
  config: configSchema,
  /** Its modules, by the path its bundle has them under, and where the builder holds each. */
  modules: z.array(z.object({ path: z.string(), oid: z.string(), type: z.string() })),
});

/** The Worker in front of a site's files, as the deploy step uploads it. */
export type TabWorker = z.infer<typeof tabWorkerSchema>;

/** What a tab's Build Output comes to: the Worker, the plan's part that came from it, and what the log is told. */
type BuiltInTab = { worker: TabWorker; assetsDir: string | null } & Pick<
  Extract<ReturnType<typeof cfBuiltWorker>, { config: unknown }>,
  'workerName' | 'migrations' | 'notes'
>;

/**
 * Reads the Worker from the Build Output a tab sent, whose `files` are under `folder`. Null for one the build machine
 * has to publish, or to say what is wrong with.
 */
export async function readTabWorker(args: {
  files: readonly string[];
  folder: string;
  hasMigrations: boolean;
  read: BlobReader;
}): Promise<BuiltInTab | null> {
  const within = (path: string) => `${args.folder}${path.slice(BUILT.root.length)}`;
  const configFile = within(BUILT.workerConfig);
  const bundle = `${within(BUILT.bundleDir)}/`;
  const assetsDir = within(BUILT.assetsDir);
  const isAsset = (path: string) => path.startsWith(`${assetsDir}/`);
  // Another Worker, or a container, beside the one a project publishes.
  const known = (path: string) =>
    path === configFile || path === within(BUILT.marker) || path.startsWith(bundle) || isAsset(path);
  if (!args.files.includes(configFile) || !args.files.every(known)) {
    return null;
  }
  const text = new TextDecoder().decode(await args.read(configFile));
  const built = cfBuiltWorker(`${text}\nmigrations=${args.hasMigrations ? 'yes' : 'no'} version=v1`);
  const config = 'reason' in built ? null : configSchema.safeParse(built.config);
  if ('reason' in built || !config?.success) {
    return null;
  }
  const { mainModule, modules: declared } = config.data.manifest;
  const modules = args.files
    .filter((path) => path.startsWith(bundle))
    .flatMap((oid) => {
      const path = oid.slice(bundle.length);
      const inferred = /\.m?js$/.test(path) ? 'esm' : path.endsWith('.map') ? 'sourcemap' : null;
      const kind = declared[path]?.type ?? inferred;
      // A file of no type known is left out, as `cf` leaves it.
      return kind === null ? [] : [{ path, oid, type: MODULE_TYPES.get(kind) ?? '' }];
    });
  if (!modules.some(({ path }) => path === mainModule) || modules.some(({ type }) => type === '')) {
    return null;
  }
  const { workerName, migrations, notes } = built;
  return {
    worker: { config: config.data, modules },
    assetsDir: args.files.some(isAsset) ? assetsDir : null,
    workerName,
    migrations,
    notes,
  };
}

type Binding = z.infer<typeof bindingSchema>;

function uploadedBinding(name: string, binding: Binding) {
  switch (binding.type) {
    case 'text':
      return { name, type: 'plain_text', text: binding.value };
    case 'json':
      return { name, type: 'json', json: binding.value };
    case 'secret':
      // Its value is the one the live Worker has: secrets are set apart from publishing.
      return { name, type: 'inherit' };
    case 'assets':
      return { name, type: 'assets' };
    case 'version-metadata':
      return { name, type: 'version_metadata' };
    case 'd1':
      return { name, type: 'd1', database_id: binding.id };
    case 'kv':
      return { name, type: 'kv_namespace', namespace_id: binding.id };
    case 'r2':
      return { name, type: 'r2_bucket', bucket_name: binding.name };
    case 'rate-limit':
      return { name, type: 'ratelimit', namespace_id: binding.namespace, simple: binding.simple };
    case 'send-email':
      return {
        name,
        type: 'send_email',
        allowed_sender_addresses: binding.allowedSenderAddresses,
        allowed_destination_addresses: binding.allowedDestinationAddresses,
        destination_address: binding.destinationAddress,
      };
  }
}

type Observability = NonNullable<TabWorker['config']['observability']>;

const sampled = (settings: NonNullable<Observability['traces']>) => ({
  enabled: settings.enabled,
  head_sampling_rate: settings.headSamplingRate,
  persist: settings.persist,
  destinations: settings.destinations,
});

function uploadedObservability({ logs, traces, ...settings }: Observability) {
  return {
    enabled: settings.enabled,
    head_sampling_rate: settings.headSamplingRate,
    redact_query_string: settings.redactQueryString,
    logs: logs && { ...sampled(logs), invocation_logs: logs.invocationLogs },
    traces: traces && sampled(traces),
  };
}

/** The upload's settings; `assets` is what the files' own upload ended with, for a Worker that has any. */
export function workerMetadata({ config }: TabWorker, assets: { jwt: string; config: object } | null) {
  return {
    main_module: config.manifest.mainModule,
    bindings: Object.entries(config.env ?? {}).map(([name, binding]) => uploadedBinding(name, binding)),
    compatibility_date: config.compatibilityDate,
    compatibility_flags: config.compatibilityFlags,
    // Secrets that are set on the Worker and not named in its settings stay.
    keep_bindings: ['secret_text', 'secret_key'],
    placement: config.placement,
    limits: config.limits && { cpu_ms: config.limits.cpuMs, subrequests: config.limits.subrequests },
    observability: config.observability && uploadedObservability(config.observability),
    ...(assets && {
      assets: {
        jwt: assets.jwt,
        config: {
          html_handling: config.assets?.htmlHandling,
          not_found_handling: config.assets?.notFoundHandling,
          run_worker_first: config.assets?.runWorkerFirst,
          ...assets.config,
        },
      },
    }),
  };
}

/** The Worker with its settings as `changed`. */
export function withWorkerConfig(worker: TabWorker, changed: SealedWorkerConfig): TabWorker {
  return { ...worker, config: configSchema.parse(changed) };
}

const appliedSchema = z.object({
  result: z.array(z.object({ results: z.optional(z.array(z.looseObject({ name: z.optional(z.string()) }))) })),
});

/** Quoted text, names and comments, which stay as they are, and the line ends outside them. */
const SQL_LINE_ENDS = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\r\n]*|\/\*[^]*?\*\/|\r\n/g;

/** Migrations go by the number their name starts with. */
function byNumber(left: string, right: string): number {
  const [first, second] = [left, right].map((name) => Number.parseInt(name, 10));
  return (first ?? 0) - (second ?? 0) || (left < right ? -1 : 1);
}

/**
 * Applies the migrations a D1 database hasn't had yet, recorded in its `d1_migrations` table as `cf d1 migrations
 * apply` records them, so either can carry on from the other. Answers the ones it applied.
 */
export async function applyMigrations(args: {
  /** The SQL files in the project's `migrations` folder, by name. */
  files: ReadonlyMap<string, string>;
  query: (sql: string) => Promise<Response>;
}): Promise<string[]> {
  const run = async (what: string, sql: string) => {
    const response = await args.query(sql);
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${what} failed (${response.status}): ${text.slice(0, 1_000)}`);
    }
    return parseJson(text, appliedSchema)?.result ?? [];
  };
  await run(
    'Preparing the database',
    'CREATE TABLE IF NOT EXISTS "d1_migrations"(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, ' +
      'applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);',
  );
  const recorded = await run('Reading the database’s migrations', 'SELECT name FROM "d1_migrations" ORDER BY id');
  const had = new Set(recorded.flatMap(({ results }) => results ?? []).map(({ name }) => name));
  const pending = [...args.files.keys()].filter((name) => !had.has(name)).toSorted(byNumber);
  for (const name of pending) {
    const sql = (args.files.get(name) ?? '').replace(SQL_LINE_ENDS, (part) => (part === '\r\n' ? '\n' : part));
    await run(name, `${sql}\nINSERT INTO "d1_migrations" (name) VALUES ('${name.replaceAll("'", "''")}');`);
  }
  return pending;
}
