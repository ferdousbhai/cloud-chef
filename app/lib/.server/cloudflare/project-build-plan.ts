import * as z from 'zod/mini';
import { ACCOUNT_RUNTIME_MAX_PATH_LENGTH } from '@cloudchef/account-runtime/protocol';

/**
 * Provider-agnostic build planning for GhostBuild projects, evaluated in the trusted Worker before any build
 * container starts:
 *
 * 1. Explicit opt-out: `ghostbuild.json` with `deploy: false` or `type: "none"` keeps the repo code-only.
 * 2. Provider-agnostic `ghostbuild.json`: supports static sites (`output`, optional `build`, `spa`), JS/TS server
 *    apps (`entry`, optional `output`/`build`), and abstract managed add-ons (`database`, `storage`, `kv`).
 * 3. Legacy `cloudflare.config.{ts,mts,js,mjs}` compatibility: runs the project's build script and deploys its
 *    Build Output under strict per-project isolation.
 * 4. Zero-config auto-detect:
 *    - Standard web framework apps (`package.json` with a `build` script + web framework dependency or `index.html`)
 *      auto-build and deploy their static output (`dist`, `build`, `out`, `public`, `_site`) or emitted Build Output.
 *    - Pure static HTML sites (`index.html` at root with no `package.json` build script) deploy immediately with
 *      zero install/build steps.
 *    - Pure code repositories (Python, Go, Rust, docs, libraries without web framework / `index.html` / config)
 *      store cleanly as code with zero builds.
 */

const GHOSTBUILD_CONFIG_FILE = 'ghostbuild.json';

/** The files at the root of a commit that decide how it builds. */
const BUILD_PLAN_FILES = [
  GHOSTBUILD_CONFIG_FILE,
  'package.json',
  'index.html',
  'public/index.html',
  'cloudflare.config.ts',
  'cloudflare.config.mts',
  'cloudflare.config.js',
  'cloudflare.config.mjs',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  '.yarnrc.yml',
  'bun.lock',
  'bun.lockb',
] as const;
type BuildPlanFile = (typeof BUILD_PLAN_FILES)[number];

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
type BuildMode = 'cloudflare' | 'static-raw' | 'static-build' | 'server-build';

export type ManagedAddons = {
  database?: boolean;
  storage?: boolean;
  kv?: boolean;
};

export type BuildPlan =
  | {
      deployable: true;
      mode: BuildMode;
      packageManager: PackageManager;
      /** Run as the unprivileged build user, with no credential; null when no package install is needed. */
      install: string | null;
      /** Run as the unprivileged build user, with no credential; null when no build step is needed. */
      build: string | null;
      /** Explicit static output directory from `ghostbuild.json`, or null for auto-detection. */
      outputDir?: string | null;
      /** Relative JS/TS server entrypoint from `ghostbuild.json`, if any. */
      entry?: string | null;
      /** Whether unknown paths fall back to `index.html` for single-page apps. */
      spa?: boolean;
      /** Abstract provider-agnostic add-ons declared in `ghostbuild.json`. */
      addons?: ManagedAddons;
      /** Whether a member's open tab can build it (`tab-build/`), with no build machine. */
      inTab?: boolean;
      /** Whether the commit has a `migrations` folder, which a tab's build doesn't bring along. */
      hasMigrations?: boolean;
      /** Empty until sealed; populated with the deterministic Worker/service name at seal/deploy time. */
      workerName: string;
      /**
       * D1 bindings with migrations to apply on main deploys. When `databaseId` is omitted (auto-provisioned D1),
       * the builder resolves it from the live Worker settings (before deploy if already provisioned, or immediately
       * after `cf deploy --prebuilt --provision=true` creates it).
       */
      migrations: { binding: string; databaseName: string; databaseId?: string }[];
    }
  | { deployable: false; reason: string };

const CF_CONFIG_FILES = [
  'cloudflare.config.ts',
  'cloudflare.config.mts',
  'cloudflare.config.js',
  'cloudflare.config.mjs',
] as const;

const CF_CONFIG_FILE_SET: ReadonlySet<string> = new Set(CF_CONFIG_FILES);

