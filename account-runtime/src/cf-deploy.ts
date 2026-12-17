import * as z from 'zod/mini';
import { isProjectScopedResourceName, projectResourcePrefix } from '../../app/lib/.server/cloudflare/deploy-api-policy';
import type { ManagedAddons } from '../../app/lib/.server/cloudflare/project-build-plan';
import {
  builtVersionLines,
  CF_BUILD_OUTPUT_VERSIONS,
  cfBuildOutput,
  SEVERAL_VERSIONS_REASON,
  type BuildOutputVersion,
} from './cf-project-build';
import { WORK_DIR } from './project-builder-scripts';
import { shellQuote } from './shell-quote';

/**
 * Publishing with the `cf` CLI: every project's build leaves Build Output in `.cloudflare/output/{v1,v0}`. Once the
 * build's processes are stopped, the built Worker is moved out of the project into a folder of its own as Build
 * Output `v1`, with settings CloudChef checked, and CloudChef's own `cf` publishes it from there:
 * `cf d1 migrations apply <database id>`, `cf deploy --prebuilt --provision=true` (or `--provision=false` for
 * collaborator publishes), and `cf workers versions create --prebuilt --preview-alias <alias>` for a branch.
 */

/** CloudChef's own `cf`, which publishes; the project's own copy only ever builds. */
const CF_VERSION = '1.0.0';
const ESBUILD_VERSION = '0.28.2';
const CF_ROOT = '/opt/cloudchef/cf';
const ESBUILD_ROOT = '/opt/cloudchef/esbuild';
export const CF = `${CF_ROOT}/node_modules/.bin/cf`;
const ESBUILD = `${ESBUILD_ROOT}/node_modules/.bin/esbuild`;
export const DEFAULT_COMPATIBILITY_DATE = '2026-07-21';
/** Where the built Worker is published from: nothing else of the project is here. */
export const PUBLISH_DIR = '/opt/cloudchef/publish';
const PUBLISHED = cfBuildOutput('v1');
/** The settings `cf` publishes the Worker with. */
export const PUBLISH_WORKER_CONFIG = `${PUBLISH_DIR}/${PUBLISHED.workerConfig}`;

/** Installs CloudChef's `cf` unless the container already has it. */
export function cfInstallLine(): string {
  return `[ -x ${CF} ] || npm install --prefix ${CF_ROOT} cf@${CF_VERSION} --ignore-scripts --no-audit --no-fund --loglevel=error`;
}

/** Installs CloudChef's esbuild in its own prefix so npm never prunes `/opt/cloudchef/cf`. */
function esbuildInstallLine(): string {
  return `[ -x ${ESBUILD} ] || (mkdir -p ${ESBUILD_ROOT} && npm install --prefix ${ESBUILD_ROOT} --no-save esbuild@${ESBUILD_VERSION} --no-audit --no-fund --loglevel=error)`;
}

/**
 * Checks a `cf` project's build left one Worker and nothing else to publish, and prints its settings as the build
 * wrote them and, on a last line, whether the project has a `migrations` folder and which Build Output version it is.
 * Run by bash as root, once the build's processes are stopped.
 */
export function cfBuiltCommand(): string {
  const built = cfBuildOutput('$version');
  const inWorkFolder = (path: string) => `"${WORK_DIR}/${path}"`;
  return [
    'set -eu',
    ...builtVersionLines('workerConfig'),
    `others="$(ls -A ${inWorkFolder(built.workersDir)} | grep -vx default || true)"`,
    `containers="$(ls -A ${inWorkFolder(built.containersDir)} 2>/dev/null || true)"`,
    '[ -z "$others$containers" ] || { echo several; exit 0; }',
    `cat ${inWorkFolder(built.workerConfig)}`,
    'echo',
    `migrations=no; [ -d ${shellQuote(`${WORK_DIR}/migrations`)} ] && migrations=yes`,
    'echo "migrations=$migrations version=$version"',
  ].join('\n');
}

