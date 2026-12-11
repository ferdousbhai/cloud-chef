import { z } from 'zod';

const stringSchema = z.string();
const recordSchema = z.record(z.string(), z.unknown());

const dependencySections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/** The control plane builds on Workers Builds with the pinned Node 26. */
export const CONTROL_PLANE_TOOLCHAIN = {
  nodeEngine: '>=26.0.0',
  nodeTypesMajor: 26,
};
const REQUIRED_PNPM_VERSION = '12.28.0';

/** Toolchain packages the control plane keeps aligned. */
export const SHARED_APP_PACKAGES = ['typescript', 'vite'];

export function dependencyNames(pkg) {
  return new Set(
    dependencySections.flatMap((section) => {
      const parsed = recordSchema.safeParse(pkg?.[section]);
      return parsed.success ? Object.keys(parsed.data) : [];
    }),
  );
}

export function packageDependencyVersion(pkg, name) {
  for (const section of dependencySections) {
    const parsed = stringSchema.safeParse(pkg?.[section]?.[name]);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}

export function findMissingDependencies(pkg, label, requiredPackages) {
  const names = dependencyNames(pkg);
  return requiredPackages
    .filter((name) => !names.has(name))
    .map((name) => `${label} must include ${name} for the TanStack Start + Cloudflare stack.`);
}

export function findPackageVersionAlignmentErrors(referencePkg, pkg, label, packageNames) {
  return packageNames.flatMap((name) => {
    const expected = packageDependencyVersion(referencePkg, name);
    const actual = packageDependencyVersion(pkg, name);
    return expected && actual && actual !== expected
      ? [`${label} must align ${name} with package.json ${expected}; found ${actual}.`]
      : [];
  });
}

export function findRuntimePinErrors(pkg, label, toolchain) {
  const errors = [];
  if (pkg?.engines?.node !== toolchain.nodeEngine) {
    errors.push(`${label} must set engines.node to ${toolchain.nodeEngine}.`);
  }
  if (pkg?.packageManager !== `pnpm@${REQUIRED_PNPM_VERSION}`) {
    errors.push(`${label} must pin packageManager to pnpm@${REQUIRED_PNPM_VERSION}.`);
  }
  if (!pkg?.devDependencies?.['@types/node']?.startsWith(`^${toolchain.nodeTypesMajor}.`)) {
    errors.push(
      `${label} must use @types/node ^${toolchain.nodeTypesMajor}.x for the Node ${toolchain.nodeTypesMajor} toolchain.`,
    );
  }
  return errors;
}