const WEB_FRAMEWORK_PACKAGES = new Set([
  'vite',
  'react',
  'react-dom',
  'next',
  'astro',
  'vue',
  'svelte',
  '@sveltejs/kit',
  'solid-js',
  'preact',
  '@angular/core',
  'nuxt',
  'gatsby',
  'parcel',
  '@11ty/eleventy',
  'eleventy',
  'docusaurus',
  '@docusaurus/core',
  '@remix-run/react',
  '@tanstack/react-start',
  '@tanstack/react-router',
  'react-scripts',
  'webpack',
  'rspack',
  '@rspack/core',
  'vitepress',
  'astro-icon',
  'hono',
  '@cloudflare/vite-plugin',
  'vinext',
]);

const SPA_FRAMEWORK_PACKAGES = new Set([
  'vite',
  'react',
  'react-dom',
  'vue',
  'svelte',
  'solid-js',
  'preact',
  '@angular/core',
  'react-scripts',
  '@tanstack/react-router',
]);

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) {
      return true;
    }
  }
  return false;
}

/** POSIX minimum `_POSIX_ARG_MAX` ceiling for single-line build commands in `ghostbuild.json`. */
const MAX_BUILD_COMMAND_LENGTH = 4_096;

const SAFE_RELATIVE_PATH = z.string().check(
  z.trim(),
  z.minLength(1),
  z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH),
  z.refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !value.includes('..') &&
      !value.startsWith('.git') &&
      !hasControlChar(value),
    'Path must be a safe relative path inside the project.',
  ),
);

const SAFE_COMMAND = z.string().check(
  z.trim(),
  z.minLength(1),
  z.maxLength(MAX_BUILD_COMMAND_LENGTH),
  z.refine(
    (value) => !value.includes('\r') && !value.includes('\n') && !hasControlChar(value),
    'Build command must be a single line.',
  ),
);

const ghostbuildConfigSchema = z.looseObject({
  deploy: z.optional(z.boolean()),
  type: z.optional(z.enum(['static', 'web', 'server', 'none'])),
  build: z.optional(SAFE_COMMAND),
  output: z.optional(SAFE_RELATIVE_PATH),
  entry: z.optional(SAFE_RELATIVE_PATH),
  spa: z.optional(z.boolean()),
  database: z.optional(z.boolean()),
  storage: z.optional(z.boolean()),
  kv: z.optional(z.boolean()),
});

const packageSchema = z.looseObject({
  packageManager: z.catch(z.optional(z.string()), undefined),
  scripts: z.catch(z.optional(z.record(z.string(), z.string())), undefined),
  dependencies: z.catch(z.optional(z.record(z.string(), z.string())), undefined),
  devDependencies: z.catch(z.optional(z.record(z.string(), z.string())), undefined),
});

/** Whether a commit's root file list declares a legacy Cloudflare config. */
export function hasCloudflareConfig(files: readonly { path: string }[]): boolean {
  return files.some((file) => CF_CONFIG_FILE_SET.has(file.path));
}

/**
 * Fast pre-check on a commit's file list: whether this commit might be deployable (either via `ghostbuild.json`,
 * zero-config web/static files, or legacy `cloudflare.config.*`). Repos with none of these stay code-only.
 */
export function hasDeployableProjectFiles(files: readonly { path: string }[]): boolean {
  return files.some(
    (file) =>
      file.path === GHOSTBUILD_CONFIG_FILE ||
      file.path === 'index.html' ||
      file.path === 'package.json' ||
      CF_CONFIG_FILE_SET.has(file.path),
  );
}

/** How a commit builds, from its file list and the few files that decide it, which `read` reads by blob. */
export async function readBuildPlan(
  files: readonly { path: string; oid: string }[],
  read: (oid: string) => Promise<Uint8Array>,
): Promise<BuildPlan> {
  const contents: Partial<Record<BuildPlanFile, string>> = {};
  await Promise.all(
    files.map(async (file) => {
      const name = BUILD_PLAN_FILES.find((planFile) => planFile === file.path);
      if (name) {
        // Of these, only that they are there matters.
        contents[name] = /lock|yarnrc|cloudflare\.config|index\.html/.test(name)
          ? ''
          : new TextDecoder().decode(await read(file.oid));
      }
    }),
  );
  const plan = buildPlan(contents);
  const manifest = parsePackageManifest(contents['package.json']).manifest;
  if (plan.deployable && manifest && buildsInTab(plan, manifest, files)) {
    plan.inTab = true;
    plan.hasMigrations = files.some((file) => file.path.startsWith('migrations/'));
  }
  return plan;
}