/**
 * Moves the Build Output of `version` out of the project to the folder it is published from, as `v1` whichever
 * version the build wrote (a Worker's settings, bundle and assets are the same in both; `cf` reads only `v1`), under a
 * marker CloudChef writes, and writes `workerConfig` as the Worker's settings when given. Run by bash as root.
 */
export function publishFolderCommand(version: BuildOutputVersion, workerConfig?: SealedWorkerConfig): string {
  const marker = {
    producer: { name: 'cloudchef', version: '1' },
    buildContext: { isPreview: false, mode: 'production' },
  };
  return [
    'set -eu',
    `rm -rf ${PUBLISH_DIR} ${WORK_DIR}/.wrangler/deploy`,
    `mkdir -p ${shellQuote(`${PUBLISH_DIR}/${PUBLISHED.root.slice(0, PUBLISHED.root.lastIndexOf('/'))}`)}`,
    `mv ${shellQuote(`${WORK_DIR}/${cfBuildOutput(version).root}`)} ${shellQuote(`${PUBLISH_DIR}/${PUBLISHED.root}`)}`,
    `printf %s ${shellQuote(JSON.stringify(marker))} > ${shellQuote(`${PUBLISH_DIR}/${PUBLISHED.marker}`)}`,
    ...(workerConfig === undefined ? [] : [writeWorkerConfigCommand(workerConfig)]),
  ].join('\n');
}

/** Writes the settings `cf` publishes the Worker with, in place of whatever is there. */
export function writeWorkerConfigCommand(workerConfig: SealedWorkerConfig): string {
  const bytes = new TextEncoder().encode(JSON.stringify(workerConfig));
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  const encoded = btoa(binary);
  return `rm -rf ${shellQuote(PUBLISH_WORKER_CONFIG)} && printf %s ${shellQuote(encoded)} | base64 -d > ${shellQuote(PUBLISH_WORKER_CONFIG)}`;
}

const WORKER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const D1_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The parts of a built Worker's settings CloudChef reads; the rest goes to `cf` as the build wrote it. */
const builtWorkerSchema = z.looseObject({
  name: z.optional(z.string()),
  domains: z.optional(z.array(z.unknown())),
  triggers: z.optional(z.array(z.looseObject({ type: z.string() }))),
  env: z.optional(
    z.record(
      z.string(),
      z.looseObject({
        type: z.string(),
        id: z.optional(z.string()),
        name: z.optional(z.string()),
        worker: z.optional(z.string()),
      }),
    ),
  ),
});
type BuiltWorkerConfig = z.infer<typeof builtWorkerSchema>;
/** A Worker's settings as `cf` reads them from Build Output: the build's own, or the ones CloudChef writes an app. */
export type SealedWorkerConfig = BuiltWorkerConfig;

/** A D1 database whose migrations apply on a deploy of main; databaseId may be omitted for auto-provisioned D1. */
type CfMigration = { binding: string; databaseName: string; databaseId?: string };

/** What a `cf` project's build comes to: the settings `cf` publishes it with, or why it can't be published. */
type CfBuiltWorker =
  | { reason: string; stage: 'build' | 'config' }
  | {
      /** The Worker's settings, without the addresses a publish never changes. */
      config: BuiltWorkerConfig;
      workerName: string;
      version: BuildOutputVersion;
      migrations: CfMigration[];
      /** What the project's log is told of the settings a publish leaves alone. */
      notes: string[];
    };

/**
 * The settings a `cf` project is published with, from `cfBuiltCommand`'s output: the build's own, without its
 * domains and routes (publishing never changes which addresses reach a Worker, so the ones attached to it stay: `cf`
 * neither reads nor writes a Worker's domains when its settings name none). The `migrations` folder applies to the
 * project's database when it has just one, by its id, which is how `cf d1 migrations apply` names a database.
 */
