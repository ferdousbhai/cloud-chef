import { WORK_DIR } from './project-builder-scripts';
import { shellQuote } from './shell-quote';

/**
 * Finding the Build Output a project's build left, for publishing with `cf` (`cf-deploy.ts`): a project with
 * `cloudflare.config.ts`, whose own `build` script runs `cf build` (or `vite build` with `@cloudflare/vite-plugin`),
 * leaves the Worker, its assets and its settings in `.cloudflare/output/<version>/workers/default/`, `v1` from
 * `cf` 1.0.0-rc on and `v0` before it; the Worker's settings are written the same in both.
 */

const CF_OUTPUT_DIR = '.cloudflare';

/** The Build Output versions CloudChef publishes, newest first. */
export const CF_BUILD_OUTPUT_VERSIONS = ['v1', 'v0'] as const;
export type BuildOutputVersion = (typeof CF_BUILD_OUTPUT_VERSIONS)[number];

/** Where a build leaves its one Worker in Build Output of `version`, relative to the project. */
export function cfBuildOutput(version: string) {
  const root = `${CF_OUTPUT_DIR}/output/${version}`;
  const workersDir = `${root}/workers`;
  const bundleDir = `${workersDir}/default/bundle`;
  return {
    root,
    /** The file that marks the folder as Build Output. */
    marker: `${root}/config.json`,
    workersDir,
    containersDir: `${root}/containers`,
    bundleDir,
    workerModule: `${bundleDir}/index.js`,
    assetsDir: `${workersDir}/default/assets`,
    workerConfig: `${workersDir}/default/worker.config.json`,
  };
}

/**
 * Bash that sets `$version` to the one Build Output version in which the build left `file` (a key of
 * `cfBuildOutput`), and otherwise prints `no-worker` or `several-versions` and ends: output of two versions side
 * by side doesn't say which is the build's, and `cf` refuses it too.
 */
export function builtVersionLines(file: 'workerConfig' | 'workerModule'): string[] {
  return [
    'version=',
    ...CF_BUILD_OUTPUT_VERSIONS.map(
      (version) =>
        `if [ -f ${shellQuote(`${WORK_DIR}/${cfBuildOutput(version)[file]}`)} ]; then [ -z "$version" ] || { echo several-versions; exit 0; }; version=${version}; fi`,
    ),
    '[ -n "$version" ] || { echo no-worker; exit 0; }',
  ];
}

/** Why a build that left Build Output of two versions is not published. */
export const SEVERAL_VERSIONS_REASON =
  `The build left Build Output of more than one version (${CF_BUILD_OUTPUT_VERSIONS.map((version) => cfBuildOutput(version).root).join(', ')}), ` +
  'so CloudChef can’t tell which is the build’s. Remove the one the project’s cf doesn’t write.';