/** Lockfiles a tab's installer doesn't read, and settings that change what an install does. */
const NOT_IN_TAB = /^(yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|\.npmrc|\.yarnrc\.yml|\.pnpmfile\.c?js)$/;
const LOCKFILES_IN_TAB = /^(pnpm-lock\.yaml|package-lock\.json)$/;

const CLOUDFLARE_PLUGIN = '@cloudflare/vite-plugin';

/** Frameworks whose Vite build makes a server too. */
const SERVER_FRAMEWORKS: ReadonlySet<string> = new Set([
  CLOUDFLARE_PLUGIN,
  '@react-router/dev',
  '@solidjs/start',
  '@sveltejs/kit',
  '@tanstack/react-start',
  'nitro',
  'vinext',
]);

/**
 * Whether the build is Vite's alone, with every package from the npm registry: what a tab can do. That is a site, or a
 * server app by `cloudflare.config.ts` and Cloudflare's own Vite plugin, whose `cf build` is `vite build`. Type checks
 * before it (`tsc -b && vite build`, as Vite's own templates have it) are left out there.
 */
function buildsInTab(
  plan: Extract<BuildPlan, { deployable: true }>,
  manifest: z.infer<typeof packageSchema>,
  files: readonly { path: string }[],
): boolean {
  const scripts = manifest.scripts ?? {};
  const commands = (scripts.build ?? '').split('&&').map((command) => command.trim());
  const versions = Object.values({ ...manifest.dependencies, ...manifest.devDependencies });
  const locked = files.some((file) => LOCKFILES_IN_TAB.test(file.path));
  const isServer = plan.mode === 'cloudflare';
  const vite = isServer ? /^(vite|cf) build$/ : /^vite build$/;
  return (
    (isServer
      ? files.some((file) => file.path === 'cloudflare.config.ts') &&
        /^[\^~]?2\./.test(
          manifest.devDependencies?.[CLOUDFLARE_PLUGIN] ?? manifest.dependencies?.[CLOUDFLARE_PLUGIN] ?? '',
        )
      : plan.mode === 'static-build' && !hasAnyDependency(manifest, SERVER_FRAMEWORKS)) &&
    plan.build === `${plan.packageManager} run build` &&
    commands.some((command) => vite.test(command)) &&
    commands.every((command) => vite.test(command) || /^tsc( -b| --build| --noEmit)*$/.test(command)) &&
    !['prebuild', 'postbuild', 'preinstall', 'install', 'postinstall'].some((name) => scripts[name]) &&
    /^[\^~]?8\./.test(manifest.devDependencies?.vite ?? manifest.dependencies?.vite ?? '') &&
    versions.every((version) => version.startsWith('npm:') || !/[:/]/.test(version)) &&
    !('workspaces' in manifest) &&
    // A lockfile has already settled what these change.
    (locked ||
      (!['overrides', 'resolutions', 'pnpm'].some((field) => field in manifest) &&
        !files.some((file) => file.path === 'pnpm-workspace.yaml'))) &&
    !files.some((file) => NOT_IN_TAB.test(file.path))
  );
}

function hasAnyDependency(manifest: z.infer<typeof packageSchema>, packages: ReadonlySet<string>): boolean {
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (packages.has(name)) {
      return true;
    }
  }
  for (const name of Object.keys(manifest.devDependencies ?? {})) {
    if (packages.has(name)) {
      return true;
    }
  }
  return false;
}

type ParsedPackageManifest = {
  manifest: z.infer<typeof packageSchema> | null;
  error?: string;
};

function parsePackageManifest(raw: string | undefined): ParsedPackageManifest {
  if (raw === undefined) {
    return { manifest: null };
  }
  try {
    return { manifest: packageSchema.parse(JSON.parse(raw)) };
  } catch {
    return { manifest: null, error: 'CloudChef couldn’t read package.json.' };
  }
}

/**
 * Computes the build & deploy plan from the commit's root config/manifest files.
 */
