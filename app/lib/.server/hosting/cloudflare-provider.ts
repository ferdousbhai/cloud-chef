import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import { openConnectionAccountApi } from '~/lib/.server/cloudflare/connection-account-api';
import { publicOrigin } from '~/lib/.server/public-origin';
import { mintRuntimeCapability } from '~/lib/cloudflare/runtime-capability';
import { isCurrentAccountRuntime, startAccountRuntimeProvisioning } from '~/workflows/account-runtime-provisioning';
import { resolveRuntimeConnectionContext } from './platform-hosting';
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
    const resolved = await resolveRuntimeConnectionContext(env.DB, { connectionId, userId });
    if (!resolved) {
      return { refusal: 'You no longer have access to this project.', status: 403 };
    }
    const { connection, isMember, runtime, hostConnection } = resolved;
    if (requireMember && !isMember) {
      return { refusal: 'You no longer have access to this project.', status: 403 };
    }

    if (
      runtime &&
      hostConnection &&
      runtime.protocolVersion === ACCOUNT_RUNTIME_PROTOCOL_VERSION &&
      env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY
    ) {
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
        workerName: runtime.workerName,
      };
    }

    const config = readPlatformHostingConfig(env);
    const hasPlatformToken = Boolean(
      config.apiToken && (!config.accountId || config.accountId === connection.accountId),
    );
    if (env.ACCOUNT_RUNTIME_PROVISIONING && (connection.credentialHandle || hasPlatformToken)) {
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

  openOperations({ env, connection }) {
    return openConnectionAccountApi(env, connection);
  },

  appBaseDomain(env) {
    return readPlatformHostingConfig(env).appBaseDomain;
  },
};
