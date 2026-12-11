import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SHARED_APP_PACKAGES,
  CONTROL_PLANE_TOOLCHAIN,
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
} from './lib/project-policy.mjs';
import { runVerifierIfMain } from './run-verifier.mjs';
import { verifyD1MigrationSafety } from './verify-d1-migrations.mjs';

export {
  CONTROL_PLANE_TOOLCHAIN,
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

function verifyPackage(errors, pkg, label, requiredPackages, toolchain) {
  errors.push(...findMissingDependencies(pkg, label, requiredPackages), ...findRuntimePinErrors(pkg, label, toolchain));
}

export function findInternalPackageMetadataErrors(pkg, label) {
  return pkg?.private === true ? [] : [`${label} must set private to true so it cannot be published accidentally.`];
}

export function findRootWorkspacePolicyErrors(workspace) {
  const errors = [];
  for (const packagePath of ['account-runtime']) {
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

  verifyPackage(errors, rootPackage, 'package.json', rootRequiredPackages, CONTROL_PLANE_TOOLCHAIN);
  errors.push(
    ...findInternalPackageMetadataErrors(rootPackage, 'package.json'),
    ...findInternalPackageMetadataErrors(accountRuntimePackage, 'account-runtime/package.json'),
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

  const sourceFiles = collectSourceEntries(rootDir, ['app', 'account-runtime/src', 'vite.config.ts']).filter(
    (path) => !path.endsWith('/app/generated/account-runtime.generated.ts'),
  );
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
