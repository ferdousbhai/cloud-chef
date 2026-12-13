import { deleteAccountRuntimeRecord, findAccountRuntime } from './account-runtime-repository';
import { findCloudflareConnectionForOrganization } from './cloudflare-connection-repository';
import { openConnectionAccountApi } from './connection-account-api';
import { isPlatformHostConnection, isPlatformHostingAccount } from '~/lib/.server/hosting';
import { accountRuntimeWorkerName } from '~/workflows/account-runtime-provisioning';

/**
 * Deletes an organization's single account runtime (Worker + ProjectBuilder container app) in
 * Cloudflare, if one exists and the connection is still active. Never deletes the shared platform runtime.
 */
export async function deleteOrganizationAccountRuntime(env: Env, orgId: string): Promise<void> {
  const connection = await findCloudflareConnectionForOrganization(env.DB, orgId);
  if (!connection || connection.status !== 'active' || !connection.credentialHandle) {
    return;
  }
  if (
    (await isPlatformHostConnection(env.DB, connection.id)) ||
    (await isPlatformHostingAccount(env.DB, connection.accountId))
  ) {
    return;
  }
  const existing = await findAccountRuntime(env.DB, connection.id);
  if (!existing) {
    return;
  }
  const api = await openConnectionAccountApi(env, connection);
  const workerName = existing.workerName || (await accountRuntimeWorkerName(connection));
  await api.deleteAccountRuntime(workerName);
  await deleteAccountRuntimeRecord(env.DB, connection.id);
}