export function cfBuiltWorker(output: string): CfBuiltWorker {
  const unreadable = 'CloudChef couldn’t read the settings the build left for its Worker.';
  const lines = output.trim().split('\n');
  if (lines[0] === 'no-worker') {
    const looked = cfBuildOutput(`{${CF_BUILD_OUTPUT_VERSIONS.join(',')}}`).workerConfig;
    return {
      stage: 'build',
      reason: `The build didn’t leave a Worker (${looked}). Its build script must run cf build.`,
    };
  }
  if (lines[0] === 'several-versions') {
    return { stage: 'config', reason: SEVERAL_VERSIONS_REASON };
  }
  if (lines[0] === 'several') {
    return {
      stage: 'config',
      reason: 'The build left more than one Worker, or a container, and CloudChef publishes one Worker per project.',
    };
  }
  const facts = lines.at(-1) ?? '';
  const version = CF_BUILD_OUTPUT_VERSIONS.find((candidate) => facts.endsWith(` version=${candidate}`));
  let built: BuiltWorkerConfig | undefined;
  try {
    const parsed = builtWorkerSchema.safeParse(JSON.parse(lines.slice(0, -1).join('\n')));
    built = parsed.success ? parsed.data : undefined;
  } catch {
    built = undefined;
  }
  if (!version || !built) {
    return { stage: 'config', reason: unreadable };
  }
  const { domains, triggers, ...settings } = built;
  const workerName = settings.name;
  if (!workerName || !WORKER_NAME.test(workerName)) {
    return {
      stage: 'config',
      reason: 'cloudflare.config.ts needs a name for the Worker: lowercase letters, digits and dashes.',
    };
  }
  const config: BuiltWorkerConfig = { ...settings, name: workerName };
  // A fetch trigger is a route: an address, like a domain.
  const kept = (triggers ?? []).filter((trigger) => trigger.type !== 'fetch');
  if (kept.length > 0) {
    config.triggers = kept;
  }
  const notes: string[] = [];
  if ((domains ?? []).length > 0 || kept.length !== (triggers ?? []).length) {
    notes.push(
      'The domains and routes in cloudflare.config.ts are not changed by publishing: the ones attached to the ' +
        'Worker stay as they are. Manage custom domains in Settings or with the cloudchef CLI.',
    );
  }
  const databases = Object.entries(settings.env ?? {}).filter(([, binding]) => binding.type === 'd1');
  let migrations: CfMigration[] = [];
  if (facts.includes('migrations=yes')) {
    const [only] = databases;
    if (databases.length === 1 && only) {
      if (only[1].id !== undefined && D1_ID.test(only[1].id)) {
        migrations = [{ binding: only[0], databaseName: only[1].name ?? only[1].id, databaseId: only[1].id }];
      } else if (only[1].id === undefined) {
        // Auto-provisioned D1: the builder resolves the database id from the Worker's live settings
        // (before deploy if already provisioned, or right after `cf deploy --provision=true` creates it).
        migrations = [{ binding: only[0], databaseName: only[1].name ?? '' }];
      } else {
        notes.push(
          'The migrations folder was not applied: the D1 binding’s id in cloudflare.config.ts is not a valid UUID.',
        );
      }
    } else {
      notes.push(
        'The migrations folder was not applied: publishing applies it only when the project has exactly one D1 database.',
      );
    }
  }
  return { config, workerName, version, migrations, notes };
}

/**
 * A built Worker's settings under the name CloudChef publishes it as, which is the project's Worker whatever its
 * config calls it (`cf` has no flag for the name). A binding to the Worker's own Durable Objects, Workflows or
 * entrypoints names it too, and follows it; one to another Worker is left as it is. Undefined when the settings
 * can't be read.
 */
export function namedWorkerConfig(text: string, workerName: string): BuiltWorkerConfig | undefined {
  let built: BuiltWorkerConfig;
  try {
    const parsed = builtWorkerSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      return undefined;
    }
    built = parsed.data;
  } catch {
    return undefined;
  }
  const { domains: _domains, ...settings } = built;
  const before = settings.name;
  const config: BuiltWorkerConfig = { ...settings, name: workerName };
  if (settings.env && before !== undefined && before !== workerName) {
    config.env = Object.fromEntries(
      Object.entries(settings.env).map(([name, binding]) => [
        name,
        binding.worker === before ? { ...binding, worker: workerName } : binding,
      ]),
    );
  }
  return config;
}

