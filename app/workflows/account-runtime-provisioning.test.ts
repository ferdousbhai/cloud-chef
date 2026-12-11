import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256, ACCOUNT_RUNTIME_SOURCE } from '~/generated/account-runtime.generated';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { findAccountRuntime, upsertAccountRuntime } from '~/lib/.server/cloudflare/account-runtime-repository';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import { CORE_CLOUDFLARE_OAUTH_SCOPES } from '~/lib/.server/cloudflare/cloudflare-oauth-scope-manifest';
import { controlPlaneDatabase, envWith } from '~/test/control-plane-d1';
import {
  accountRuntimeWorkerName,
  runAccountRuntimeProvisioningWorkflow,
  type AccountRuntimeProvisioningDependencies,
  type AccountRuntimeProvisioningStep,
} from './account-runtime-provisioning';

const KEY = Buffer.alloc(32, 3).toString('base64');

function fakeStep(onSleep: (ms: number) => void = () => undefined): AccountRuntimeProvisioningStep {
  return {
    async do(_name, _config, operation) {
      return operation();
    },
    async sleep(_name, duration) {
      onSleep(duration);
    },
  };
}

function setupConnection() {
  const { database, db } = controlPlaneDatabase();
  const scopes = JSON.stringify([...CORE_CLOUDFLARE_OAUTH_SCOPES]);
  database.exec(`
    INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
      VALUES ('owner-1', 'Owner', 'owner@example.com', 1, 1, 1);
    INSERT INTO cloudflare_credentials (handle, ciphertext_base64, iv_base64, key_version, created_at)
      VALUES ('handle-1', 'x', 'y', 1, 1);
    INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
      VALUES ('org-1', 'Personal', 'owner-1', 1, 1);
    INSERT INTO organization_members (org_id, user_id, role, joined_at)
      VALUES ('org-1', 'owner-1', 'admin', 1);
    INSERT INTO cloudflare_authorizations (account_id, credential_handle, granted_oauth_scopes_json, created_at, updated_at)
      VALUES ('acc-1', 'handle-1', '${scopes}', 1, 1);
    INSERT INTO cloudflare_connections (id, user_id, org_id, account_id, account_name, status, connection_generation, created_at, updated_at)
      VALUES ('conn-1', NULL, 'org-1', 'acc-1', 'Account 1', 'active', 1, 1, 1);
  `);
  const env = envWith({ DB: db, CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: KEY });
  return { db, env };
}

