import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import { findActiveCloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { openConnectionAccountApi } from '~/lib/.server/cloudflare/connection-account-api';
import { UserCloudflareAccountApi } from '~/lib/.server/cloudflare/user-account-api';
import { publicOrigin } from '~/lib/.server/public-origin';
import { canUseConnection } from '~/lib/cloudflare/data/organization-access.server';
import { mintRuntimeCapability } from '~/lib/cloudflare/runtime-capability';
import { isCurrentAccountRuntime, startAccountRuntimeProvisioning } from '~/workflows/account-runtime-provisioning';
import { findRuntimeForConnection } from './platform-hosting';
import { readPlatformHostingConfig, type HostingProvider, type ResolvedRuntime } from './types';

/**
 * First internal HostingProvider implementation: CloudChef's own managed Cloudflare runtime
 * (Artifacts git storage + isolated ProjectBuilder containers + per-project Workers).
 */
export const cloudflareHostingProvider: HostingProvider = {
  id: 'cloudflare',

  async resolveRuntime({
    request,
    env,
    userId,
    connectionId,
    subject,
    requireMember = true,
  }): Promise<ResolvedRuntime | { refusal: string; status: number }> {
    const connection = await findActiveCloudflareConnection(env.DB, connectionId);
    if (!connection) {
      return { refusal: 'You no longer have access to this project.', status: 403 };
    }
    if (requireMember && !(await canUseConnection(env.DB, userId, connection))) {
      return { refusal: 'You no longer have access to this project.', status: 403 };
    }

    const resolved = await findRuntimeForConnection(env.DB, connection);
    if (
      resolved &&
      resolved.runtime.protocolVersion === ACCOUNT_RUNTIME_PROTOCOL_VERSION &&
      env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY
    ) {
      const { runtime, hostConnection } = resolved;
      if (!isCurrentAccountRuntime(runtime) && env.ACCOUNT_RUNTIME_PROVISIONING) {
        await startAccountRuntimeProvisioning({
          env,
          connectionId: hostConnection.id,
          connectionGeneration: hostConnection.generation,
          isReady: async () => isCurrentAccountRuntime(runtime),
        }).catch(() => undefined);
      }
      const secret = await deriveAccountRuntimeSecret({
        encryptionKeyBase64: env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY,
        accountId: hostConnection.accountId,
        connectionId: hostConnection.id,
        connectionGeneration: hostConnection.generation,
      });
      const capability = await mintRuntimeCapability({
        secret,
        subject: subject ?? userId,
        origin: publicOrigin(request),
      });
      return {
        endpoint: runtime.endpoint,
        token: capability.token,
        provider: 'cloudflare',
        hostConnectionId: hostConnection.id,
      };
    }

    if (env.ACCOUNT_RUNTIME_PROVISIONING && connection.credentialHandle) {
      await startAccountRuntimeProvisioning({
        env,
        connectionId: connection.id,
        connectionGeneration: connection.generation,
        isReady: async () => false,
      }).catch(() => undefined);
    }
    return {
      refusal: 'CloudChef hosting is warming up. Try again in a moment.',
      status: 503,
    };
  },

  async openOperations({ env, connection }) {
    const config = readPlatformHostingConfig(env);
    if (config.apiToken && (!config.accountId || config.accountId === connection.accountId)) {
      return new UserCloudflareAccountApi(connection.accountId, config.apiToken);
    }
    return openConnectionAccountApi(env, connection);
  },

  appBaseDomain(env) {
    return readPlatformHostingConfig(env).appBaseDomain;
  },
};
