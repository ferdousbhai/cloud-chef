import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import {
  deleteUnusedCloudflareAuthorization,
  findActiveCloudflareConnection,
  unusedCloudflareAuthorization,
} from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import {
  ensureManagedUserSpace,
  findDefaultPlatformBackend,
  isPlatformHostConnection,
  isPlatformHostingAccount,
  resolveRuntimeConnectionContext,
} from './platform-hosting';

describe('managed platform hosting layer', () => {
  it('returns null when neither platform_hosting_backends nor PLATFORM_HOSTING_ACCOUNT_ID is configured', async () => {
    const { db } = controlPlaneDatabase();
    await expect(findDefaultPlatformBackend(db)).resolves.toBeNull();
    await expect(findDefaultPlatformBackend(db, {})).resolves.toBeNull();
  });

  it('resolves the default backend from platform_hosting_backends first, then PLATFORM_HOSTING_ACCOUNT_ID', async () => {
    const { database, db } = controlPlaneDatabase();
    await expect(findDefaultPlatformBackend(db, { PLATFORM_HOSTING_ACCOUNT_ID: 'env-acct' })).resolves.toEqual({
      id: 'cloudflare-default',
      provider: 'cloudflare',
      accountId: 'env-acct',
      hostConnectionId: null,
      isDefault: true,
    });

    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
        VALUES ('op', 'Operator', 'op@cloudchef.build', 1, 1, 1);
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('org-op', 'Operator', 'op', 1, 1);
      INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, connected_at, created_at, updated_at, connection_generation)
        VALUES ('host-conn', 'org-op', 'seeded-acct', 'CloudChef Platform', 'active', 1, 1, 1, 1);
      INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
        VALUES ('cloudflare-default', 'cloudflare', 'seeded-acct', 'host-conn', 1, 1, 1);
    `);
    await expect(findDefaultPlatformBackend(db, { PLATFORM_HOSTING_ACCOUNT_ID: 'env-acct' })).resolves.toEqual({
      id: 'cloudflare-default',
      provider: 'cloudflare',
      accountId: 'seeded-acct',
      hostConnectionId: 'host-conn',
      isDefault: true,
    });
    await expect(isPlatformHostingAccount(db, 'seeded-acct')).resolves.toBe(true);
    await expect(isPlatformHostingAccount(db, 'other-acct')).resolves.toBe(false);
    await expect(isPlatformHostConnection(db, 'host-conn')).resolves.toBe(true);
    await expect(isPlatformHostConnection(db, 'user-conn')).resolves.toBe(false);
  });

  it('provisions isolated personal spaces for multiple users sharing one platform runtime Worker', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES
        ('op', 'Operator', 'op@cloudchef.build', 1, 1, 1),
        ('ada', 'Ada', 'ada@example.com', 1, 1, 1),
        ('sam', 'Sam', 'sam@example.com', 1, 1, 1),
        ('stranger', 'Stranger', 'stranger@example.com', 1, 1, 1);
      INSERT INTO hosting_invites (email, note, invited_by, created_at) VALUES
        ('ada@example.com', 'Friend', 'op', 1),
        ('sam@example.com', 'Friend', 'op', 1);
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('org-op', 'Operator', 'op', 1, 1);
      INSERT INTO organization_members (org_id, user_id, role, joined_at)
        VALUES ('org-op', 'op', 'admin', 1);
      INSERT INTO cloudflare_credentials (handle, ciphertext_base64, iv_base64, key_version, created_at)
        VALUES ('cred-op', 'enc', 'iv', 1, 1);
      INSERT INTO cloudflare_authorizations (account_id, credential_handle, granted_oauth_scopes_json, created_at, updated_at)
        VALUES ('platform-acct', 'cred-op', '["account:read"]', 1, 1);
      INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, connected_at, created_at, updated_at, connection_generation)
        VALUES ('host-conn', 'org-op', 'platform-acct', 'CloudChef Platform', 'active', 1, 1, 1, 1);
      INSERT INTO account_runtimes (connection_id, connection_generation, worker_name, endpoint, runtime_version, image_digest, protocol_version, status, created_at, updated_at)
        VALUES ('host-conn', 1, 'cloudchef-runtime-main', 'https://runtime.example', 'v1', 'sha256:abc', 1, 'ready', 1, 1);
      INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
        VALUES ('cloudflare-default', 'cloudflare', 'platform-acct', 'host-conn', 1, 1, 1);
    `);

    const adaSpace = await ensureManagedUserSpace(db, {}, 'ada');
    const samSpace = await ensureManagedUserSpace(db, {}, 'sam');
    const strangerSpace = await ensureManagedUserSpace(db, {}, 'stranger');
    expect(strangerSpace).toBeNull();
    expect(adaSpace).not.toBeNull();
    expect(samSpace).not.toBeNull();
    expect(adaSpace!.orgId).not.toBe(samSpace!.orgId);
    expect(adaSpace!.connectionId).not.toBe(samSpace!.connectionId);

    // Idempotent on second call.
    await expect(ensureManagedUserSpace(db, {}, 'ada')).resolves.toEqual(adaSpace);

    // Both users share the single live platform runtime Worker without spawning new Workers.
    const adaConn = await findActiveCloudflareConnection(db, adaSpace!.connectionId);
    const samConn = await findActiveCloudflareConnection(db, samSpace!.connectionId);
    expect(adaConn?.accountId).toBe('platform-acct');
    expect(samConn?.accountId).toBe('platform-acct');

    const adaRuntime = await resolveRuntimeConnectionContext(db, { connectionId: adaConn!.id, userId: 'ada' });
    const samRuntime = await resolveRuntimeConnectionContext(db, { connectionId: samConn!.id, userId: 'sam' });
    expect(adaRuntime?.isMember).toBe(true);
    expect(adaRuntime?.hostConnection?.id).toBe('host-conn');
    expect(adaRuntime?.runtime?.endpoint).toBe('https://runtime.example');
    expect(adaRuntime?.runtime?.workerName).toBe('cloudchef-runtime-main');
    expect(samRuntime?.isMember).toBe(true);
    expect(samRuntime?.hostConnection?.id).toBe('host-conn');
  });

  it('never marks or deletes the platform hosting backend authorization as unused', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO cloudflare_credentials (handle, ciphertext_base64, iv_base64, key_version, created_at)
        VALUES ('cred-op', 'enc', 'iv', 1, 1);
      INSERT INTO cloudflare_authorizations (account_id, credential_handle, granted_oauth_scopes_json, created_at, updated_at)
        VALUES ('platform-acct', 'cred-op', '["account:read"]', 1, 1);
      INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
        VALUES ('cloudflare-default', 'cloudflare', 'platform-acct', NULL, 1, 1, 1);
    `);

    await expect(unusedCloudflareAuthorization(db, 'platform-acct')).resolves.toBeNull();
    await deleteUnusedCloudflareAuthorization(db, 'platform-acct').run();
    expect(
      database.prepare('SELECT account_id FROM cloudflare_authorizations WHERE account_id = ?').get('platform-acct'),
    ).toEqual({ account_id: 'platform-acct' });
  });
});