/** Never published, wherever they are in a site: history and local secrets. `.*` stands for any ending. */
const NEVER_PUBLISHED = ['.git', '.env', '.env.*', '.dev.vars', '.dev.vars.*'] as const;
/** Not part of a site served from the project's own root, beside `NEVER_PUBLISHED`. */
const NOT_SITE_FILES = [
  'node_modules',
  '.cloudflare',
  'ghostbuild.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
] as const;

function tarExcludes(patterns: readonly string[]): string {
  return patterns.map((pattern) => `--exclude=${shellQuote(pattern)}`).join(' ');
}

/** Whether a site's file is published, by its path in the site: the same rule `tarExcludes` gives the container. */
export function isPublishedPath(path: string, fromProjectRoot: boolean): boolean {
  const excluded: readonly string[] = fromProjectRoot ? [...NEVER_PUBLISHED, ...NOT_SITE_FILES] : NEVER_PUBLISHED;
  return !path
    .split('/')
    .some((part) =>
      excluded.some((pattern) => (pattern.endsWith('.*') ? part.startsWith(pattern.slice(0, -1)) : part === pattern)),
    );
}

/** Why a site can't be published: the folder it is served from isn't there. */
export function missingOutputReason(outputDir: string | null | undefined): string {
  return outputDir
    ? `Build output folder "${outputDir}" was not found. Check "output" in ghostbuild.json.`
    : 'No built web output folder (dist, build, out, public, or _site) was found. Add ghostbuild.json with "output" set to your build folder.';
}

const AUTO_STATIC_DIRS = ['dist', 'build', 'out', 'public', '.output/public', '_site'] as const;

type BuildOutputMarker = {
  producer: { name: string; version: string };
  buildContext: { isPreview: boolean; mode: string };
};

type SealedServerApp = {
  command: string;
  migrations: CfMigration[];
};

function base64Json(value: SealedWorkerConfig | BuildOutputMarker): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Copies static site output (explicit `outputDir` or auto-detected web build directory) into Build Output `v1`
 * as an isolated assets-only Worker. Prints `output=<dir>` on success or `no-output` if no publishable static
 * directory exists.
 */
export function sealStaticAssetsCommand(args: {
  outputDir: string | null;
  workerName: string;
  spa: boolean;
  allowRootFallback: boolean;
}): string {
  const marker = {
    producer: { name: 'cloudchef', version: '1' },
    buildContext: { isPreview: false, mode: 'production' },
  };
  const config: SealedWorkerConfig = {
    name: args.workerName,
    compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
    workersDev: true,
    previewUrls: true,
    assets: {
      htmlHandling: 'auto-trailing-slash',
      notFoundHandling: args.spa ? 'single-page-application' : '404-page',
    },
  };
  const assetsTarget = `${PUBLISH_DIR}/${PUBLISHED.assetsDir}`;
  const findDirLines = args.outputDir
    ? [
        `candidate=${shellQuote(args.outputDir)}`,
        `src="${WORK_DIR}/$candidate"`,
        '[ -d "$src" ] || { echo no-output; exit 0; }',
      ]
    : [
        'candidate=',
        ...AUTO_STATIC_DIRS.map(
          (dir) =>
            `if [ -z "$candidate" ] && [ -f ${shellQuote(`${WORK_DIR}/${dir}/index.html`)} ]; then candidate=${shellQuote(dir)}; fi`,
        ),
        ...AUTO_STATIC_DIRS.map(
          (dir) =>
            `if [ -z "$candidate" ] && [ -d ${shellQuote(`${WORK_DIR}/${dir}`)} ] && [ -n "$(ls -A ${shellQuote(`${WORK_DIR}/${dir}`)} 2>/dev/null || true)" ]; then candidate=${shellQuote(dir)}; fi`,
        ),
        ...(args.allowRootFallback
          ? [`if [ -z "$candidate" ] && [ -f ${shellQuote(`${WORK_DIR}/index.html`)} ]; then candidate=.; fi`]
          : []),
        '[ -n "$candidate" ] || { echo no-output; exit 0; }',
        `src="${WORK_DIR}/$candidate"`,
      ];

  return [
    'set -eu',
    ...findDirLines,
    `rm -rf ${PUBLISH_DIR}`,
    `mkdir -p ${shellQuote(assetsTarget)}`,
    'if [ "$candidate" = "." ]; then',
    `  tar -C ${shellQuote(WORK_DIR)} ${tarExcludes([...NEVER_PUBLISHED, ...NOT_SITE_FILES])} -cf - . | tar -C ${shellQuote(assetsTarget)} -xf -`,
    'else',
    `  tar -C "$src" ${tarExcludes(NEVER_PUBLISHED)} -cf - . | tar -C ${shellQuote(assetsTarget)} -xf -`,
    'fi',
    `printf %s ${shellQuote(base64Json(marker))} | base64 -d > ${shellQuote(`${PUBLISH_DIR}/${PUBLISHED.marker}`)}`,
    `printf %s ${shellQuote(base64Json(config))} | base64 -d > ${shellQuote(PUBLISH_WORKER_CONFIG)}`,
    'echo "output=$candidate"',
  ].join('\n');
}

