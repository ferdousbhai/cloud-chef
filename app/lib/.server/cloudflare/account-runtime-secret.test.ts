import { describe, expect, it } from 'vitest';
import { deriveAccountRuntimeSecret } from './account-runtime-secret';
import { deriveUserWorkspaceRuntimeSecret } from './user-workspace-runtime-secret';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('deriveAccountRuntimeSecret', () => {
  it('derives a deterministic secret bound to account, connection, and generation', async () => {
    const first = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: KEY,
      accountId: 'acc-1',
      connectionId: 'conn-1',
      connectionGeneration: 1,
    });
    const again = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: KEY,
      accountId: 'acc-1',
      connectionId: 'conn-1',
      connectionGeneration: 1,
    });
    const nextGeneration = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: KEY,
      accountId: 'acc-1',
      connectionId: 'conn-1',
      connectionGeneration: 2,
    });
    const otherConnection = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: KEY,
      accountId: 'acc-1',
      connectionId: 'conn-2',
      connectionGeneration: 1,
    });
    const legacy = await deriveUserWorkspaceRuntimeSecret({
      encryptionKeyBase64: KEY,
      userId: 'user-1',
      accountId: 'acc-1',
      connectionGeneration: 1,
      organizationConnectionId: 'conn-1',
    });

    expect(first).toBe(again);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(first).not.toBe(nextGeneration);
    expect(first).not.toBe(otherConnection);
    expect(first).not.toBe(legacy);
  });
});
