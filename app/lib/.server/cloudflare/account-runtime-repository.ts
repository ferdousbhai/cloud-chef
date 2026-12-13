export type AccountRuntime = {
  connectionId: string;
  connectionGeneration: number;
  workerName: string;
  endpoint: string;
  runtimeVersion: string;
  imageDigest: string;
  protocolVersion: number;
};

type AccountRuntimeRow = {
  connection_id: string;
  connection_generation: number;
  worker_name: string;
  endpoint: string;
  runtime_version: string;
  image_digest: string;
  protocol_version: number;
};

const COLUMNS =
  'connection_id, connection_generation, worker_name, endpoint, runtime_version, image_digest, protocol_version';

export async function findAccountRuntime(db: D1Database, connectionId: string): Promise<AccountRuntime | null> {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM account_runtimes WHERE connection_id = ? AND status = 'ready'`)
    .bind(connectionId)
    .first<AccountRuntimeRow>();
  return row
    ? {
        connectionId: row.connection_id,
        connectionGeneration: row.connection_generation,
        workerName: row.worker_name,
        endpoint: row.endpoint,
        runtimeVersion: row.runtime_version,
        imageDigest: row.image_digest,
        protocolVersion: row.protocol_version,
      }
    : null;
}

export async function upsertAccountRuntime(args: {
  db: D1Database;
  connectionId: string;
  connectionGeneration: number;
  workerName: string;
  endpoint: string;
  runtimeVersion: string;
  imageDigest: string;
  protocolVersion: number;
}): Promise<void> {
  const now = Date.now();
  await args.db
    .prepare(
      `INSERT INTO account_runtimes (
         connection_id, connection_generation, worker_name, endpoint,
         runtime_version, image_digest, protocol_version, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?)
       ON CONFLICT(connection_id) DO UPDATE SET
         connection_generation = excluded.connection_generation,
         worker_name = excluded.worker_name,
         endpoint = excluded.endpoint,
         runtime_version = excluded.runtime_version,
         image_digest = excluded.image_digest,
         protocol_version = excluded.protocol_version,
         status = 'ready',
         updated_at = excluded.updated_at`,
    )
    .bind(
      args.connectionId,
      args.connectionGeneration,
      args.workerName,
      args.endpoint,
      args.runtimeVersion,
      args.imageDigest,
      args.protocolVersion,
      now,
      now,
    )
    .run();
}

export async function deleteAccountRuntimeRecord(db: D1Database, connectionId: string): Promise<void> {
  await db.prepare('DELETE FROM account_runtimes WHERE connection_id = ?').bind(connectionId).run();
}

export type AccountRuntimeCandidate = {
  connectionId: string;
  connectionGeneration: number;
  hasRuntime: boolean;
};

/**
 * Active Cloudflare connections that either lack an account runtime or whose ready runtime is behind
 * the current build, container image/policy, or connection generation.
 */
export async function listConnectionsNeedingAccountRuntime(
  db: D1Database,
  args: { runtimeVersion: string; imageDigest: string },
): Promise<AccountRuntimeCandidate[]> {
  // Only provision/upgrade canonical host connections (or accounts without a shared platform runtime yet),
  // never spawning redundant per-user runtime Workers for managed user spaces that share the platform runtime.
  const { results } = await db
    .prepare(
      `SELECT connections.id AS connection_id,
              connections.connection_generation,
              runtimes.connection_id IS NOT NULL AS has_runtime
       FROM cloudflare_connections AS connections
       LEFT JOIN account_runtimes AS runtimes ON runtimes.connection_id = connections.id
       WHERE connections.status = 'active'
         AND (
           runtimes.connection_id IS NOT NULL
           OR NOT EXISTS (
             SELECT 1
             FROM account_runtimes AS shared_runtimes
             JOIN cloudflare_connections AS shared_connections ON shared_connections.id = shared_runtimes.connection_id
             WHERE shared_connections.account_id = connections.account_id
               AND shared_connections.status = 'active'
               AND shared_runtimes.status = 'ready'
           )
         )
         AND (
           runtimes.connection_id IS NULL
           OR runtimes.status <> 'ready'
           OR runtimes.connection_generation <> connections.connection_generation
           OR runtimes.runtime_version <> ?
           OR runtimes.image_digest <> ?
         )
       ORDER BY has_runtime ASC, connections.updated_at DESC, connections.id`,
    )
    .bind(args.runtimeVersion, args.imageDigest)
    .all<{ connection_id: string; connection_generation: number; has_runtime: number }>();
  return results.map((row) => ({
    connectionId: row.connection_id,
    connectionGeneration: row.connection_generation,
    hasRuntime: row.has_runtime === 1,
  }));
}
