import { DurableObject } from 'cloudflare:workers';
import {
  BASE_SETUP_CLAIM_LEASE_MS,
  BASE_SNAPSHOT_USABLE_MS,
  type BaseSnapshotRecord,
  type BaseSnapshotStorage,
} from './base-container';
import { first } from './sql-rows';

/**
 * Maximum time an un-cleared builder activity row counts as busy. Build steps are individually
 * bounded to 12 minutes, so 20 minutes covers a full step plus margin without stalling upgrades.
 */
export const ACCOUNT_BUILD_BUSY_LEASE_MS = 20 * 60_000;

/** Brief quiet period after a build step ends before an upgrade claims the window. */
export const ACCOUNT_BUILD_QUIET_PERIOD_MS = 15_000;

/** How long a claimed or renewed upgrade window holds new builds back. */
export const ACCOUNT_UPGRADE_WINDOW_MS = 5 * 60_000;

export type UpgradeWindowClaim = { granted: true } | { granted: false; busy: number };
export type UpgradeWindowHold = { held: true } | { held: false; busy: number };
export type OpenUpgradeWindow = { targetVersion: string; expiresAt: number };

export type CoordinatorSql = {
  exec<Row extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlStorageValue[]
  ): Iterable<Row> & { readonly rowsWritten: number };
};

/**
 * Pure SQLite coordinator logic for a connected Cloudflare account's single runtime:
 * - `base_container_snapshots`: shared handle for the builder container base snapshot
 * - `runtime_activity`: active ProjectBuilder steps
 * - `runtime_upgrade_window`: short lock so redeploys never interrupt an active build
 *
 * Lives inside the singleton `AccountCoordinator` Durable Object so connecting Cloudflare
 * provisions zero D1 databases in the user's account.
 */
export class AccountCoordinatorStore {
  constructor(private readonly sql: CoordinatorSql) {
    sql.exec(`CREATE TABLE IF NOT EXISTS base_container_snapshots (
      snapshot_key TEXT PRIMARY KEY,
      snapshot_id TEXT,
      snapshot_size INTEGER,
      taken_at INTEGER,
      refreshed_at INTEGER,
      setup_holder TEXT,
      setup_claimed_at INTEGER
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_activity (
      owner TEXT PRIMARY KEY,
      busy INTEGER NOT NULL CHECK (busy IN (0, 1)),
      updated_at INTEGER NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_upgrade_window (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      target_version TEXT NOT NULL,
      holder TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`);
  }

  findSnapshot(key: string): BaseSnapshotRecord | null {
    const row = first(
      this.sql.exec<{ snapshot_id: string | null; refreshed_at: number | null }>(
        'SELECT snapshot_id, refreshed_at FROM base_container_snapshots WHERE snapshot_key = ?',
        key,
      ),
    );
    return row ? { snapshotId: row.snapshot_id, refreshedAt: row.refreshed_at } : null;
  }

  claimSnapshot(key: string, holder: string, now: number): boolean {
    const cursor = this.sql.exec(
      `INSERT INTO base_container_snapshots (snapshot_key, setup_holder, setup_claimed_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(snapshot_key) DO UPDATE SET
         setup_holder = excluded.setup_holder,
         setup_claimed_at = excluded.setup_claimed_at
       WHERE (base_container_snapshots.snapshot_id IS NULL OR base_container_snapshots.refreshed_at <= ?4)
         AND (base_container_snapshots.setup_holder IS NULL OR base_container_snapshots.setup_claimed_at <= ?5)`,
      key,
      holder,
      now,
      now - BASE_SNAPSHOT_USABLE_MS,
      now - BASE_SETUP_CLAIM_LEASE_MS,
    );
    return cursor.rowsWritten > 0;
  }

  recordSnapshot(key: string, holder: string, snapshot: { id: string; size: number }, now: number): boolean {
    const cursor = this.sql.exec(
      `UPDATE base_container_snapshots
       SET snapshot_id = ?, snapshot_size = ?, taken_at = ?, refreshed_at = ?, setup_holder = NULL,
           setup_claimed_at = NULL
       WHERE snapshot_key = ? AND setup_holder = ?`,
      snapshot.id,
      snapshot.size,
      now,
      now,
      key,
      holder,
    );
    this.sql.exec('DELETE FROM base_container_snapshots WHERE snapshot_key <> ?', key);
    return cursor.rowsWritten > 0;
  }