/**
 * Bundles a provider-agnostic `cloudchef.json` JS/TS server entrypoint with esbuild into Build Output `v1`,
 * attaching optional static assets and strictly project-scoped add-ons (`database`, `storage`, `kv`).
 */
export function sealServerAppCommand(args: {
  entry: string;
  outputDir: string | null;
  workerName: string;
  projectId: string;
  spa: boolean;
  addons?: ManagedAddons;
}): SealedServerApp {
  const prefix = projectResourcePrefix(args.projectId);
  const envBindings: Record<string, { type: string; name?: string }> = {};
  const migrations: CfMigration[] = [];
  if (args.addons?.database) {
    const dbName = `${prefix}db`;
    envBindings.DB = { type: 'd1', name: dbName };
    migrations.push({ binding: 'DB', databaseName: dbName });
  }
  if (args.addons?.storage) {
    envBindings.STORAGE = { type: 'r2', name: `${prefix}storage` };
  }
  if (args.addons?.kv) {
    envBindings.KV = { type: 'kv', name: `${prefix}kv` };
  }
  const hasAssets = Boolean(args.outputDir);
  if (hasAssets) {
    envBindings.ASSETS = { type: 'assets' };
  }
  const marker = {
    producer: { name: 'cloudchef', version: '1' },
    buildContext: { isPreview: false, mode: 'production' },
  };
  const config: SealedWorkerConfig = {
    name: args.workerName,
    compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    previewUrls: true,
    manifest: {
      type: 'complete',
      mainModule: 'index.js',
      modules: {
        'index.js': { type: 'esm' },
      },
    },
  };
  if (hasAssets) {
    config.assets = {
      htmlHandling: 'auto-trailing-slash',
      notFoundHandling: args.spa ? 'single-page-application' : 'none',
    };
  }
  if (Object.keys(envBindings).length > 0) {
    config.env = envBindings;
  }
  const entryPath = `${WORK_DIR}/${args.entry}`;
  const bundleDir = `${PUBLISH_DIR}/${PUBLISHED.bundleDir}`;
  const assetsTarget = `${PUBLISH_DIR}/${PUBLISHED.assetsDir}`;
  const lines = [
    'set -eu',
    `[ -f ${shellQuote(entryPath)} ] || { echo missing-entry; exit 0; }`,
    esbuildInstallLine(),
    `rm -rf ${PUBLISH_DIR}`,
    `mkdir -p ${shellQuote(bundleDir)}`,
    `${ESBUILD} ${shellQuote(entryPath)} --bundle --format=esm --platform=node --conditions=workerd --conditions=worker --conditions=browser --outfile=${shellQuote(`${bundleDir}/index.js`)}`,
  ];
  if (args.outputDir) {
    const srcAssets = `${WORK_DIR}/${args.outputDir}`;
    lines.push(
      `if [ -d ${shellQuote(srcAssets)} ]; then mkdir -p ${shellQuote(assetsTarget)} && tar -C ${shellQuote(srcAssets)} ${tarExcludes(NEVER_PUBLISHED)} -cf - . | tar -C ${shellQuote(assetsTarget)} -xf -; fi`,
    );
  }
  lines.push(
    `printf %s ${shellQuote(base64Json(marker))} | base64 -d > ${shellQuote(`${PUBLISH_DIR}/${PUBLISHED.marker}`)}`,
    `printf %s ${shellQuote(base64Json(config))} | base64 -d > ${shellQuote(PUBLISH_WORKER_CONFIG)}`,
    `migrations=no; [ -d ${shellQuote(`${WORK_DIR}/migrations`)} ] && migrations=yes`,
    'echo "sealed=server migrations=$migrations"',
  );
  return { command: lines.join('\n'), migrations };
}

