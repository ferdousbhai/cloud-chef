import { CF_BUILD_OUTPUT_VERSIONS, cfBuildOutput } from '../../template/scripts/lib/cloudflare-project.mjs';
import { WORK_DIR } from './project-builder-scripts';
import { shellQuote } from './shell-quote';

/**
 * Finding the Build Output a project's build left, for the projects `cf` publishes (`cf-deploy.ts`): a `cf` project
 * (a `cloudflare.config.ts` and no Wrangler config), whose own `build` script runs `cf build`, and a CloudChef app
 * (`app-build.ts`), built by the Cloudflare Vite plugin. Either leaves the Worker, its assets and its settings in
 * `.cloudflare/output/<version>/workers/default/`, `v1` from `cf` 1.0.0-rc on and `v0` before it; the Worker's
 * settings are written the same in both.
 */

export type BuildOutputVersion = (typeof CF_BUILD_OUTPUT_VERSIONS)[number];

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
