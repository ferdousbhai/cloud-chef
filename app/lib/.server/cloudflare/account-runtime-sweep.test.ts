import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import { controlPlaneDatabase, envWith } from '~/test/control-plane-d1';
import { ACCOUNT_RUNTIME_IMAGE } from './account-runtime-image';
import { upsertAccountRuntime } from './account-runtime-repository';
import { sweepAccountRuntimes } from './account-runtime-sweep';
import { CORE_CLOUDFLARE_OAUTH_SCOPES } from './cloudflare-oauth-scope-manifest';

type Status = InstanceStatus['status'];
type CreateBatch = (options: WorkflowBatchCreateOptions<unknown>) => Promise<WorkflowBatchCreateResult>;
const paramsSchema = z.object({ connectionId: z.string() });

function workflows(existing: (connectionId: string) => Status | null) {
  const ids = new Map<string, string>();
  const created: string[] = [];
  const createBatch = vi.fn<CreateBatch>(async (options) => {
    const id = options.instances?.[0]?.id ?? '';
    const { connectionId } = paramsSchema.parse(options.instances?.[0]?.params);
    ids.set(id, connectionId);
    if (existing(connectionId)) {
      return { created: [], errors: [{ index: 0, id, code: 409, message: 'exists' }] };
    }
    created.push(connectionId);
    return { created: [instance(id, 'queued')], errors: [] };
  });
  const objectForm: CreateBatch = createBatch;
  const binding: Env['ACCOUNT_RUNTIME_PROVISIONING'] = {
    create: vi.fn<Env['ACCOUNT_RUNTIME_PROVISIONING']['create']>(),
    // SAFETY: the binding overloads createBatch with its deprecated array form, which the sweep never calls.
    createBatch: objectForm as Env['ACCOUNT_RUNTIME_PROVISIONING']['createBatch'],
    get: vi.fn<Env['ACCOUNT_RUNTIME_PROVISIONING']['get']>(async (id) => {
      const connectionId = ids.get(id) ?? '';
      return instance(id, existing(connectionId) ?? 'unknown');
    }),
    deleteBatch: vi.fn<Env['ACCOUNT_RUNTIME_PROVISIONING']['deleteBatch']>(),
  };
  return { binding, created };
}

function instance(id: string, status: Status): WorkflowInstance {
  return {
    id,
    status: async () => ({ status }),
    restart: async () => undefined,
    pause: vi.fn(),
    resume: vi.fn(),
    terminate: vi.fn(),
    sendEvent: vi.fn(),
    delete: vi.fn(),
    subscribe: vi.fn(),
  };
}

describe('sweepAccountRuntimes', () => {
  it('starts provisioning for active connections lacking a runtime and upgrades outdated ones, skipping current ones', async () => {
    const { database, db } = controlPlaneDatabase();
    const scopes = JSON.stringify([...CORE_CLOUDFLARE_OAUTH_SCOPES]);
    database.exec(`
      INSERT INTO cloudflare_credentials (handle, ciphertext_base64, iv_base64, key_version, created_at)
        VALUES ('h-1', 'x', 'y', 1, 1);
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
        VALUES ('u-1', 'U1', 'u1@example.com', 1, 1, 1),
               ('u-2', 'U2', 'u2@example.com', 1, 1, 1),
               ('u-3', 'U3', 'u3@example.com', 1, 1, 1);
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('o-1', 'P1', 'u-1', 1, 1), ('o-2', 'P2', 'u-2', 1, 1), ('o-3', 'P3', 'u-3', 1, 1);
      INSERT INTO cloudflare_authorizations (account_id, credential_handle, granted_oauth_scopes_json, created_at, updated_at)
        VALUES ('a-1', 'h-1', '${scopes}', 1, 1),
               ('a-2', 'h-1', '${scopes}', 1, 1),
               ('a-3', 'h-1', '${scopes}', 1, 1);
      INSERT INTO cloudflare_connections (id, user_id, org_id, account_id, account_name, status, connection_generation, created_at, updated_at)
        VALUES ('conn-missing', NULL, 'o-1', 'a-1', 'A1', 'active', 1, 1, 10),
               ('conn-outdated', NULL, 'o-2', 'a-2', 'A2', 'active', 1, 1, 20),
               ('conn-current', NULL, 'o-3', 'a-3', 'A3', 'active', 1, 1, 30);
    `);

    await upsertAccountRuntime({
      db,
      connectionId: 'conn-outdated',
      connectionGeneration: 1,
      workerName: 'cloudchef-account-outdated',
      endpoint: 'https://cloudchef-account-outdated.example.workers.dev',
      runtimeVersion: '1'.repeat(64),
      imageDigest: ACCOUNT_RUNTIME_IMAGE,
      protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
    });
    await upsertAccountRuntime({
      db,
      connectionId: 'conn-current',
      connectionGeneration: 1,
      workerName: 'cloudchef-account-current',
      endpoint: 'https://cloudchef-account-current.example.workers.dev',
      runtimeVersion: ACCOUNT_RUNTIME_SHA256,
      imageDigest: ACCOUNT_RUNTIME_IMAGE,
      protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
    });

    const wf = workflows(() => null);
    const env = envWith({ DB: db, ACCOUNT_RUNTIME_PROVISIONING: wf.binding });
    const summary = await sweepAccountRuntimes({ env, scheduledTime: 0 });

    expect(summary).toEqual({ started: 2, restarted: 0, running: 0, left: 0, skipped: 0 });
    expect(wf.created).toEqual(['conn-missing', 'conn-outdated']);
  });

  it('provisions and upgrades a connection without an OAuth grant when PLATFORM_HOSTING_API_TOKEN covers its account', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
        VALUES ('u-1', 'U1', 'u1@example.com', 1, 1, 1);
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('o-1', 'P1', 'u-1', 1, 1);
      INSERT INTO cloudflare_connections (id, user_id, org_id, account_id, account_name, status, connection_generation, created_at, updated_at)
        VALUES ('conn-platform', NULL, 'o-1', 'acc-platform', 'Managed', 'active', 1, 1, 10);
    `);

    const wf = workflows(() => null);
    const env = Object.assign(envWith({ DB: db, ACCOUNT_RUNTIME_PROVISIONING: wf.binding }), {
      PLATFORM_HOSTING_API_TOKEN: 'cf-platform-token',
      PLATFORM_HOSTING_ACCOUNT_ID: 'acc-platform',
    });
    const summary = await sweepAccountRuntimes({ env, scheduledTime: 0 });

    expect(summary).toEqual({ started: 1, restarted: 0, running: 0, left: 0, skipped: 0 });
    expect(wf.created).toEqual(['conn-platform']);
  });
});