/** What a Worker's settings may have on any plan, as Build Output names them: nothing but its own. */
const OWN_SETTINGS = new Set(['text', 'json', 'secret', 'assets', 'version-metadata', 'rate-limit']);

/** Whether a Worker uses anything that comes with a plan: a database, storage, KV and the like. */
export function usesAddons(config: SealedWorkerConfig): boolean {
  return Object.values(config.env ?? {}).some((binding) => !OWN_SETTINGS.has(binding.type));
}

/**
 * Prefixes auto-provisioned (ID-less) D1/KV/R2/Queue/Workflow resource names in a compatibility `worker.config.json`
 * with this project's `p-<id12>-` isolation prefix unless already prefixed or already bound on the live Worker.
 */
export function scopeConfigResourcesForProject(
  config: SealedWorkerConfig,
  projectId: string,
  liveBindingNames?: ReadonlySet<string>,
): SealedWorkerConfig {
  if (!config.env) {
    return config;
  }
  const prefix = projectResourcePrefix(projectId);
  const scopedName = (raw: string | undefined, fallback: string) => {
    const candidate =
      (raw || fallback)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || fallback;
    if (isProjectScopedResourceName(candidate, projectId)) {
      return candidate.slice(0, 63);
    }
    return `${prefix}${candidate}`.slice(0, 63);
  };
  const nextEnv = Object.fromEntries(
    Object.entries(config.env).map(([bindingName, binding]) => {
      if (liveBindingNames?.has(bindingName)) {
        return [bindingName, binding];
      }
      if (binding.type === 'd1' && !binding.id) {
        return [bindingName, { ...binding, name: scopedName(binding.name, bindingName.toLowerCase()) }];
      }
      if ((binding.type === 'kv' || binding.type === 'kv_namespace') && !binding.id) {
        return [bindingName, { ...binding, name: scopedName(binding.name, bindingName.toLowerCase()) }];
      }
      if (binding.type === 'r2' || binding.type === 'r2_bucket') {
        return [bindingName, { ...binding, name: scopedName(binding.name, bindingName.toLowerCase()) }];
      }
      if (binding.type === 'queue') {
        return [bindingName, { ...binding, name: scopedName(binding.name, bindingName.toLowerCase()) }];
      }
      if (binding.type === 'workflow') {
        return [bindingName, { ...binding, name: scopedName(binding.name, bindingName.toLowerCase()) }];
      }
      return [bindingName, binding];
    }),
  );
  return { ...config, env: nextEnv };
}

/** `cf`'s arguments for a D1 database's migrations, by its id, from the project's folder of them. */
export function cfMigrationsArgs(databaseId: string, directory = `${WORK_DIR}/migrations`): string {
  if (!D1_ID.test(databaseId)) {
    throw new Error('A D1 database’s migrations apply by its id.');
  }
  return `d1 migrations apply ${databaseId} --dir ${shellQuote(directory)}`;
}

/** `cf`'s arguments for publishing the sealed Worker: live for main, a version with an alias for another branch. */
export function cfPublishArgs(kind: 'production' | 'preview', alias: string, provision = false): string {
  return kind === 'production'
    ? `deploy --prebuilt --provision=${provision ? 'true' : 'false'}`
    : `workers versions create --prebuilt --preview-alias ${shellQuote(alias)}`;
}

