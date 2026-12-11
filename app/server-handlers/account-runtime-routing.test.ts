import { describe, expect, it } from 'vitest';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { upsertAccountRuntime } from '~/lib/.server/cloudflare/account-runtime-repository';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import { CORE_CLOUDFLARE_OAUTH_SCOPES } from '~/lib/.server/cloudflare/cloudflare-oauth-scope-manifest';
import { runtimeIdentityHeaders } from '~/lib/.server/cloudflare/runtime-identity-headers';
import { readSharedCapabilitySubject, sharedCapabilitySubject } from '~/lib/.server/cloudflare/shared-project';
import { verifyRuntimeCapability } from '~/lib/cloudflare/runtime-capability';
import { controlPlaneDatabase, envWith } from '~/test/control-plane-d1';
import { accountRuntimeFor } from './command-line';
import { runtimeOpenProjectAction } from './runtime-projects';

const KEY = Buffer.alloc(32, 9).toString('base64');

describe('accountRuntimeFor & account-runtime authentication', () => {
  it('mints an account-runtime capability directly from account_runtimes without per-user workspace runtimes', async () => {
    const { database, db } = controlPlaneDatabase();
    const scopes = JSON.stringify([...CORE_CLOUDFLARE_OAUTH_SCOPES]);
    const projectId = '11111111-1111-4111-8111-111111111111';
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, username)
        VALUES ('owner-1', 'Owner', 'owner@example.com', 1, 1, 1, 'owner'),
               ('stranger-1', 'Stranger', 'stranger@example.com', 1, 1, 1, 'stranger');
      INSERT INTO cloudflare_credentials (handle, ciphertext_base64, iv_base64, key_version, created_at)
        VALUES ('h-1', 'x', 'y', 1, 1);
      INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
        VALUES ('org-1', 'Personal', 'owner-1', 1, 1);
      INSERT INTO organization_members (org_id, user_id, role, joined_at)
        VALUES ('org-1', 'owner-1', 'admin', 1);
      INSERT INTO cloudflare_authorizations (account_id, credential_handle, granted_oauth_scopes_json, created_at, updated_at)
        VALUES ('acc-1', 'h-1', '${scopes}', 1, 1);
      INSERT INTO cloudflare_connections (id, user_id, org_id, account_id, account_name, status, connection_generation, created_at, updated_at)
        VALUES ('conn-1', NULL, 'org-1', 'acc-1', 'Acc', 'active', 1, 1, 1);
      INSERT INTO org_projects (id, org_id, connection_id, name, slug, artifact_repo, default_branch, created_from, visibility, created_by, created_at)
        VALUES ('${projectId}', 'org-1', 'conn-1', 'Demo', 'demo', 't-${projectId}', 'main', 'zip', 'public', 'owner-1', 1);
    `);

    await upsertAccountRuntime({
      db,
      connectionId: 'conn-1',
      connectionGeneration: 1,
      workerName: 'cloudchef-account-demo',
      endpoint: 'https://cloudchef-account-demo.owner.workers.dev',
      runtimeVersion: ACCOUNT_RUNTIME_SHA256,
      imageDigest: ACCOUNT_RUNTIME_IMAGE,
      protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
    });

    const env = envWith({ DB: db, CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY: KEY });
    const req = new Request('https://cloudchef.build/owner/demo.git/info/refs');

    // Member request routes straight to account-runtime with userId subject.
    const memberRt = await accountRuntimeFor(req, env, 'owner-1', 'conn-1');
    expect('endpoint' in memberRt).toBe(true);
    if (!('endpoint' in memberRt)) {
      return;
    }
    expect(memberRt.endpoint).toBe('https://cloudchef-account-demo.owner.workers.dev');
    const secret = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: KEY,
      accountId: 'acc-1',
      connectionId: 'conn-1',
      connectionGeneration: 1,
    });
    const verifiedMember = await verifyRuntimeCapability(secret, memberRt.token, { origin: 'https://cloudchef.build' });
    expect(verifiedMember?.subject).toBe('owner-1');

    // Non-member public read routes straight to account-runtime with a shared read-only subject.
    const pubSubject = sharedCapabilitySubject({ projectId, role: 'view', userId: 'stranger-1' });
    const publicRt = await accountRuntimeFor(req, env, 'stranger-1', 'conn-1', {
      subject: pubSubject,
      requireMember: false,
    });
    expect('endpoint' in publicRt).toBe(true);
    if (!('endpoint' in publicRt)) {
      return;
    }
    const verifiedPublic = await verifyRuntimeCapability(secret, publicRt.token, { origin: 'https://cloudchef.build' });
    expect(readSharedCapabilitySubject(verifiedPublic?.subject ?? '')).toEqual({
      projectId,
      role: 'view',
      userId: 'stranger-1',
    });

    // Account runtime calling runtimeOpenProjectAction with readOnly: true succeeds for a stranger on a public project,
    // and fails closed (401) if readOnly is omitted for a non-member.
    const headersForStranger = {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
      ...runtimeIdentityHeaders({
        userId: 'stranger-1',
        connectionId: 'conn-1',
        connectionGeneration: 1,
        runtimeKind: 'account',
      }),
    };
    const publicOpen = await runtimeOpenProjectAction({
      env,
      request: new Request('https://cloudchef.build/api/cloudflare/runtime-projects/open', {
        method: 'POST',
        headers: headersForStranger,
        body: JSON.stringify({ orgProjectId: projectId, readOnly: true }),
      }),
    });
    expect(publicOpen.status).toBe(200);
    expect(await publicOpen.json()).toMatchObject({ orgProjectId: projectId, role: 'view', repo: `t-${projectId}` });

    const nonReadOnlyOpen = await runtimeOpenProjectAction({
      env,
      request: new Request('https://cloudchef.build/api/cloudflare/runtime-projects/open', {
        method: 'POST',
        headers: headersForStranger,
        body: JSON.stringify({ orgProjectId: projectId }),
      }),
    });
    expect(nonReadOnlyOpen.status).toBe(401);
  });
});
