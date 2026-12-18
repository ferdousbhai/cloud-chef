import { describe, expect, it } from 'vitest';
import {
  computeWarmDepsCacheKey,
  DEPS_CACHE_DIR,
  endBuildPhase,
  restoreWarmDepsCommand,
  stashWarmDepsCommand,
  WORK_DIR,
} from './project-builder-scripts';

describe('warm builder container dependency caching', () => {
  it('computes identical cache keys when only app source files change and invalidates when lockfiles change', async () => {
    const pkg = JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' } });
    const key1 = await computeWarmDepsCacheKey({
      files: [
        { path: 'package.json', oid: '1'.repeat(40) },
        { path: 'package-lock.json', oid: '2'.repeat(40) },
        { path: 'src/App.tsx', oid: 'a'.repeat(40) },
      ],
      packageManager: 'npm',
      install: 'npm ci',
      packageJsonText: pkg,
    });
    const key2 = await computeWarmDepsCacheKey({
      files: [
        { path: 'package.json', oid: '1'.repeat(40) },
        { path: 'package-lock.json', oid: '2'.repeat(40) },
        { path: 'src/App.tsx', oid: 'b'.repeat(40) },
      ],
      packageManager: 'npm',
      install: 'npm ci',
      packageJsonText: pkg,
    });
    const keyAfterLockChange = await computeWarmDepsCacheKey({
      files: [
        { path: 'package.json', oid: '1'.repeat(40) },
        { path: 'package-lock.json', oid: '3'.repeat(40) },
        { path: 'src/App.tsx', oid: 'b'.repeat(40) },
      ],
      packageManager: 'npm',
      install: 'npm ci',
      packageJsonText: pkg,
    });

    expect(key1).toMatch(/^[0-9a-f]{64}$/);
    expect(key2).toBe(key1);
    expect(keyAfterLockChange).not.toBe(key1);
  });

  it('disables warm node_modules caching for workspace or local file dependencies', async () => {
    const workspaceKey = await computeWarmDepsCacheKey({
      files: [{ path: 'package.json', oid: '1'.repeat(40) }],
      packageManager: 'pnpm',
      install: 'pnpm install',
      packageJsonText: '{"name":"mono","workspaces":["packages/*"]}',
    });
    const fileDepKey = await computeWarmDepsCacheKey({
      files: [{ path: 'package.json', oid: '1'.repeat(40) }],
      packageManager: 'npm',
      install: 'npm install',
      packageJsonText: '{"name":"app","dependencies":{"local":"file:../local"}}',
    });
    expect(workspaceKey).toBeNull();
    expect(fileDepKey).toBeNull();
  });

  it('emits safe stash/restore scripts and skips unnecessary sleep when build user exits cleanly', () => {
    const validKey = 'a'.repeat(64);
    expect(restoreWarmDepsCommand('not-a-sha')).toBe('echo miss');
    expect(stashWarmDepsCommand('not-a-sha')).toBe('true');

    const restore = restoreWarmDepsCommand(validKey);
    expect(restore).toContain(`mv ${DEPS_CACHE_DIR}/node_modules ${WORK_DIR}/node_modules`);
    expect(restore).toContain(`rm -f ${DEPS_CACHE_DIR}/key`);

    const stash = stashWarmDepsCommand(validKey);
    expect(stash).toContain(`mv ${WORK_DIR}/node_modules ${DEPS_CACHE_DIR}/node_modules`);

    const endPhase = endBuildPhase();
    expect(endPhase).toContain('then sleep 1; fi');
  });
});
