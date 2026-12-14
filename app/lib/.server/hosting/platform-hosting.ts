import { findAccountRuntime, type AccountRuntime } from '~/lib/.server/cloudflare/account-runtime-repository';
import {
  findActiveCloudflareConnection,
  findCloudflareConnectionForPerson,
  type CloudflareConnection,
} from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { ensurePersonalSpace } from '~/lib/cloudflare/data/organizations.server';
import { resolveUserHostingPlan } from './plans';
import type { HostingProviderId, PlatformHostingBackend, PlatformHostingEnv } from './types';

type PlatformBackendRow = {
  id: string;
  provider: HostingProviderId;
  account_id: string;
  host_connection_id: string | null;
  is_default: number;
};

/**
 * Returns the default internal platform hosting backend.
 * Checks `platform_hosting_backends` (`is_default = 1`) first, then `PLATFORM_HOSTING_ACCOUNT_ID`.
 */
export async function findDefaultPlatformBackend(
  db: D1Database,
  env?: PlatformHostingEnv,
): Promise<PlatformHostingBackend | null> {
  try {
    const seeded = await db
      .prepare(
        `SELECT id, provider, account_id, host_connection_id, is_default
         FROM platform_hosting_backends
         WHERE is_default = 1
         LIMIT 1`,
      )
      .first<PlatformBackendRow>();
    if (seeded) {
      return {
        id: seeded.id,
        provider: seeded.provider,
        accountId: seeded.account_id,
        hostConnectionId: seeded.host_connection_id,
        isDefault: seeded.is_default === 1,
      };
    }
  } catch {
    // Table may not exist yet in isolated legacy schema test fixtures.
  }

  const configuredAccountId = env?.PLATFORM_HOSTING_ACCOUNT_ID?.trim();
  if (configuredAccountId) {
    return {
      id: 'cloudflare-default',
      provider: 'cloudflare',
      accountId: configuredAccountId,
      hostConnectionId: null,
      isDefault: true,
    };
  }

  return null;
}

/** Whether `accountId` is backed by a platform-managed hosting backend (whose auth/runtime must never be revoked by user deletion). */
export async function isPlatformHostingAccount(db: D1Database, accountId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT 1 AS found FROM platform_hosting_backends WHERE account_id = ? LIMIT 1')
      .bind(accountId)
      .first<{ found: number }>();
    return row !== null;
  } catch {
    return false;
  }
}

/** Whether `connectionId` is the canonical host connection owning the shared platform runtime Worker. */
export async function isPlatformHostConnection(db: D1Database, connectionId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT 1 AS found FROM platform_hosting_backends WHERE host_connection_id = ? LIMIT 1')
      .bind(connectionId)
      .first<{ found: number }>();
    return row !== null;
  } catch {
    return false;
  }
}

/**
 * Resolves the live runtime record + host connection for a user's managed space.
 * First checks for a runtime directly keyed to `connection.id`, then shares the single platform runtime
 * serving `connection.accountId` so every user starts with zero per-user runtime provisioning delay.
 */
export async function findRuntimeForConnection(
  db: D1Database,
  connection: CloudflareConnection,
): Promise<{ runtime: AccountRuntime; hostConnection: CloudflareConnection } | null> {
  const direct = await findAccountRuntime(db, connection.id).catch(() => null);
  if (direct && direct.connectionGeneration === connection.generation) {
    return { runtime: direct, hostConnection: connection };
  }

  const shared = await db
    .prepare(
      `SELECT runtimes.connection_id
       FROM account_runtimes AS runtimes
       JOIN cloudflare_connections AS connections ON connections.id = runtimes.connection_id
       WHERE connections.account_id = ? AND connections.status = 'active' AND runtimes.status = 'ready'
       ORDER BY runtimes.updated_at DESC
       LIMIT 1`,
    )
    .bind(connection.accountId)
    .first<{ connection_id: string }>()
    .catch(() => null);
  if (!shared) {
    return null;
  }
  const [hostConnection, hostRuntime] = await Promise.all([
    findActiveCloudflareConnection(db, shared.connection_id),
    findAccountRuntime(db, shared.connection_id).catch(() => null),
  ]);
  if (!hostConnection || !hostRuntime || hostRuntime.connectionGeneration !== hostConnection.generation) {
    return null;
  }
  return { runtime: hostRuntime, hostConnection };
}

/**
 * Ensures an eligible signed-in user (operator, invited friend, or active Starter/Pro subscriber) has their own
 * personal space backed by CloudChef's internal managed hosting. Uninvited, unpaid users receive `null`.
 */
export async function ensureManagedUserSpace(
  db: D1Database,
  env: PlatformHostingEnv,
  userId: string,
): Promise<{ orgId: string; connectionId: string } | null> {
  const existing = await findCloudflareConnectionForPerson(db, userId);
  if (existing && existing.status === 'active') {
    return { orgId: existing.orgId, connectionId: existing.id };
  }

  const backend = await findDefaultPlatformBackend(db, env);
  if (!backend) {
    return null;
  }

  const plan = await resolveUserHostingPlan(db, env, userId);
  if (!plan.limits.canHost) {
    return null;
  }

  const orgId = await ensurePersonalSpace(db, userId);
  const now = Date.now();
  const connectionId = crypto.randomUUID();

  await db
    .prepare(
      `INSERT INTO cloudflare_connections (
         id, user_id, org_id, account_id, account_name, status,
         connected_at, created_at, updated_at, connection_generation
       ) VALUES (?1, NULL, ?2, ?3, 'CloudChef', 'active', ?4, ?4, ?4, 1)
       ON CONFLICT(org_id) DO UPDATE SET
         account_id = excluded.account_id,
         account_name = 'CloudChef',
         status = 'active',
         connected_at = COALESCE(cloudflare_connections.connected_at, excluded.connected_at),
         updated_at = excluded.updated_at
       WHERE cloudflare_connections.status <> 'active'`,
    )
    .bind(connectionId, orgId, backend.accountId, now)
    .run();

  const ensured = await findCloudflareConnectionForPerson(db, userId);
  if (!ensured || ensured.status !== 'active') {
    return null;
  }
  return { orgId: ensured.orgId, connectionId: ensured.id };
}
