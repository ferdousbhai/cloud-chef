import * as z from 'zod/mini';
import type { AccountRuntime } from '~/lib/.server/cloudflare/account-runtime-repository';
import {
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

type RuntimeResolutionConnectionRow = {
  id: string;
  org_id: string;
  personal_user_id: string | null;
  account_id: string;
  account_name: string | null;
  status: 'active' | 'revoked';
  credential_handle: string | null;
  granted_oauth_scopes_json: string | null;
  connected_at: number | null;
  updated_at: number;
  connection_generation: number;
  is_member: number | null;
};

type RuntimeResolutionHostRow = {
  connection_id: string;
  connection_generation: number;
  worker_name: string;
  endpoint: string;
  runtime_version: string;
  image_digest: string;
  protocol_version: number;
  host_account_id: string;
};

const storedScopesSchema = z.array(z.string());

function parseStoredScopes(raw: string | null): string[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = storedScopesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export type ResolvedRuntimeConnectionContext = {
  connection: CloudflareConnection;
  isMember: boolean;
  runtime: AccountRuntime | null;
  hostConnection: { id: string; accountId: string; generation: number } | null;
};

/**
 * Resolves the active connection, member authorization, and live runtime (direct or shared platform runtime
 * for the same account) in a single D1 batch round-trip instead of 5 sequential queries.
 */
export async function resolveRuntimeConnectionContext(
  db: D1Database,
  args: { connectionId: string; userId: string },
): Promise<ResolvedRuntimeConnectionContext | null> {
  const connectionStmt = db
    .prepare(
      `SELECT connections.id, connections.org_id, spaces.personal_user_id, connections.account_id,
              connections.account_name, connections.status, authorizations.credential_handle,
              authorizations.granted_oauth_scopes_json, connections.connected_at, connections.updated_at,
              connections.connection_generation,
              (SELECT 1 FROM organization_members AS members
               WHERE members.org_id = connections.org_id AND members.user_id = ?2 AND members.paused_at IS NULL
               LIMIT 1) AS is_member
       FROM cloudflare_connections AS connections
       JOIN organizations AS spaces ON spaces.id = connections.org_id
       LEFT JOIN cloudflare_authorizations AS authorizations ON authorizations.account_id = connections.account_id
       WHERE connections.id = ?1 AND connections.status = 'active'
       LIMIT 1`,
    )
    .bind(args.connectionId, args.userId);

  const runtimeStmt = db
    .prepare(
      `SELECT runtimes.connection_id, runtimes.connection_generation, runtimes.worker_name,
              runtimes.endpoint, runtimes.runtime_version, runtimes.image_digest, runtimes.protocol_version,
              host.account_id AS host_account_id
       FROM account_runtimes AS runtimes
       JOIN cloudflare_connections AS host ON host.id = runtimes.connection_id
       WHERE host.status = 'active'
         AND runtimes.status = 'ready'
         AND runtimes.connection_generation = host.connection_generation
         AND (
           runtimes.connection_id = ?1
           OR host.account_id = (
             SELECT target.account_id FROM cloudflare_connections AS target
             WHERE target.id = ?1 AND target.status = 'active'
             LIMIT 1
           )
         )
       ORDER BY CASE WHEN runtimes.connection_id = ?1 THEN 0 ELSE 1 END, runtimes.updated_at DESC
       LIMIT 1`,
    )
    .bind(args.connectionId);

  const [connectionResult, runtimeResult] = await db.batch([connectionStmt, runtimeStmt]);
  // SAFETY: batch[0] executes `connectionStmt` selecting `RuntimeResolutionConnectionRow`.
  const connectionRow = (connectionResult?.results[0] as RuntimeResolutionConnectionRow | undefined) ?? null;
  if (!connectionRow) {
    return null;
  }
  // SAFETY: batch[1] executes `runtimeStmt` selecting `RuntimeResolutionHostRow`.
  const hostRow = (runtimeResult?.results[0] as RuntimeResolutionHostRow | undefined) ?? null;
  return {
    connection: {
      id: connectionRow.id,
      orgId: connectionRow.org_id,
      personalUserId: connectionRow.personal_user_id,
      accountId: connectionRow.account_id,
      accountName: connectionRow.account_name,
      status: connectionRow.status,
      credentialHandle: connectionRow.credential_handle,
      grantedOAuthScopes: parseStoredScopes(connectionRow.granted_oauth_scopes_json),
      connectedAt: connectionRow.connected_at,
      updatedAt: connectionRow.updated_at,
      generation: connectionRow.connection_generation,
    },
    isMember: connectionRow.is_member === 1,
    runtime: hostRow
      ? {
          connectionId: hostRow.connection_id,
          connectionGeneration: hostRow.connection_generation,
          workerName: hostRow.worker_name,
          endpoint: hostRow.endpoint,
          runtimeVersion: hostRow.runtime_version,
          imageDigest: hostRow.image_digest,
          protocolVersion: hostRow.protocol_version,
        }
      : null,
    hostConnection: hostRow
      ? {
          id: hostRow.connection_id,
          accountId: hostRow.host_account_id,
          generation: hostRow.connection_generation,
        }
      : null,
  };
}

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
