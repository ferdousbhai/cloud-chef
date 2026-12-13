import * as z from 'zod/mini';

/**
 * How CloudChef builds and deploys a commit of a project, worked out from the commit's own files in the Worker
 * (trusted), before anything runs: whether it can be deployed at all, the commands that install and build it, and
 * (once the build seals its Build Output) the Worker it deploys as and the D1 databases whose migrations apply.
 *
 * Every CloudChef project is configured with `cloudflare.config.ts` (or `.mts`/`.js`/`.mjs`) and a `package.json`
 * `build` script that produces Cloudflare Build Output (`cf build` or `vite build` with `@cloudflare/vite-plugin`).
 */

/** The files at the root of a commit that decide how it builds. */
export const BUILD_PLAN_FILES = [
  'package.json',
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

export type BuildPlan =
  | {
      deployable: true;
      packageManager: PackageManager;
      /** Run as the unprivileged build user, with no credential. */
      install: string;
      build: string;
      /** Empty until the build finishes and its Build Output's `worker.config.json` names the Worker. */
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

/** Whether a commit's root file list declares a Cloudflare Worker config (and should auto-ship on push). */
export function hasCloudflareConfig(files: readonly { path: string }[]): boolean {
  return files.some((file) => CF_CONFIG_FILE_SET.has(file.path));
}

const packageSchema = z.looseObject({
  packageManager: z.catch(z.optional(z.string()), undefined),
  scripts: z.catch(z.optional(z.record(z.string(), z.string())), undefined),
});

/**
 * The plan for a commit, from the contents of whichever of `BUILD_PLAN_FILES` it has at its root. A commit without
 * `package.json`, a `cloudflare.config.ts`, or a `build` script is kept as code only, saying what it lacks.
 */
export function buildPlan(files: Partial<Record<BuildPlanFile, string>>): BuildPlan {
  if (files['package.json'] === undefined || !CF_CONFIG_FILES.some((name) => files[name] !== undefined)) {
    return {
      deployable: false,
      reason:
        'This project needs package.json and cloudflare.config.ts at its top level, so CloudChef can build and publish it with cf.',
    };
  }
  let manifest: z.infer<typeof packageSchema>;
  try {
    manifest = packageSchema.parse(JSON.parse(files['package.json']));
  } catch {
    return { deployable: false, reason: 'CloudChef couldn’t read package.json.' };
  }
  if (!manifest.scripts?.build) {
    return {
      deployable: false,
      reason: 'package.json has no build script (one that runs cf build), so CloudChef can’t build this project.',
    };
  }
  const packageManager = chosenPackageManager(files, manifest.packageManager);
  return {
    deployable: true,
    packageManager,
    install: installCommand(packageManager, files),
    build: `${packageManager} run build`,
    workerName: '',
    migrations: [],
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
 * Why a branch can't be previewed yet: Cloudflare uploads a version only of a Worker that exists, and a project's
 * Worker is made by its first publish of main, which a preview must never be. Null for a publish of main, and unless
 * Cloudflare answered that the Worker is not there (`workerStatus` is the status of its answer to a read of the Worker).
 */
export function unpublishedPreviewRefusal(kind: 'production' | 'preview', workerStatus: number): string | null {
  return kind === 'preview' && workerStatus === 404
    ? 'This project hasn’t been published yet, and a preview needs its Worker, which the first publish of main ' +
        'makes. Publish main, then push this branch again.'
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
