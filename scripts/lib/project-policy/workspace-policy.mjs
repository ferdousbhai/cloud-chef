import { z } from 'zod';
import { parseYaml } from '../../../tab-build/yaml.ts';
import generatedProjectDependencyPolicy from './generated-project-dependency-policy.json' with { type: 'json' };

const mappingSchema = z.record(z.string(), z.unknown());
const packagesSchema = z.array(z.unknown()).min(1);
const stringSchema = z.string();

const APPROVED_BUILD_DEPENDENCIES = generatedProjectDependencyPolicy.approvedBuildDependencies;
const APPROVED_PNPM_OVERRIDES = new Map(Object.entries(generatedProjectDependencyPolicy.approvedOverrides));
const MAX_PNPM_WORKSPACE_POLICY_BYTES = generatedProjectDependencyPolicy.maximumWorkspacePolicyBytes;
const ALLOWED_PNPM_WORKSPACE_KEYS = new Set(generatedProjectDependencyPolicy.allowedWorkspaceKeys);
const FORBIDDEN_PNPM_WORKSPACE_KEYS = new Set(generatedProjectDependencyPolicy.forbiddenWorkspaceKeys);
const REQUIRED_SETTINGS = ['ignoreWorkspaceRootCheck', 'strictDepBuilds', 'blockExoticSubdeps'];

/** Reads the settings by value: the reader refuses anchors, aliases, tags and repeated keys, so none can hide one. */
export function findBuildApprovalErrors(workspace, label) {
  if (exceedsPolicySizeLimit(workspace)) {
    return [`${label} must not exceed ${MAX_PNPM_WORKSPACE_POLICY_BYTES} UTF-8 bytes.`];
  }
  let documents;
  try {
    documents = parseYaml(workspace);
  } catch (error) {
    return [`${label} must be unambiguous YAML: ${error.message}`];
  }
  const root = documents.length === 1 ? mappingSchema.safeParse(documents[0]) : undefined;
  if (!root?.success) {
    return [`${label} must contain a top-level mapping.`];
  }
  const settings = root.data;
  const errors = [];
  for (const key of Object.keys(settings)) {
    if (FORBIDDEN_PNPM_WORKSPACE_KEYS.has(key)) {
      errors.push(`${label} must not define ${key}.`);
    } else if (!ALLOWED_PNPM_WORKSPACE_KEYS.has(key)) {
      errors.push(`${label} must not define unexpected setting ${key}.`);
    }
  }
  findWorkspacePackageErrors(settings.packages, label, errors);
  for (const key of REQUIRED_SETTINGS) {
    if (settings[key] !== true) {
      errors.push(`${label} must enable ${key}.`);
    }
  }
  if (Object.hasOwn(settings, 'overrides')) {
    findOverrideErrors(settings.overrides, label, errors);
  }
  findAllowedBuildErrors(settings.allowBuilds, label, errors);
  return errors;
}

function findAllowedBuildErrors(allowBuilds, label, errors) {
  const { success, data: configured } = mappingSchema.safeParse(allowBuilds);
  if (!success) {
    errors.push(`${label} allowBuilds must be a mapping.`);
    return;
  }
  for (const [dependency, approved] of Object.entries(configured)) {
    if (approved !== true) {
      errors.push(`${label} allowBuilds.${dependency} must be boolean true.`);
    }
    if (!APPROVED_BUILD_DEPENDENCIES.includes(dependency)) {
      errors.push(`${label} allowBuilds must not approve unexpected package ${dependency}.`);
    }
  }
  for (const dependency of APPROVED_BUILD_DEPENDENCIES) {
    if (!Object.hasOwn(configured, dependency)) {
      errors.push(`${label} allowBuilds must approve ${dependency}.`);
    }
  }
}

function findOverrideErrors(overrides, label, errors) {
  const { success, data: configured } = mappingSchema.safeParse(overrides);
  if (!success) {
    errors.push(`${label} overrides must be a mapping.`);
    return;
  }
  for (const [selector, version] of Object.entries(configured)) {
    if (APPROVED_PNPM_OVERRIDES.get(selector) !== version) {
      errors.push(`${label} overrides must not change unreviewed dependency ${selector}.`);
    }
  }
  for (const [selector, version] of APPROVED_PNPM_OVERRIDES) {
    if (configured[selector] !== version) {
      errors.push(`${label} overrides must pin ${selector} to ${version}.`);
    }
  }
}

function findWorkspacePackageErrors(packages, label, errors) {
  const { success, data: patterns } = packagesSchema.safeParse(packages);
  if (!success) {
    errors.push(`${label} packages must be a non-empty sequence.`);
    return;
  }
  for (const pattern of patterns) {
    if (!stringSchema.safeParse(pattern).success || !isSafeWorkspacePattern(pattern)) {
      errors.push(
        `${label} packages must contain only safe in-tree relative paths or globs; found ${JSON.stringify(pattern)}.`,
      );
    }
  }
}

function isSafeWorkspacePattern(value) {
  if (
    value.length === 0 ||
    value.trim() !== value ||
    Array.from(value).some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)
  ) {
    return false;
  }

  const pattern = value.startsWith('!') ? value.slice(1) : value;
  if (
    pattern.length === 0 ||
    pattern.startsWith('/') ||
    pattern.startsWith('\\') ||
    pattern.startsWith('~') ||
    pattern.includes('\\') ||
    /^[a-z]:/iu.test(pattern) ||
    /^[a-z][a-z\d+.-]*:/iu.test(pattern) ||
    !/^[a-z\d@._*?/-]+$/iu.test(pattern)
  ) {
    return false;
  }

  return pattern.split('/').every((segment) => segment.length > 0 && !segment.includes('..'));
}

function exceedsPolicySizeLimit(content) {
  return (
    content.length > MAX_PNPM_WORKSPACE_POLICY_BYTES ||
    new TextEncoder().encode(content).byteLength > MAX_PNPM_WORKSPACE_POLICY_BYTES
  );
}