  releaseSnapshot(key: string, holder: string): void {
    this.sql.exec(
      `UPDATE base_container_snapshots SET setup_holder = NULL, setup_claimed_at = NULL
       WHERE snapshot_key = ? AND setup_holder = ?`,
      key,
      holder,
    );
  }

  refreshSnapshot(key: string, snapshotId: string, now: number): void {
    this.sql.exec(
      'UPDATE base_container_snapshots SET refreshed_at = ? WHERE snapshot_key = ? AND snapshot_id = ?',
      now,
      key,
      snapshotId,
    );
  }

  discardSnapshot(key: string, snapshotId: string): void {
    this.sql.exec(
      `UPDATE base_container_snapshots SET snapshot_id = NULL, snapshot_size = NULL, refreshed_at = NULL
       WHERE snapshot_key = ? AND snapshot_id = ?`,
      key,
      snapshotId,
    );
  }

  recordActivity(owner: string, busy: boolean, now: number): void {
    this.sql.exec(
      `INSERT INTO runtime_activity (owner, busy, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(owner) DO UPDATE SET busy = excluded.busy, updated_at = excluded.updated_at`,
      owner,
      busy ? 1 : 0,
      now,
    );
  }

  readUpgradeWindow(now: number): OpenUpgradeWindow | null {
    const row = first(
      this.sql.exec<{ target_version: string; expires_at: number }>(
        'SELECT target_version, expires_at FROM runtime_upgrade_window WHERE id = 1 AND expires_at > ?',
        now,
      ),
    );
    return row ? { targetVersion: row.target_version, expiresAt: row.expires_at } : null;
  }

  claimUpgradeWindow(targetVersion: string, holder: string, now: number): UpgradeWindowClaim {
    const busySince = now - ACCOUNT_BUILD_BUSY_LEASE_MS;
    const quietSince = now - ACCOUNT_BUILD_QUIET_PERIOD_MS;
    this.sql.exec(
      `DELETE FROM runtime_activity
       WHERE (busy = 1 AND updated_at <= ?) OR (busy = 0 AND updated_at <= ?)`,
      busySince,
      quietSince,
    );
    const active =
      first(
        this.sql.exec<{ busy: number }>(
          `SELECT COUNT(*) AS busy FROM runtime_activity
           WHERE (busy = 1 AND updated_at > ?) OR (busy = 0 AND updated_at > ?)`,
          busySince,
          quietSince,
        ),
      )?.busy ?? 0;
    const existing = first(
      this.sql.exec<{ holder: string }>(
        'SELECT holder FROM runtime_upgrade_window WHERE id = 1 AND expires_at > ?',
        now,
      ),
    );
    if (existing && existing.holder !== holder) {
      return { granted: false, busy: active };
    }
    if (!existing && active > 0) {
      return { granted: false, busy: active };
    }
    this.sql.exec(
      `INSERT INTO runtime_upgrade_window (id, target_version, holder, expires_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         target_version = excluded.target_version,
         holder = excluded.holder,
         expires_at = excluded.expires_at`,
      targetVersion,
      holder,
      now + ACCOUNT_UPGRADE_WINDOW_MS,
    );
    return { granted: true };
  }

