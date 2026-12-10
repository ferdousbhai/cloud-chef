const dependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

/** The control plane builds on Workers Builds with the pinned Node 26. */
export const CONTROL_PLANE_TOOLCHAIN = {
  nodeEngine: ">=26.0.0",
  nodeTypesMajor: 26,
};
/**
 * Generated apps build inside the workspace container, whose base snapshot ships Node 26.14.0,
 * and may also be checked out and built locally. 22.23.0 is the floor of the template's
 * toolchain (cf 1.0.0 requires ^22.23.0 || ^24.22.0 || ^26.12.0). Node types stay on major 22
 * so scripts remain compatible with any Node version satisfying the engine floor.
 */
export const GENERATED_APP_TOOLCHAIN = {
  nodeEngine: ">=22.23.0",
  nodeTypesMajor: 22,
};
export const REQUIRED_PNPM_VERSION = "12.28.0";

/** Toolchain packages the control plane and generated apps share, kept on aligned versions. */
export const SHARED_APP_PACKAGES = ["typescript", "vite"];

/**
 * Every generated project builds and deploys with Vite, the Cloudflare Vite plugin, and the cf CLI,
 * as the control plane does. A web framework is the project's own choice, never required.
 */
export const APP_REQUIRED_PACKAGES = [
  ...SHARED_APP_PACKAGES,
  "@cloudflare/vite-plugin",
  "cf",
];

export function projectType(pkg) {
  return pkg?.cloudchef?.projectType === "worker" ? "worker" : "web_app";
}

export function dependencyNames(pkg) {
  return new Set(
    dependencySections.flatMap((section) => {
      const values = pkg?.[section];
      return values && typeof values === "object" ? Object.keys(values) : [];
    }),
  );
}

export function packageDependencyVersion(pkg, name) {
  for (const section of dependencySections) {
    const version = pkg?.[section]?.[name];
    if (typeof version === "string") {
      return version;
    }
  }
  return undefined;
}

export function findMissingDependencies(pkg, label, requiredPackages) {
  const names = dependencyNames(pkg);
  return requiredPackages
    .filter((name) => !names.has(name))
    .map(
      (name) =>
        `${label} must include ${name} for the TanStack Start + Cloudflare stack.`,
    );
}

export function findPackageVersionAlignmentErrors(
  referencePkg,
  pkg,
  label,
  packageNames,
) {
  return packageNames.flatMap((name) => {
    const expected = packageDependencyVersion(referencePkg, name);
    const actual = packageDependencyVersion(pkg, name);
    return expected && actual && actual !== expected
      ? [
          `${label} must align ${name} with package.json ${expected}; found ${actual}.`,
        ]
      : [];
  });
}

export function findAgentCapabilityDependencyErrors(
  pkg,
  label,
  requiredDependencies,
  enabled,
) {
  if (!enabled) {
    return [];
  }
  return requiredDependencies.flatMap((name) =>
    packageDependencyVersion(pkg, name)
      ? []
      : [`${label} must declare enabled Agent capability dependency ${name}.`],
  );
}

export function findRuntimePinErrors(pkg, label, toolchain) {
  const errors = [];
  if (pkg?.engines?.node !== toolchain.nodeEngine) {
    errors.push(`${label} must set engines.node to ${toolchain.nodeEngine}.`);
  }
  if (pkg?.packageManager !== `pnpm@${REQUIRED_PNPM_VERSION}`) {
    errors.push(
      `${label} must pin packageManager to pnpm@${REQUIRED_PNPM_VERSION}.`,
    );
  }
  if (
    !pkg?.devDependencies?.["@types/node"]?.startsWith(
      `^${toolchain.nodeTypesMajor}.`,
    )
  ) {
    errors.push(
      `${label} must use @types/node ^${toolchain.nodeTypesMajor}.x for the Node ${toolchain.nodeTypesMajor} toolchain.`,
    );
  }
  return errors;
}
