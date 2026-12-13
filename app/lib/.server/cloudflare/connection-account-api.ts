import { readPlatformHostingConfig } from '~/lib/.server/hosting/types';
import type { CloudflareConnection } from './cloudflare-connection-repository';
import { D1CloudflareCredentialVault } from './cloudflare-credential-vault';
import { UserCloudflareAccountApi } from './user-account-api';

/**
 * A connection's Cloudflare account API: uses the platform hosting API token when configured for the account,
 * otherwise falls back to the connection's stored OAuth authorization (refreshed once if refused).
 */
export async function openConnectionAccountApi(
  env: Env,
  connection: Pick<CloudflareConnection, 'accountId' | 'credentialHandle'>,
): Promise<UserCloudflareAccountApi> {
  const config = readPlatformHostingConfig(env);
  if (config.apiToken && (!config.accountId || config.accountId === connection.accountId)) {
    return new UserCloudflareAccountApi(connection.accountId, config.apiToken);
  }
  const handle = connection.credentialHandle;
  if (!handle) {
    throw new Error('The hosting backend has no authorization configured.');
  }
  const vault = D1CloudflareCredentialVault.fromEnv(env);
  return new UserCloudflareAccountApi(connection.accountId, await vault.resolve(handle), () =>
    vault.resolve(handle, { forceRefresh: true }),
  );
}