export function buildPlan(files: Partial<Record<BuildPlanFile, string>>): BuildPlan {
  const packageManager = chosenPackageManager(
    files,
    parsePackageManifest(files['package.json']).manifest?.packageManager,
  );

  // 1. Optional provider-agnostic `ghostbuild.json` takes explicit precedence when present.
  if (files[GHOSTBUILD_CONFIG_FILE] !== undefined) {
    let rawConfig: unknown;
    try {
      rawConfig = JSON.parse(files[GHOSTBUILD_CONFIG_FILE]);
    } catch {
      return {
        deployable: false,
        reason: 'GhostBuild couldn’t read ghostbuild.json. Check that it is valid JSON.',
      };
    }
    const parsedConfig = ghostbuildConfigSchema.safeParse(rawConfig);
    if (!parsedConfig.success) {
      const issue = parsedConfig.error.issues[0];
      const field = issue && issue.path.length > 0 ? `"${issue.path.join('.')}"` : null;
      const detail = issue?.message ? (field ? `${field}: ${issue.message}` : issue.message) : null;
      return {
        deployable: false,
        reason: detail
          ? `GhostBuild couldn’t use ghostbuild.json (${detail}).`
          : 'GhostBuild couldn’t read ghostbuild.json. Check that it is valid JSON with safe relative paths.',
      };
    }
    const config = parsedConfig.data;
    if (config.deploy === false || config.type === 'none') {
      return {
        deployable: false,
        reason: 'This project is set to code-only in ghostbuild.json.',
      };
    }
    const parsedPkg = parsePackageManifest(files['package.json']);
    if (parsedPkg.error) {
      return { deployable: false, reason: parsedPkg.error };
    }
    const pkg = parsedPkg.manifest;
    const hasPkg = files['package.json'] !== undefined;
    const buildCmd = config.build ?? (pkg?.scripts?.build ? `${packageManager} run build` : null);
    const installCmd =
      hasPkg && (buildCmd !== null || Boolean(config.entry)) ? installCommand(packageManager, files) : null;
    const addons: ManagedAddons = {};
    if (config.database) {
      addons.database = true;
    }
    if (config.storage) {
      addons.storage = true;
    }
    if (config.kv) {
      addons.kv = true;
    }

    if (config.entry || config.type === 'server') {
      if (!config.entry) {
        return {
          deployable: false,
          reason: 'Set "entry" in ghostbuild.json (for example "src/index.ts") to ship a server app.',
        };
      }
      return {
        deployable: true,
        mode: 'server-build',
        packageManager,
        install: installCmd,
        build: buildCmd,
        outputDir: config.output ?? null,
        entry: config.entry,
        spa: config.spa ?? false,
        addons,
        workerName: '',
        migrations: [],
      };
    }

    if (buildCmd !== null) {
      return {
        deployable: true,
        mode: 'static-build',
        packageManager,
        install: installCmd,
        build: buildCmd,
        outputDir: config.output ?? null,
        entry: null,
        spa: config.spa ?? (pkg ? hasAnyDependency(pkg, SPA_FRAMEWORK_PACKAGES) : false),
        addons,
        workerName: '',
        migrations: [],
      };
    }

    return {
      deployable: true,
      mode: 'static-raw',
      packageManager,
      install: null,
      build: null,
      outputDir: config.output ?? '.',
      entry: null,
      spa: config.spa ?? false,
      addons,
      workerName: '',
      migrations: [],
    };
  }

  // 2. Legacy `cloudflare.config.*` compatibility path (strictly isolated at seal & deploy time).
  const hasCfConfig = CF_CONFIG_FILES.some((name) => files[name] !== undefined);
  if (hasCfConfig) {
    const parsedPkg = parsePackageManifest(files['package.json']);
    if (parsedPkg.error) {
      return { deployable: false, reason: parsedPkg.error };
    }
    if (!parsedPkg.manifest) {
      return {
        deployable: false,
        reason: 'This project has a cloudflare.config file but no package.json to build it.',
      };
    }
    if (!parsedPkg.manifest.scripts?.build) {
      return {
        deployable: false,
        reason: 'package.json has no build script, so CloudChef can’t build this project.',
      };
    }
    return {
      deployable: true,
      mode: 'cloudflare',
      packageManager,
      install: installCommand(packageManager, files),
      build: `${packageManager} run build`,
      outputDir: null,
      entry: null,
      spa: false,
      workerName: '',
      migrations: [],
    };
  }

  // 3. Zero-config auto-detect: JS/TS web app with package.json + build script.
  if (files['package.json'] !== undefined) {
    const parsedPkg = parsePackageManifest(files['package.json']);
    if (parsedPkg.error) {
      return { deployable: false, reason: parsedPkg.error };
    }
    const pkg = parsedPkg.manifest;
    const looksLikeWebApp =
      files['index.html'] !== undefined ||
      files['public/index.html'] !== undefined ||
      (pkg !== null && hasAnyDependency(pkg, WEB_FRAMEWORK_PACKAGES));

    if (pkg?.scripts?.build && looksLikeWebApp) {
      const isMultiPage = Boolean(
        pkg.dependencies?.astro ||
        pkg.devDependencies?.astro ||
        pkg.dependencies?.['@11ty/eleventy'] ||
        pkg.devDependencies?.['@11ty/eleventy'],
      );
      return {
        deployable: true,
        mode: 'static-build',
        packageManager,
        install: installCommand(packageManager, files),
        build: `${packageManager} run build`,
        outputDir: null,
        entry: null,
        spa: !isMultiPage && hasAnyDependency(pkg, SPA_FRAMEWORK_PACKAGES),
        workerName: '',
        migrations: [],
      };
    }
  }

  // 4. Zero-config auto-detect: pure static HTML site (`index.html` at root).
  if (files['index.html'] !== undefined) {
    return {
      deployable: true,
      mode: 'static-raw',
      packageManager,
      install: null,
      build: null,
      outputDir: '.',
      entry: null,
      spa: false,
      workerName: '',
      migrations: [],
    };
  }

  return {
    deployable: false,
    reason:
      'Code-only project. Add an index.html, a web app package.json build script, or ghostbuild.json whenever you want GhostBuild to ship it live.',
  };
}

