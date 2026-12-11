import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_REQUIRED_PACKAGES,
  SHARED_APP_PACKAGES,
  CONTROL_PLANE_TOOLCHAIN,
  GENERATED_APP_TOOLCHAIN,
  collectSourceEntries,
  dependencyNames,
  findBuildTimeEnvAccess,
  findBuildApprovalErrors,
  findForbiddenPaths,
  findMissingCommandSteps,
  findMissingDependencies,
  findMissingPaths,
  findPackageVersionAlignmentErrors,
  findRemoteScriptLoads,
  findRuntimePinErrors,
  packageDependencyVersion,
} from '../template/scripts/lib/project-policy.mjs';
import { runVerifierIfMain } from './run-verifier.mjs';
import {
  CF_COMPATIBILITY_DATE,
  CF_LOGS_HEAD_SAMPLING_RATE,
  CF_TRACES_HEAD_SAMPLING_RATE,
  WEB_APP_RUN_WORKER_FIRST,
} from '../template/scripts/lib/cloudflare-project.mjs';
import { verifyD1MigrationSafety } from './verify-d1-migrations.mjs';

export {
  CONTROL_PLANE_TOOLCHAIN,
  GENERATED_APP_TOOLCHAIN,
  dependencyNames,
  findBuildTimeEnvAccess,
  findMissingCommandSteps,
  findMissingDependencies,
  findPackageVersionAlignmentErrors,
  findRemoteScriptLoads,
  findRuntimePinErrors,
  packageDependencyVersion,
};

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootRequiredPackages = [
  ...SHARED_APP_PACKAGES,
  '@tanstack/react-router',
  '@tanstack/react-start',
  '@vitejs/plugin-react',
  'react',
  'react-dom',
  '@cloudflare/vite-plugin',
  'cf',
];
const forbiddenLockfiles = ['package-lock.json'];
const requiredPaths = [
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'NOTICE',
  'README.md',
  'SECURITY.md',
  'THIRD_PARTY_NOTICES',
];

function readJson(path) {
  return JSON.parse(readFileSync(resolve(rootDir, path), 'utf8'));
}

const dynamicScriptLoading =
  /\bcreateElement\(\s*["'`]script["'`]|\bimportScripts\s*\(|\bimport\s*\(\s*["'`](?:https?:)?\/\/|\bnew\s+Function\s*\(/;

export function findDynamicScriptLoading(files) {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        dynamicScriptLoading.test(line)
          ? [`${file}:${index + 1} loads or makes script at runtime, which the control plane's CSP would trust.`]
          : [],
      ),
  );
}

export function findForbiddenFiles(paths) {
  return findForbiddenPaths(rootDir, paths, 'CloudChef uses pnpm lockfiles only');
}

/**
 * The pins the account runtime's builder container installs (`account-runtime/src/base-container.ts`) kept in
 * step with this checkout: Node at `.nvmrc`'s version, pnpm at `package.json`'s `packageManager`, and cf at
 * `package.json`'s `devDependencies.cf`.
 */
export function findAccountBasePinErrors({ baseSource, nvmrc, rootPackage }) {
  const errors = [];
  const constant = (name) => new RegExp(`^(?:export )?const ${name} = '([^']+)';$`, 'm').exec(baseSource)?.[1];
  const node = constant('BASE_NODE_VERSION');
  if (node !== nvmrc.trim()) {
    errors.push(
      `The account runtime base setup must install Node ${nvmrc.trim()} (.nvmrc); it pins ${node ?? 'none'}.`,
    );
  }
  const expectedPnpm = String(rootPackage?.packageManager ?? '').replace(/^pnpm@/, '');
  const pnpm = constant('BASE_PNPM_VERSION');
  if (expectedPnpm && pnpm !== expectedPnpm) {
    errors.push(
      `The account runtime base setup must install pnpm ${expectedPnpm} (package.json); it pins ${pnpm ?? 'none'}.`,
    );
  }
  const expectedCf = String(rootPackage?.devDependencies?.cf ?? '').replace(/^[~^]/, '');
  const cf = constant('BASE_CF_CLI_VERSION');
  if (expectedCf && cf !== expectedCf) {
    errors.push(
      `The account runtime base setup must install cf ${expectedCf} (package.json); it pins ${cf ?? 'none'}.`,
    );
  }
  if (!/^const BASE_NODE_SHA256 = '[a-f0-9]{64}';$/m.test(baseSource)) {
    errors.push("The account runtime base setup must check Node's tarball against a SHA-256.");
  }
  return errors;
}

/** The generated template's deployment policy must match what the control plane publishes. */
export function findDeploymentRuntimePolicyErrors(templatePolicy, runtimePolicySource) {
  const runtimePolicy = {
    compatibilityDate: /export const DEPLOYMENT_COMPATIBILITY_DATE = '([^']+)'/.exec(runtimePolicySource)?.[1],
    logsHeadSamplingRate: Number(/logs: \{[^}]*head_sampling_rate: ([0-9.]+)/.exec(runtimePolicySource)?.[1]),
    tracesHeadSamplingRate: Number(/traces: \{[^}]*head_sampling_rate: ([0-9.]+)/.exec(runtimePolicySource)?.[1]),
    assetsRunWorkerFirst: normalizedStringList(
      /export const DEPLOYMENT_ASSETS_RUN_WORKER_FIRST = (\[[^\]]*\])/.exec(runtimePolicySource)?.[1],
    ),
  };
  return Object.entries(templatePolicy).flatMap(([name, value]) =>
    runtimePolicy[name] === value
      ? []
      : [
          `deployment ${name} ${JSON.stringify(runtimePolicy[name])} must match the generated template's ${JSON.stringify(value)}.`,
        ],
  );
}

