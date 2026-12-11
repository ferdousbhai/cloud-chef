import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_BUILD_BUSY_LEASE_MS,
  ACCOUNT_BUILD_QUIET_PERIOD_MS,
  ACCOUNT_UPGRADE_WINDOW_MS,
  AccountCoordinatorStore,
  type CoordinatorSql,
} from './account-coordinator';
import { BASE_SETUP_CLAIM_LEASE_MS, BASE_SNAPSHOT_USABLE_MS } from './base-container';

/** Minimal adapter from Node's built-in SQLite to the Durable Object SqlStorage `exec` contract. */
function sqliteAdapter(): CoordinatorSql {
  const db = new DatabaseSync(':memory:');
  const normalize = (bindings: readonly SqlStorageValue[]) =>
    bindings.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value));
  return {
    exec<Row extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]) {
      const trimmed = query.trim().toUpperCase();
      const statement = db.prepare(query);
      const inputs = normalize(bindings);
      if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA')) {
        // SAFETY: node:sqlite returns plain column-keyed row objects matching the caller's SELECT shape.
        const rows = statement.all(...inputs) as Row[];
        return {
          rowsWritten: 0,
          [Symbol.iterator]() {
            return rows[Symbol.iterator]();
          },
        };
      }
      const result = statement.run(...inputs);
      const changes = Number(result.changes);
      const empty: Row[] = [];
      return {
        rowsWritten: changes,
        [Symbol.iterator]() {
          return empty[Symbol.iterator]();
        },
      };
    },
  };
}

describe('AccountCoordinatorStore', () => {
  it('coordinates base snapshot claim, record, refresh, expiry, and discard', () => {
    const store = new AccountCoordinatorStore(sqliteAdapter());
    const t0 = 1_700_000_000_000;

    expect(store.findSnapshot('k1')).toBeNull();
    expect(store.claimSnapshot('k1', 'holder-a', t0)).toBe(true);
    // Competing holder cannot steal an active claim.
    expect(store.claimSnapshot('k1', 'holder-b', t0 + 1_000)).toBe(false);
    // Once lease expires, holder-b can claim.
    expect(store.claimSnapshot('k1', 'holder-b', t0 + BASE_SETUP_CLAIM_LEASE_MS + 1)).toBe(true);
    // Recording by stale holder fails; recording by current holder succeeds.
    expect(
      store.recordSnapshot('k1', 'holder-a', { id: 'snap-a', size: 100 }, t0 + BASE_SETUP_CLAIM_LEASE_MS + 2),
    ).toBe(false);
    expect(
      store.recordSnapshot('k1', 'holder-b', { id: 'snap-b', size: 200 }, t0 + BASE_SETUP_CLAIM_LEASE_MS + 2),
    ).toBe(true);
    expect(store.findSnapshot('k1')).toEqual({ snapshotId: 'snap-b', refreshedAt: t0 + BASE_SETUP_CLAIM_LEASE_MS + 2 });

    // Usable snapshot blocks new claims until expired or discarded.
    expect(store.claimSnapshot('k1', 'holder-c', t0 + BASE_SETUP_CLAIM_LEASE_MS + 5_000)).toBe(false);
    const refreshedAt = t0 + BASE_SETUP_CLAIM_LEASE_MS + 10_000;
    store.refreshSnapshot('k1', 'snap-b', refreshedAt);
    expect(store.findSnapshot('k1')?.refreshedAt).toBe(refreshedAt);
    expect(store.claimSnapshot('k1', 'holder-c', refreshedAt + BASE_SNAPSHOT_USABLE_MS + 1)).toBe(true);

    // Discard clears snapshot handle.
    store.discardSnapshot('k1', 'snap-b');
    expect(store.findSnapshot('k1')).toEqual({ snapshotId: null, refreshedAt: null });
  });

  it('blocks upgrade window while a build is active and grants it after quiet period', () => {
    const store = new AccountCoordinatorStore(sqliteAdapter());
    const t0 = 1_700_000_000_000;
    const version = 'a'.repeat(64);

    store.recordActivity('builder-1', true, t0);
    expect(store.claimUpgradeWindow(version, 'wf-1', t0 + 5_000)).toEqual({ granted: false, busy: 1 });

    // Clearing busy enters brief quiet period.
    store.recordActivity('builder-1', false, t0 + 10_000);
    expect(store.claimUpgradeWindow(version, 'wf-1', t0 + 15_000)).toEqual({ granted: false, busy: 1 });

    // After quiet period, claim succeeds.
    const grantedAt = t0 + 10_000 + ACCOUNT_BUILD_QUIET_PERIOD_MS + 1;
    expect(store.claimUpgradeWindow(version, 'wf-1', grantedAt)).toEqual({ granted: true });
    expect(store.readUpgradeWindow(grantedAt)).toEqual({
      targetVersion: version,
      expiresAt: grantedAt + ACCOUNT_UPGRADE_WINDOW_MS,
    });

    // Competing workflow cannot steal an open window; holder can renew.
    expect(store.claimUpgradeWindow(version, 'wf-2', grantedAt + 1_000)).toEqual({ granted: false, busy: 0 });
    expect(store.holdUpgradeWindow(version, 'wf-1', grantedAt + 2_000)).toEqual({ held: true });
    expect(store.holdUpgradeWindow(version, 'wf-2', grantedAt + 2_000)).toEqual({ held: false, busy: 0 });

    // Releasing by wrong holder leaves it open; holder releases it.
    store.releaseUpgradeWindow(version, 'wf-2');
    expect(store.readUpgradeWindow(grantedAt + 3_000)).not.toBeNull();
    store.releaseUpgradeWindow(version, 'wf-1');
    expect(store.readUpgradeWindow(grantedAt + 3_000)).toBeNull();

    // Abandoned busy build expires after ACCOUNT_BUILD_BUSY_LEASE_MS.
    store.recordActivity('builder-2', true, grantedAt + 5_000);
    expect(store.claimUpgradeWindow(version, 'wf-3', grantedAt + 5_000 + ACCOUNT_BUILD_BUSY_LEASE_MS + 1)).toEqual({
      granted: true,
    });
  });
});
