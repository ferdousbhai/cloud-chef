import * as z from 'zod/mini';
import type { CloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import type { ProjectOperationsApi } from '~/server-handlers/project-operations';

/** Internal hosting backends CloudChef can run user git storage and deployments on. */
export type HostingProviderId = 'cloudflare' | 'gcp';

export type PlatformHostingBackend = {
  id: string;
  provider: HostingProviderId;
  accountId: string;
  hostConnectionId: string | null;
  isDefault: boolean;
};

export type ResolvedRuntime = {
  endpoint: string;
  token: string;
  provider: HostingProviderId;
  hostConnectionId: string;
  workerName: string;
};

export type PlatformHostingEnv = Omit<Partial<Env>, 'APP_BASE_DOMAIN' | 'OPERATOR_USER_IDS'> & {
  APP_BASE_DOMAIN?: string;
  OPERATOR_USER_IDS?: string;
  PLATFORM_HOSTING_ACCOUNT_ID?: string;
  PLATFORM_HOSTING_API_TOKEN?: string;
};

export type PlatformHostingConfig = {
  appBaseDomain: string | null;
  accountId: string | null;
  apiToken: string | null;
};

const platformEnvSchema = z.looseObject({
  APP_BASE_DOMAIN: z.catch(z.optional(z.string()), undefined),
  PLATFORM_HOSTING_ACCOUNT_ID: z.catch(z.optional(z.string()), undefined),
  PLATFORM_HOSTING_API_TOKEN: z.catch(z.optional(z.string()), undefined),
});

function trimOptional(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/** Reads optional internal platform hosting environment settings via schema boundary parsing. */
export function readPlatformHostingConfig(env: PlatformHostingEnv): PlatformHostingConfig {
  const parsed = platformEnvSchema.safeParse(env);
  if (!parsed.success) {
    return { appBaseDomain: null, accountId: null, apiToken: null };
  }
  const rawDomain = trimOptional(parsed.data.APP_BASE_DOMAIN)?.toLowerCase() ?? null;
  const appBaseDomain = rawDomain ? rawDomain.replace(/^\.+|\.+$/g, '') || null : null;
  return {
    appBaseDomain,
    accountId: trimOptional(parsed.data.PLATFORM_HOSTING_ACCOUNT_ID),
    apiToken: trimOptional(parsed.data.PLATFORM_HOSTING_API_TOKEN),
  };
}

/**
 * Provider-agnostic hosting boundary.
 *
 * Users never choose, connect, or manage cloud providers directly; CloudChef routes git storage, builds,
 * live deployments, secrets, logs, and resource cleanup through an internal HostingProvider implementation
 * (starting with our own Cloudflare backend, with GCP Cloud Run or others plugging in behind the same interface).
 */
export interface HostingProvider {
  readonly id: HostingProviderId;
  resolveRuntime(args: {
    request: Request;
    env: Env;
    userId: string;
    connectionId: string;
    subject?: string;
    requireMember?: boolean;
  }): Promise<ResolvedRuntime | { refusal: string; status: number }>;
  openOperations(args: {
    env: Env;
    connection: Pick<CloudflareConnection, 'accountId' | 'credentialHandle'>;
  }): Promise<ProjectOperationsApi>;
  appBaseDomain(env: Env): string | null;
}