function normalizedStringList(source) {
  try {
    return JSON.stringify(JSON.parse(source.replaceAll("'", '"')));
  } catch {
    return undefined;
  }
}

function verifyPackage(errors, pkg, label, requiredPackages, toolchain) {
  errors.push(...findMissingDependencies(pkg, label, requiredPackages), ...findRuntimePinErrors(pkg, label, toolchain));
}

export function findInternalPackageMetadataErrors(pkg, label) {
  return pkg?.private === true ? [] : [`${label} must set private to true so it cannot be published accidentally.`];
}

export function findRootWorkspacePolicyErrors(workspace) {
  const errors = [];
  for (const packagePath of ['account-runtime', 'template']) {
    if (!new RegExp(`- ['"]?${packagePath}['"]?`).test(workspace)) {
      errors.push(`pnpm-workspace.yaml must include ${packagePath}.`);
    }
  }
  errors.push(...findBuildApprovalErrors(workspace, 'pnpm-workspace.yaml'));
  if (/set this to true or false/i.test(workspace)) {
    errors.push('pnpm-workspace.yaml must not contain unresolved build-approval placeholders.');
  }
  return errors;
}

function verifyWorkspace(errors) {
  const workspace = readFileSync(resolve(rootDir, 'pnpm-workspace.yaml'), 'utf8');
  errors.push(...findRootWorkspacePolicyErrors(workspace));
}

export function verifyStackAlignment() {
  const errors = [];
  const rootPackage = readJson('package.json');
  const accountRuntimePackage = readJson('account-runtime/package.json');
  const templatePackage = readJson('template/package.json');

  verifyPackage(errors, rootPackage, 'package.json', rootRequiredPackages, CONTROL_PLANE_TOOLCHAIN);
  verifyPackage(errors, templatePackage, 'template/package.json', APP_REQUIRED_PACKAGES, GENERATED_APP_TOOLCHAIN);
  errors.push(
    ...findInternalPackageMetadataErrors(rootPackage, 'package.json'),
    ...findInternalPackageMetadataErrors(accountRuntimePackage, 'account-runtime/package.json'),
    ...findInternalPackageMetadataErrors(templatePackage, 'template/package.json'),
    ...findPackageVersionAlignmentErrors(
      compilerView(rootPackage),
      compilerView(templatePackage),
      'template/package.json',
      SHARED_APP_PACKAGES,
    ),
    ...findForbiddenFiles(forbiddenLockfiles),
    ...findMissingPaths(rootDir, requiredPaths),
    ...findAccountBasePinErrors({
      baseSource: readFileSync(resolve(rootDir, 'account-runtime/src/base-container.ts'), 'utf8'),
      nvmrc: readFileSync(resolve(rootDir, '.nvmrc'), 'utf8'),
      rootPackage,
    }),
  );

  if (rootPackage.license !== 'Apache-2.0') {
    errors.push('package.json must declare Apache-2.0 licensing.');
  }

  verifyWorkspace(errors);
  errors.push(...verifyD1MigrationSafety(rootDir));
  errors.push(
    ...findDeploymentRuntimePolicyErrors(
      {
        compatibilityDate: CF_COMPATIBILITY_DATE,
        logsHeadSamplingRate: CF_LOGS_HEAD_SAMPLING_RATE,
        tracesHeadSamplingRate: CF_TRACES_HEAD_SAMPLING_RATE,
        assetsRunWorkerFirst: JSON.stringify(WEB_APP_RUN_WORKER_FIRST),
      },
      readFileSync(resolve(rootDir, 'app/lib/.server/cloudflare/deployment-runtime-policy.ts'), 'utf8'),
    ),
  );

  const sourceFiles = collectSourceEntries(rootDir, [
    'app',
    'account-runtime/src',
    'template/src',
    'vite.config.ts',
    'template/vite.config.ts',
  ]).filter((path) => !path.endsWith('/app/generated/account-runtime.generated.ts'));
  errors.push(...findBuildTimeEnvAccess(sourceFiles));
  errors.push(
    ...findDynamicScriptLoading(
      sourceFiles.filter(
        (path) =>
          path.startsWith(resolve(rootDir, 'app') + '/') &&
          !path.endsWith('.generated.ts') &&
          !path.endsWith('.vendored.ts') &&
          !/\.(?:test|spec)\.tsx?$/.test(path),
      ),
    ),
  );

  return errors;
}

runVerifierIfMain(import.meta.url, verifyStackAlignment);

function compilerView(pkg) {
  const compiler = pkg.devDependencies?.['@typescript/native'];
  if (!compiler) {
    return pkg;
  }
  return {
    ...pkg,
    devDependencies: { ...pkg.devDependencies, typescript: compiler.replace(/^npm:typescript@/, '') },
  };
}