function chosenPackageManager(
  files: Partial<Record<BuildPlanFile, string>>,
  declared: string | undefined,
): PackageManager {
  const named = declared?.split('@')[0];
  if (named === 'npm' || named === 'pnpm' || named === 'yarn' || named === 'bun') {
    return named;
  }
  if (files['pnpm-lock.yaml'] !== undefined) {
    return 'pnpm';
  }
  if (files['yarn.lock'] !== undefined) {
    return 'yarn';
  }
  if (files['bun.lock'] !== undefined || files['bun.lockb'] !== undefined) {
    return 'bun';
  }
  return 'npm';
}

/** Installs exactly what the lockfile says when there is one; without one, what package.json asks for. */
function installCommand(manager: PackageManager, files: Partial<Record<BuildPlanFile, string>>): string {
  switch (manager) {
    case 'pnpm':
      return files['pnpm-lock.yaml'] !== undefined ? 'pnpm install --frozen-lockfile' : 'pnpm install';
    case 'yarn':
      if (files['yarn.lock'] === undefined) {
        return 'yarn install';
      }
      return files['.yarnrc.yml'] !== undefined ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
    case 'bun':
      return files['bun.lock'] !== undefined || files['bun.lockb'] !== undefined
        ? 'bun install --frozen-lockfile'
        : 'bun install';
    case 'npm':
      break;
  }
  return files['package-lock.json'] !== undefined || files['npm-shrinkwrap.json'] !== undefined
    ? 'npm ci'
    : 'npm install';
}

/** A name CloudChef's own Workers use, which a project never deploys as. */
export function isCloudChefWorkerName(name: string): boolean {
  return name === 'cloudchef' || name.startsWith('cloudchef-');
}

/** The Worker a deploy goes to, and whether that is a name made up because the config's was taken. */
type DeployWorker = { name: string; nameTaken: boolean };

/**
 * Why a branch can't be previewed yet: previews attach to a project's live deployment, which the first push to
 * main creates. Null for a publish of main, and unless the hosting backend answered 404.
 */
export function unpublishedPreviewRefusal(kind: 'production' | 'preview', workerStatus: number): string | null {
  return kind === 'preview' && workerStatus === 404
    ? 'This project hasn’t shipped live yet. Push to main first, then push this branch again for a preview link.'
    : null;
}

/**
 * The Worker a project deploys as: the one it deployed as before, else the name its config gives while no Worker of
 * that name is in the account, else a free name made from it and the project's id. A name CloudChef's own Workers
 * use is never taken.
 */
export function deployWorkerName(args: {
  recorded: string | null;
  configName: string;
  projectId: string;
  /** Whether the account already has a Worker named `configName`. */
  configNameTaken: boolean;
}): DeployWorker {
  if (args.recorded) {
    return { name: args.recorded, nameTaken: false };
  }
  const reserved = isCloudChefWorkerName(args.configName);
  if (!args.configNameTaken && !reserved) {
    return { name: args.configName, nameTaken: false };
  }
  const suffix = args.projectId.replaceAll('-', '').slice(0, 4).toLowerCase();
  const base = reserved ? `site-${args.configName}` : args.configName;
  return { name: `${base.slice(0, 63 - suffix.length - 1)}-${suffix}`, nameTaken: true };
}
