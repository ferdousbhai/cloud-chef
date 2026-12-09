import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONTROL_PLANE_TOOLCHAIN,
  GENERATED_APP_TOOLCHAIN,
  dependencyNames,
  findBuildTimeEnvAccess,
  findDynamicScriptLoading,
  findForbiddenFiles,
  findInternalPackageMetadataErrors,
  findDeploymentRuntimePolicyErrors,
  findMissingDependencies,
  findMissingCommandSteps,
  findPackageVersionAlignmentErrors,
  findRemoteScriptLoads,
  findRootWorkspacePolicyErrors,
  findRuntimePinErrors,
  findWorkspaceBasePinErrors,
  findBuilderTemplateModuleErrors,
  packageDependencyVersion,
} from './verify-stack-alignment.mjs';

describe('stack alignment verification helpers', () => {
  it('accepts the reviewed root-only blocked dependency scripts', () => {
    const workspace = readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8');

    expect(findRootWorkspacePolicyErrors(workspace)).toEqual([]);
    expect(findRootWorkspacePolicyErrors(workspace.replace('  protobufjs: false\n', ''))).toContain(
      'pnpm-workspace.yaml must explicitly block protobufjs exactly once.',
    );
  });

  it('collects dependency names across package sections', () => {
    expect(
      dependencyNames({
        dependencies: { '@tanstack/react-start': '^1.0.0' },
        devDependencies: { wrangler: '^4.0.0' },
      }),
    ).toEqual(new Set(['@tanstack/react-start', 'wrangler']));
  });

  it('reports missing required stack dependencies', () => {
    expect(
      findMissingDependencies({ dependencies: { agents: '^1.0.0' } }, 'package.json', ['agents', 'wrangler']),
    ).toEqual(['package.json must include wrangler for the TanStack Start + Cloudflare stack.']);
  });

  it('requires aligned Cloudflare/TanStack package versions and compatible AI peers', () => {
    const pkg = {
      dependencies: {
        '@cloudflare/ai-chat': '^0.9.1',
        '@ai-sdk/provider': '4.0.4',
        '@tanstack/react-start': '^1.168.26',
        agents: '^0.17.1',
        ai: '7.0.48',
        'workers-ai-provider': '4.0.0',
        zod: '^4.4.3',
      },
      devDependencies: {
        '@ai-sdk/react': '4.0.51',
        wrangler: '^4.105.0',
      },
    };

    expect(packageDependencyVersion(pkg, '@ai-sdk/react')).toBe('4.0.51');
    expect(findPackageVersionAlignmentErrors(pkg, pkg, 'template/package.json', ['ai', 'zod'])).toEqual([]);
    expect(
      findPackageVersionAlignmentErrors(pkg, { dependencies: { ai: '7.0.49' } }, 'template/package.json', ['ai']),
    ).toEqual(['template/package.json must align ai with package.json 7.0.48; found 7.0.49.']);
  });

  it("keeps the workspace base setup's pins in step with .nvmrc, Computer and the generated projects", () => {
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const current = {
      baseSource: read('user-workspace-runtime/src/base-container.ts'),
      nvmrc: read('.nvmrc'),
      computerSpec: '0.11.5',
      computerInstalled: '0.11.5',
    };
    expect(findWorkspaceBasePinErrors(current)).toEqual([]);

    expect(
      findWorkspaceBasePinErrors({
        ...current,
        nvmrc: '27.0.0\n',
        computerSpec: '^0.12.0',
        computerInstalled: '0.12.0',
        baseSource: current.baseSource.replace(
          'const BASE_PNPM_VERSION = GENERATED_PROJECT_PNPM_VERSION;',
          "const BASE_PNPM_VERSION = '10.0.0';",
        ),
      }),
    ).toEqual([
      expect.stringContaining('must install Node 27.0.0'),
      expect.stringContaining('computerd 0.11.5 must match @cloudflare/computer 0.12.0'),
      'package.json must pin the installed @cloudflare/computer version 0.12.0 exactly.',
      expect.stringContaining("generated projects' pnpm"),
    ]);
  });

  it('reports forbidden generated lockfiles', () => {
    expect(findForbiddenFiles(['scripts/fixtures/build-time-env-access.ts'])).toEqual([
      'scripts/fixtures/build-time-env-access.ts must not exist; CloudChef uses pnpm lockfiles only.',
    ]);
  });

  it('requires the control-plane Node and pnpm toolchain pins', () => {
    expect(
      findRuntimePinErrors(
        {
          engines: { node: '>=26.0.0' },
          packageManager: 'pnpm@12.28.0',
          devDependencies: { '@types/node': '^26.1.0' },
        },
        'package.json',
        CONTROL_PLANE_TOOLCHAIN,
      ),
    ).toEqual([]);

    expect(findRuntimePinErrors({ devDependencies: {} }, 'package.json', CONTROL_PLANE_TOOLCHAIN)).toEqual([
      'package.json must set engines.node to >=26.0.0.',
      'package.json must pin packageManager to pnpm@12.28.0.',
      'package.json must use @types/node ^26.x for the Node 26 toolchain.',
    ]);
  });

  it("pins generated apps to the workspace container's Node 22", () => {
    const generatedApp = {
      engines: { node: '>=22.13.0' },
      packageManager: 'pnpm@12.28.0',
      devDependencies: { '@types/node': '^22.20.0' },
    };
    expect(findRuntimePinErrors(generatedApp, 'template/package.json', GENERATED_APP_TOOLCHAIN)).toEqual([]);

    expect(
      findRuntimePinErrors(
        { ...generatedApp, engines: { node: '>=26.0.0' }, devDependencies: { '@types/node': '^26.1.0' } },
        'template/package.json',
        GENERATED_APP_TOOLCHAIN,
      ),
    ).toEqual([
      'template/package.json must set engines.node to >=22.13.0.',
      'template/package.json must use @types/node ^22.x for the Node 22 toolchain.',
    ]);
  });

  it('prevents accidental publication of internal workspace packages', () => {
    expect(findInternalPackageMetadataErrors({ private: true }, 'cloudchef-agent/package.json')).toEqual([]);
    expect(findInternalPackageMetadataErrors({}, 'cloudchef-agent/package.json')).toEqual([
      'cloudchef-agent/package.json must set private to true so it cannot be published accidentally.',
    ]);
  });

  it('keeps deployment admission aligned with the generated template policy', () => {
    const runtimePolicy = [
      "export const DEPLOYMENT_COMPATIBILITY_DATE = '2026-07-21';",
      'logs: { enabled: true, head_sampling_rate: 0.6 },',
      'traces: { enabled: true, head_sampling_rate: 0.05 },',
    ].join('\n');
    const templatePolicy = { compatibilityDate: '2026-07-21', logsHeadSamplingRate: 0.6, tracesHeadSamplingRate: 0.05 };

    expect(findDeploymentRuntimePolicyErrors(templatePolicy, runtimePolicy)).toEqual([]);
    expect(
      findDeploymentRuntimePolicyErrors({ ...templatePolicy, compatibilityDate: '2026-07-22' }, runtimePolicy),
    ).toEqual(['deployment compatibilityDate "2026-07-21" must match the generated template\'s "2026-07-22".']);
    expect(findDeploymentRuntimePolicyErrors(templatePolicy, 'export const other = 1;')).toHaveLength(3);
  });

  it('requires the server Builder template to match the current template source', () => {
    expect(
      findBuilderTemplateModuleErrors("export const BUILDER_TEMPLATE_SOURCE_SHA256 = 'source-hash';", 'source-hash'),
    ).toEqual([]);
    expect(findBuilderTemplateModuleErrors('', 'source-hash')).toEqual([
      'app/agents/builder-template.generated.ts is stale; run pnpm run generate:artifacts.',
    ]);
  });

  it("reports import.meta.env values that a build writes into the published files, but not Vite's build flags or process.env", () => {
    const fixture = new URL('./fixtures/build-time-env-access.ts', import.meta.url).pathname;

    expect(findBuildTimeEnvAccess([fixture])).toEqual([
      `${fixture}:2 reads import.meta.env, which is written into the published browser files at build time; read configuration and secrets from the Worker's bindings.`,
    ]);
  });

  it('reports scripts a generated app would load from other sites, but not Turnstile or a Worker-side fetch', () => {
    const page = new URL('./fixtures/remote-script-loads.html', import.meta.url).pathname;
    const source = new URL('./fixtures/remote-script-loads.js.txt', import.meta.url).pathname;

    expect(findRemoteScriptLoads([page, source])).toEqual([
      `${page}:6 loads a script from another site; install the library with pnpm so it is bundled with the app.`,
      `${page}:10 loads a script from another site; install the library with pnpm so it is bundled with the app.`,
      `${page}:7 declares an import map, which resolves modules from other sites at runtime; install them with pnpm instead.`,
      `${source}:2 imports a module from another site at runtime; install it with pnpm so it is bundled with the app.`,
      `${source}:4 imports a module from another site at runtime; install it with pnpm so it is bundled with the app.`,
      `${source}:2 references a JavaScript CDN; install the package with pnpm so it is bundled with the app.`,
      `${page}:10 adds a third-party analytics tag, which runs that vendor's code with the app's origin; send events from the Worker instead.`,
      `${source}:5 adds a third-party analytics tag, which runs that vendor's code with the app's origin; send events from the Worker instead.`,
    ]);
  });

  it("reports control-plane code that makes script at runtime, which its CSP's 'strict-dynamic' would trust", () => {
    const source = new URL('./fixtures/dynamic-script-loading.js.txt', import.meta.url).pathname;
    const message = "loads or makes script at runtime, which the control plane's CSP would trust.";

    expect(findDynamicScriptLoading([source])).toEqual([2, 3, 4, 5].map((line) => `${source}:${line} ${message}`));
  });

  it('validates command contracts without coupling to one exact command string', () => {
    expect(
      findMissingCommandSteps('pnpm run verify:stack && pnpm run typecheck && pnpm run build', 'scripts.validate', [
        'verify:stack',
        'typecheck',
        'build',
      ]),
    ).toEqual([]);
    expect(findMissingCommandSteps('pnpm run build', 'scripts.validate', ['typecheck', 'build'])).toEqual([
      'scripts.validate must run "typecheck" in order.',
    ]);
  });
});
