import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLOUDFLARE_COMPUTER_VERSION,
  GENERATED_PROJECT_PNPM_VERSION,
  COMPUTER_EXEC_APPLICATION_POLICY,
  computerSyncUnconfirmedToolResult,
  workspaceOperationConflict,
  workspaceOperationConflictMessage,
} from './cloudflare-computer.js';

/**
 * Post-image of patches/@cloudflare__computer@0.11.5.patch. Patching a preview
 * dependency's published bundle silently stops applying when upstream reflows
 * the region, so the reviewed bytes are pinned here as well.
 */
const PATCHED_PROBE_BATCH_REGION = [
  '\tfor (const b of bytes) out += b.toString(16).padStart(2, "0");',
  '\treturn out;',
  '}',
  'const PROBE_BATCH = 64;',
  'function hasObjects(db, hashes) {',
  '\tif (hashes.length === 0) return [];',
  '\tconst present = /* @__PURE__ */ new Set();',
].join('\n');

/**
 * Computer's own writeFileSync opens a transaction inside the one applyAtomicWorkspaceChanges opens. Up to 0.8.0
 * Computer served that nested case with raw SAVEPOINT SQL, which a Durable Object rejects, so CloudChef patched it
 * out. From 0.11.3 Computer hands a nested transaction to the storage's own transactionSync, which a Durable Object
 * nests itself, and keeps SAVEPOINT only for storage without one. These are the upstream bytes that make the patch
 * unnecessary, pinned so a release that goes back fails here.
 */
const NESTED_TRANSACTION_DELEGATION = [
  '\t\t\tif (this.#txDepth > 0 && storage.transactionSync === void 0) {',
  '\t\t\t\tconst sp = `_t${this.#txDepth}`;',
  '\t\t\t\tthis.sql.exec(`SAVEPOINT ${sp}`);',
].join('\n');
const NESTED_TRANSACTION_STORAGE_CALL =
  '\t\t\t\tif (storage.transactionSync !== void 0) return storage.transactionSync(run);';

describe('Cloudflare Computer preview contract', () => {
  it('recognizes both thrown and official wrapped pending-sync failures', () => {
    const message = '[workspace_sync_pending] Computer synchronization is pending.';
    expect(computerSyncUnconfirmedToolResult(new Error(message))).toMatchObject({
      status: 'pending',
      acknowledgement: 'pending',
    });
    expect(computerSyncUnconfirmedToolResult({ error: message })).toMatchObject({
      code: 'workspace_sync_pending',
      error: message,
    });
    expect(computerSyncUnconfirmedToolResult({ error: 'ordinary failure' })).toBeNull();
  });

  it('carries the operation-lane conflict code and retry budget across Workers RPC', () => {
    const message = workspaceOperationConflictMessage({ activeKind: 'validate', retryAfterMs: 90_000 });
    expect(message).toBe('[workspace_operation_conflict] validate is running; retry after 90000ms.');
    expect(workspaceOperationConflict(new Error(message))).toEqual({ activeKind: 'validate', retryAfterMs: 90_000 });
    expect(workspaceOperationConflict(new Error('ordinary failure'))).toBeNull();
    expect(
      workspaceOperationConflict(
        new Error(workspaceOperationConflictMessage({ activeKind: 'stateful operation', retryAfterMs: 1_000 })),
      ),
    ).toEqual({ activeKind: 'stateful operation', retryAfterMs: 1_000 });
  });

  it('pins the reviewed preview package without a release-age exception', () => {
    const rootPackage = jsonFile<{ dependencies?: Record<string, string>; packageManager?: string }>('../package.json');
    const installedPackage = jsonFile<{ version?: string }>('../node_modules/@cloudflare/computer/package.json');
    const workspaceConfig = textFile('../pnpm-workspace.yaml');

    expect(rootPackage.dependencies?.['@cloudflare/computer']).toBe(CLOUDFLARE_COMPUTER_VERSION);
    expect(rootPackage.packageManager).toBe(`pnpm@${GENERATED_PROJECT_PNPM_VERSION}`);
    expect(installedPackage.version).toBe(CLOUDFLARE_COMPUTER_VERSION);
    // The only release-age exemptions are the reviewed cf toolchain packages, never Computer.
    expect(workspaceConfig).not.toMatch(/^\s*-\s*['"]?@cloudflare\/computer/m);
  });

  it('canaries the reviewed SQL probe patch against the published bundle', () => {
    const workspaceConfig = textFile('../pnpm-workspace.yaml');
    const bundle = textFile('../node_modules/@cloudflare/computer/dist/index.js');

    expect(workspaceConfig).toContain(
      `'@cloudflare/computer@${CLOUDFLARE_COMPUTER_VERSION}': patches/@cloudflare__computer@${CLOUDFLARE_COMPUTER_VERSION}.patch`,
    );
    expect(bundle).toContain(PATCHED_PROBE_BATCH_REGION);
    expect(bundle).not.toContain('const PROBE_BATCH = 256;');
  });

  it('canaries that a nested transaction goes to the Durable Object storage, not to raw SAVEPOINT', () => {
    const bundle = textFile('../node_modules/@cloudflare/computer/dist/index.js');

    expect(bundle).toContain(NESTED_TRANSACTION_DELEGATION);
    expect(bundle).toContain(NESTED_TRANSACTION_STORAGE_CALL);
    expect(bundle.split('this.sql.exec(`SAVEPOINT ${sp}`);')).toHaveLength(2);
  });

  it('keeps every tool limit reviewed', () => {
    expect(COMPUTER_EXEC_APPLICATION_POLICY).toContain('pnpm add <packages>');
    expect(COMPUTER_EXEC_APPLICATION_POLICY).not.toContain('refused');
  });
});

function jsonFile<T>(path: string): T {
  return JSON.parse(textFile(path)) as T;
}

function textFile(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}