  holdUpgradeWindow(targetVersion: string, holder: string, now: number): UpgradeWindowHold {
    const busySince = now - ACCOUNT_BUILD_BUSY_LEASE_MS;
    const existing = first(
      this.sql.exec<{ holder: string }>(
        'SELECT holder FROM runtime_upgrade_window WHERE id = 1 AND expires_at > ?',
        now,
      ),
    );
    const active =
      first(
        this.sql.exec<{ busy: number }>(
          'SELECT COUNT(*) AS busy FROM runtime_activity WHERE busy = 1 AND updated_at > ?',
          busySince,
        ),
      )?.busy ?? 0;
    if (existing && existing.holder !== holder) {
      return { held: false, busy: active };
    }
    if (!existing && active > 0) {
      return { held: false, busy: active };
    }
    this.sql.exec(
      `INSERT INTO runtime_upgrade_window (id, target_version, holder, expires_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         target_version = excluded.target_version,
         holder = excluded.holder,
         expires_at = excluded.expires_at`,
      targetVersion,
      holder,
      now + ACCOUNT_UPGRADE_WINDOW_MS,
    );
    return { held: true };
  }

  releaseUpgradeWindow(targetVersion: string, holder: string): void {
    this.sql.exec(
      'DELETE FROM runtime_upgrade_window WHERE id = 1 AND target_version = ? AND holder = ?',
      targetVersion,
      holder,
    );
  }
}

export const ACCOUNT_COORDINATOR_SINGLETON_NAME = 'singleton';

type CoordinatorEnv = { readonly CLOUDFLARE_ACCOUNT_ID?: string };

/** Singleton Durable Object storing base snapshot handles and build/upgrade coordination in DO SQLite. */
export class AccountCoordinator extends DurableObject<CoordinatorEnv> {
  private readonly store: AccountCoordinatorStore;

  constructor(ctx: DurableObjectState<{}>, env: CoordinatorEnv) {
    super(ctx, env);
    this.store = new AccountCoordinatorStore(ctx.storage.sql);
  }

  ping(): boolean {
    first(this.ctx.storage.sql.exec<{ one: number }>('SELECT 1 AS one'));
    return true;
  }

  findSnapshot(key: string): BaseSnapshotRecord | null {
    return this.store.findSnapshot(key);
  }

  claimSnapshot(key: string, holder: string, now: number): boolean {
    return this.store.claimSnapshot(key, holder, now);
  }

  recordSnapshot(key: string, holder: string, snapshot: { id: string; size: number }, now: number): boolean {
    return this.store.recordSnapshot(key, holder, snapshot, now);
  }

  releaseSnapshot(key: string, holder: string): void {
    this.store.releaseSnapshot(key, holder);
  }

  refreshSnapshot(key: string, snapshotId: string, now: number): void {
    this.store.refreshSnapshot(key, snapshotId, now);
  }

  discardSnapshot(key: string, snapshotId: string): void {
    this.store.discardSnapshot(key, snapshotId);
  }

  recordActivity(owner: string, busy: boolean, now: number): void {
    this.store.recordActivity(owner, busy, now);
  }

  readUpgradeWindow(now: number): OpenUpgradeWindow | null {
    return this.store.readUpgradeWindow(now);
  }

  claimUpgradeWindow(targetVersion: string, holder: string, now: number): UpgradeWindowClaim {
    return this.store.claimUpgradeWindow(targetVersion, holder, now);
  }

  holdUpgradeWindow(targetVersion: string, holder: string, now: number): UpgradeWindowHold {
    return this.store.holdUpgradeWindow(targetVersion, holder, now);
  }

  releaseUpgradeWindow(targetVersion: string, holder: string): void {
    this.store.releaseUpgradeWindow(targetVersion, holder);
  }
}

/** Adapts `AccountCoordinator` DO RPC methods to the `BaseSnapshotStorage` interface. */
export function coordinatorSnapshotStore(coordinator: DurableObjectStub<AccountCoordinator>): BaseSnapshotStorage {
  return {
    findSnapshot: (key) => coordinator.findSnapshot(key),
    claimSnapshot: (key, holder, now) => coordinator.claimSnapshot(key, holder, now),
    recordSnapshot: (key, holder, snapshot, now) => coordinator.recordSnapshot(key, holder, snapshot, now),
    releaseSnapshot: (key, holder) => coordinator.releaseSnapshot(key, holder),
    refreshSnapshot: (key, snapshotId, now) => coordinator.refreshSnapshot(key, snapshotId, now),
    discardSnapshot: (key, snapshotId) => coordinator.discardSnapshot(key, snapshotId),
  };
}
