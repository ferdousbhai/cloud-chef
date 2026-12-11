import { describe, expect, it } from 'vitest';
import { accountRuntimeConnectionIdentity, type AccountRuntimeConnectionEnv } from './cloudflare-api-runtime-identity';

function testEnv(): AccountRuntimeConnectionEnv {
  return {
    CLOUDCHEF_ACCOUNT_RUNTIME: '1',
    CLOUDFLARE_ACCOUNT_ID: 'account-1',
    CLOUDCHEF_CONNECTION_ID: 'connection-1',
    CLOUDCHEF_CONNECTION_GENERATION: '3',
  };
}

describe('Account runtime identity', () => {
  it('admits complete account runtime bindings', () => {
    expect(accountRuntimeConnectionIdentity(testEnv(), 'user-1')).toEqual({
      userId: 'user-1',
      accountId: 'account-1',
      connectionId: 'connection-1',
      connectionGeneration: 3,
      runtimeKind: 'account',
    });
  });

  it.each([
    { label: 'missing marker', env: { ...testEnv(), CLOUDCHEF_ACCOUNT_RUNTIME: undefined }, userId: 'user-1' },
    { label: 'missing userId', env: testEnv(), userId: '' },
    { label: 'missing generation', env: { ...testEnv(), CLOUDCHEF_CONNECTION_GENERATION: '' }, userId: 'user-1' },
  ])('fails closed for $label', ({ env, userId }) => {
    expect(accountRuntimeConnectionIdentity(env, userId)).toBeNull();
  });
});