const subdomainSchema = z.object({ result: z.object({ subdomain: z.string().check(z.regex(/^[a-z0-9-]+$/)) }) });
const workerSubdomainSchema = z.object({ result: z.object({ enabled: z.boolean() }) });
const domainsSchema = z.object({
  result: z.array(
    z.looseObject({
      hostname: z.string().check(z.minLength(1)),
      service: z.optional(z.string()),
    }),
  ),
});
const zonesListSchema = z.object({
  success: z.optional(z.boolean()),
  result: z.array(
    z.looseObject({
      id: z.string().check(z.minLength(1)),
      name: z.string().check(z.minLength(1)),
      status: z.optional(z.string()),
    }),
  ),
});
const versionSchema = z.looseObject({
  metadata: z.optional(z.looseObject({ has_preview: z.optional(z.boolean()) })),
  annotations: z.optional(z.record(z.string(), z.unknown())),
});
/** Newest first, as Cloudflare lists them. */
const versionsSchema = z.object({
  result: z.union([z.array(versionSchema), z.object({ items: z.array(versionSchema) })]),
});
const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const HOSTNAME_PATTERN = /^[a-z0-9.-]+$/i;
const CLOUDFLARE_API_V4 = 'https://api.cloudflare.com/client/v4';

/** Computes the managed subdomain (`<workerName>.<appBaseDomain>`) or null if the domain/name is invalid. */
export function managedAppHostname(workerName: string, appBaseDomain: string | null | undefined): string | null {
  const base =
    appBaseDomain
      ?.trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '') ?? '';
  if (!base || !DOMAIN_PATTERN.test(base) || !WORKER_NAME.test(workerName)) {
    return null;
  }
  const hostname = `${workerName}.${base}`;
  return hostname.length <= 253 ? hostname : null;
}

/** Extracts valid attached custom domain hostnames for `workerName` from a Cloudflare Workers Domains response. */
export function attachedDomainHostnames(args: { domains?: unknown; workerName?: string }): string[] {
  const parsed = domainsSchema.safeParse(args.domains);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.result
    .filter(
      (record) =>
        (!args.workerName || !record.service || record.service === args.workerName) &&
        HOSTNAME_PATTERN.test(record.hostname),
    )
    .map((record) => record.hostname.toLowerCase());
}

/**
 * Ensures `<workerName>.<appBaseDomain>` is attached as a Workers Custom Domain on the account's active zone
 * for `appBaseDomain`. Idempotent: skips API calls when already present in `existingDomains`.
 */
export async function ensureManagedCustomDomain(args: {
  accountId: string;
  workerName: string;
  appBaseDomain: string;
  token: string;
  existingDomains?: readonly string[];
  fetchFn?: typeof fetch;
}): Promise<{ hostname: string; newlyAttached: boolean } | { error: string }> {
  const hostname = managedAppHostname(args.workerName, args.appBaseDomain);
  if (!hostname) {
    return { error: `Invalid app base domain "${args.appBaseDomain}".` };
  }
  if (args.existingDomains?.some((domain) => domain.toLowerCase() === hostname)) {
    return { hostname, newlyAttached: false };
  }
  const baseDomain = args.appBaseDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '');
  const send = args.fetchFn ?? fetch;
  try {
    const query = new URLSearchParams({
      name: baseDomain,
      'account.id': args.accountId,
      status: 'active',
      per_page: '10',
    });
    const zonesResponse = await send(`${CLOUDFLARE_API_V4}/zones?${query}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${args.token}` },
    });
    if (!zonesResponse.ok) {
      await zonesResponse.body?.cancel().catch(() => undefined);
      return { error: `Zone lookup for ${baseDomain} returned HTTP ${zonesResponse.status}.` };
    }
    const zonesParsed = zonesListSchema.safeParse(await zonesResponse.json().catch(() => null));
    const zone = zonesParsed.success
      ? zonesParsed.data.result.find(
          (candidate) =>
            candidate.name.toLowerCase() === baseDomain &&
            (!candidate.status || candidate.status.toLowerCase() === 'active'),
        )
      : undefined;
    if (!zone) {
      return { error: `No active Cloudflare zone found for ${baseDomain}.` };
    }
    const attachResponse = await send(
      `${CLOUDFLARE_API_V4}/accounts/${encodeURIComponent(args.accountId)}/workers/domains/records`,
      {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${args.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          hostname,
          zone_id: zone.id,
          service: args.workerName,
          environment: 'production',
        }),
      },
    );
    if (!attachResponse.ok) {
      const payload = await attachResponse.text().catch(() => '');
      return {
        error: `Attaching ${hostname} returned HTTP ${attachResponse.status}${payload ? `: ${payload.slice(0, 200)}` : ''}`,
      };
    }
    await attachResponse.body?.cancel().catch(() => undefined);
    return { hostname, newlyAttached: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Unable to attach managed app domain.' };
  }
}

