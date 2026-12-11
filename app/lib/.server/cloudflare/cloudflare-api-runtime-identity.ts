/** The person, account and connection generation an account runtime acts for. */
export type RuntimeConnectionIdentity = {
  userId: string;
  accountId: string;
  connectionId: string;
  connectionGeneration: number;
  runtimeKind?: 'account';
};

/** Bindings naming a per-account runtime's connection. */
export type AccountRuntimeConnectionEnv = {
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDCHEF_CONNECTION_ID: string;
  CLOUDCHEF_CONNECTION_GENERATION: string;
  CLOUDCHEF_ACCOUNT_RUNTIME?: string;
};

/** The connection identity an account runtime sends on behalf of `userId`, or null when unbound. */
export function accountRuntimeConnectionIdentity(
  env: AccountRuntimeConnectionEnv,
  userId: string,
): RuntimeConnectionIdentity | null {
  const connectionGeneration = Number(env.CLOUDCHEF_CONNECTION_GENERATION);
  if (
    env.CLOUDCHEF_ACCOUNT_RUNTIME !== '1' ||
    !userId ||
    !env.CLOUDFLARE_ACCOUNT_ID ||
    !env.CLOUDCHEF_CONNECTION_ID ||
    !Number.isSafeInteger(connectionGeneration) ||
    connectionGeneration < 1
  ) {
    return null;
  }
  return {
    userId,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    connectionId: env.CLOUDCHEF_CONNECTION_ID,
    connectionGeneration,
    runtimeKind: 'account',
  };
}