describe('runAccountRuntimeProvisioningWorkflow', () => {
  it('provisions 1 Worker + 1 ProjectBuilder container app with zero user D1 databases', async () => {
    const { db, env } = setupConnection();
    const deployed: string[] = [];
    const containers: { applicationName: string; namespaceId: string }[] = [];
    const readinessChecks: string[] = [];

    const dependencies: AccountRuntimeProvisioningDependencies = {
      requireConnection: async () => ({
        id: 'conn-1',
        userId: 'owner-1',
        orgId: 'org-1',
        personalUserId: 'owner-1',
        accountId: 'acc-1',
        accountName: 'Account 1',
        status: 'active',
        credentialHandle: 'handle-1',
        grantedOAuthScopes: [...CORE_CLOUDFLARE_OAUTH_SCOPES],
        generation: 1,
        connectedAt: 1,
        updatedAt: 1,
      }),
      openAccountApi: async () => ({
        readWorkspaceContainersEntitlement: async () => ({ status: 'entitled' }),
        getWorkersSubdomain: async () => 'owner-sub',
        deployAccountRuntimeWorker: async (args) => {
          expect(args.source).toBe(ACCOUNT_RUNTIME_SOURCE);
          expect(args.runtimeVersion).toBe(ACCOUNT_RUNTIME_SHA256);
          deployed.push(args.workerName);
          return { builderNamespaceId: '0123456789abcdef0123456789abcdef' };
        },
        enableWorkerSubdomain: vi.fn(async () => undefined),
        ensureWorkspaceRuntimeContainer: async (args) => {
          containers.push(args);
        },
      }),
      deriveSecret: deriveAccountRuntimeSecret,
      waitForReadiness: async (args) => {
        readinessChecks.push(args.endpoint);
      },
      upsertRuntime: upsertAccountRuntime,
      findRuntime: findAccountRuntime,
      claimUpgradeWindow: vi.fn(async () => ({ status: 'granted' as const })),
      changeUpgradeWindow: vi.fn(async () => undefined),
    };

    const result = await runAccountRuntimeProvisioningWorkflow({
      env,
      event: { payload: { connectionId: 'conn-1', connectionGeneration: 1 }, instanceId: 'wf-1' },
      step: fakeStep(),
      dependencies,
    });

    const expectedWorker = await accountRuntimeWorkerName({ accountId: 'acc-1', id: 'conn-1' });
    expect(result).toEqual({ status: 'ready' });
    expect(deployed).toEqual([expectedWorker]);
    expect(containers).toEqual([
      { applicationName: `${expectedWorker}-builder`, namespaceId: '0123456789abcdef0123456789abcdef' },
    ]);
    expect(readinessChecks).toEqual([`https://${expectedWorker}.owner-sub.workers.dev`]);

    const stored = await findAccountRuntime(db, 'conn-1');
    expect(stored).toEqual({
      connectionId: 'conn-1',
      connectionGeneration: 1,
      workerName: expectedWorker,
      endpoint: `https://${expectedWorker}.owner-sub.workers.dev`,
      runtimeVersion: ACCOUNT_RUNTIME_SHA256,
      imageDigest: ACCOUNT_RUNTIME_IMAGE,
      protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
    });
  });

  it('waits for an active build before upgrading a live account runtime', async () => {
    const { db, env } = setupConnection();
    const expectedWorker = await accountRuntimeWorkerName({ accountId: 'acc-1', id: 'conn-1' });
    await upsertAccountRuntime({
      db,
      connectionId: 'conn-1',
      connectionGeneration: 1,
      workerName: expectedWorker,
      endpoint: `https://${expectedWorker}.owner-sub.workers.dev`,
      runtimeVersion: '0'.repeat(64),
      imageDigest: ACCOUNT_RUNTIME_IMAGE,
      protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
    });

    const sleeps: number[] = [];
    const claims = vi
      .fn<AccountRuntimeProvisioningDependencies['claimUpgradeWindow']>()
      .mockResolvedValueOnce({ status: 'busy', busy: 1 })
      .mockResolvedValueOnce({ status: 'granted' });
    const changes = vi.fn<AccountRuntimeProvisioningDependencies['changeUpgradeWindow']>(async () => undefined);

    const result = await runAccountRuntimeProvisioningWorkflow({
      env,
      event: { payload: { connectionId: 'conn-1', connectionGeneration: 1 }, instanceId: 'wf-upgrade' },
      step: fakeStep((ms) => sleeps.push(ms)),
      dependencies: {
        requireConnection: async () => ({
          id: 'conn-1',
          userId: 'owner-1',
          orgId: 'org-1',
          personalUserId: 'owner-1',
          accountId: 'acc-1',
          accountName: 'Account 1',
          status: 'active',
          credentialHandle: 'handle-1',
          grantedOAuthScopes: [...CORE_CLOUDFLARE_OAUTH_SCOPES],
          generation: 1,
          connectedAt: 1,
          updatedAt: 1,
        }),
        openAccountApi: async () => ({
          readWorkspaceContainersEntitlement: async () => ({ status: 'entitled' }),
          getWorkersSubdomain: async () => 'owner-sub',
          deployAccountRuntimeWorker: async () => ({ builderNamespaceId: '0123456789abcdef0123456789abcdef' }),
          enableWorkerSubdomain: async () => undefined,
          ensureWorkspaceRuntimeContainer: async () => undefined,
        }),
        deriveSecret: deriveAccountRuntimeSecret,
        waitForReadiness: async () => undefined,
        upsertRuntime: upsertAccountRuntime,
        findRuntime: findAccountRuntime,
        claimUpgradeWindow: claims,
        changeUpgradeWindow: changes,
      },
    });

    expect(result).toEqual({ status: 'ready' });
    expect(sleeps).toHaveLength(1);
    expect(claims).toHaveBeenCalledTimes(2);
    expect(changes.mock.calls.some((call) => call[0].change === 'release')).toBe(true);
  });
});