/** The paths below the account, read with the deploy's token, that say where a publish is served. */
export function publishedAddressReads(
  kind: 'production' | 'preview',
  workerName: string,
): { subdomain: string; workerSubdomain?: string; domains?: string; versions?: string } {
  const subdomain = '/workers/subdomain';
  return kind === 'production'
    ? {
        subdomain,
        workerSubdomain: `/workers/scripts/${workerName}/subdomain`,
        domains: `/workers/domains/records?service=${encodeURIComponent(workerName)}`,
      }
    : { subdomain, versions: `/workers/scripts/${workerName}/versions?per_page=10` };
}

/**
 * Where a publish is served, from what Cloudflare's API says once `cf` is done (`cf` writes no record of it, as
 * Wrangler did): for main, prefers an explicitly attached custom domain, then the managed `appBaseDomain` hostname
 * (`<worker>.ghostbuild.dev`), then the Worker's `workers.dev` address; for a branch, the alias of the newest
 * version uploaded with it when it has a preview. Null when it has no address or the answers can't be read.
 */
export function publishedAddress(args: {
  kind: 'production' | 'preview';
  workerName: string;
  alias: string;
  appBaseDomain?: string | null;
  attachedHostname?: string | null;
  answers: { subdomain?: unknown; workerSubdomain?: unknown; domains?: unknown; versions?: unknown };
}): string | null {
  const subdomain = subdomainSchema.safeParse(args.answers.subdomain);
  const workersDev = subdomain.success ? `${subdomain.data.result.subdomain}.workers.dev` : null;
  if (args.kind === 'preview') {
    const versions = versionsSchema.safeParse(args.answers.versions);
    const listed = versions.success ? versions.data.result : [];
    const uploaded = (Array.isArray(listed) ? listed : listed.items).find(
      (version) => version.annotations?.['workers/alias'] === args.alias,
    );
    return workersDev && uploaded?.metadata?.has_preview === true
      ? `https://${args.alias}-${args.workerName}.${workersDev}`
      : null;
  }
  const domains = attachedDomainHostnames({ domains: args.answers.domains, workerName: args.workerName });
  const base =
    args.appBaseDomain
      ?.trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '') || null;
  const customDomain = domains.find((hostname) => !base || !hostname.endsWith(`.${base}`));
  if (customDomain) {
    return `https://${customDomain}`;
  }
  const attached = args.attachedHostname?.trim().toLowerCase();
  if (attached && HOSTNAME_PATTERN.test(attached)) {
    return `https://${attached}`;
  }
  const managedDomain = base ? domains.find((hostname) => hostname.endsWith(`.${base}`)) : undefined;
  if (managedDomain) {
    return `https://${managedDomain}`;
  }
  const enabled = workerSubdomainSchema.safeParse(args.answers.workerSubdomain);
  if (workersDev && enabled.success && enabled.data.result.enabled) {
    return `https://${args.workerName}.${workersDev}`;
  }
  return domains[0] ? `https://${domains[0]}` : null;
}
