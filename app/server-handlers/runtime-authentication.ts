import * as z from 'zod/mini';
import { InvalidJsonBodyError, PayloadTooLargeError, readJsonBodyWithLimit } from '~/lib/bounded-body';
import { canUseConnection } from '~/lib/cloudflare/data/organization-access.server';
import { constantTimeEqual } from '~/lib/constant-time-equal';
import {
  findActiveCloudflareConnection,
  type CloudflareConnection,
} from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import { isPlatformHostConnection, isPlatformHostingAccount, readPlatformHostingConfig } from '~/lib/.server/hosting';
import { readRuntimeIdentityHeaders, type RuntimeIdentity } from '~/lib/.server/cloudflare/runtime-identity-headers';

type AuthenticatedRuntimeRequest<T> = {
  body: T;
  identity: RuntimeIdentity;
  connection: CloudflareConnection;
  credentialHandle: string | null;
  isPlatformHost: boolean;
};

/**
 * Verifies that `projectConnectionId` belongs to the authenticated runtime's own hosting account, returning
 * the project's connection (so permission & collaboration checks run against the project's own space).
 */
export async function connectionMatchesRuntimeAccount(
  db: D1Database,
  runtimeConnection: CloudflareConnection,
  projectConnectionId: string,
): Promise<CloudflareConnection | null> {
  if (projectConnectionId === runtimeConnection.id) {
    return runtimeConnection;
  }
  const projectConnection = await findActiveCloudflareConnection(db, projectConnectionId);
  if (!projectConnection || projectConnection.accountId !== runtimeConnection.accountId) {
    return null;
  }
  return projectConnection;
}

/**
 * A runtime route's request, once the account runtime has proven who it is. The runtime names itself in
 * headers (`runtimeIdentityHeaders`) and is authenticated before its body, up to `maxBytes`, is read.
 */
export async function readAuthenticatedRuntimeRequest<T>(
  env: Env,
  request: Request,
  schema: z.ZodMiniType<T>,
  options: { maxBytes: number; label: string; invalid: string; allowAccountPublicReader?: boolean },
): Promise<AuthenticatedRuntimeRequest<T> | Response> {
  const identity = readRuntimeIdentityHeaders(request.headers);
  if (!identity) {
    return credentialResponse({ error: options.invalid }, 400);
  }
  const authenticated = await authenticateRuntime(env, request, identity, {
    allowAccountPublicReader: options.allowAccountPublicReader === true,
  });
  if (authenticated instanceof Response) {
    return authenticated;
  }
  const body = await readRuntimeBody(request, schema, options);
  if (body instanceof Response) {
    return body;
  }
  return { body, identity, ...authenticated };
}

async function readRuntimeBody<T>(
  request: Request,
  schema: z.ZodMiniType<T>,
  options: { maxBytes: number; label: string; invalid: string },
): Promise<T | Response> {
  try {
    return schema.parse(await readJsonBodyWithLimit(request, options.maxBytes, options.label));
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return credentialResponse({ error: error.message }, 413);
    }
    if (error instanceof InvalidJsonBodyError || error instanceof z.core.$ZodError) {
      return credentialResponse({ error: options.invalid }, 400);
    }
    throw error;
  }
}

/**
 * An account runtime proving who it is: its secret, derived from the account, connection, and connection
 * generation, must match. For member actions (`allowAccountPublicReader` not set), the actor must still be
 * an unpaused member of the connection's space.
 */
async function authenticateRuntime(
  env: Env,
  request: Request,
  identity: RuntimeIdentity,
  options: { allowAccountPublicReader?: boolean } = {},
): Promise<{ connection: CloudflareConnection; credentialHandle: string | null; isPlatformHost: boolean } | Response> {
  const encryptionKey = env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY;
  const bearer = readBearerToken(request);
  if (!encryptionKey || !bearer || identity.runtimeKind !== 'account') {
    return credentialResponse({ error: 'Unauthorized.' }, 401);
  }
  const connection = await findActiveCloudflareConnection(env.DB, identity.connectionId);
  const config = readPlatformHostingConfig(env);
  const hasPlatformToken = Boolean(
    connection && config.apiToken && (!config.accountId || config.accountId === connection.accountId),
  );
  if (
    !connection ||
    connection.generation !== identity.connectionGeneration ||
    (!connection.credentialHandle && !hasPlatformToken)
  ) {
    return credentialResponse({ error: 'Unauthorized.' }, 401);
  }
  let expected: string;
  try {
    expected = await deriveAccountRuntimeSecret({
      encryptionKeyBase64: encryptionKey,
      accountId: connection.accountId,
      connectionId: connection.id,
      connectionGeneration: identity.connectionGeneration,
    });
  } catch {
    console.error('Unable to derive the runtime credential');
    return credentialResponse({ error: 'Hosting runtime is unavailable.' }, 503);
  }
  if (!constantTimeEqual(bearer, expected)) {
    return credentialResponse({ error: 'Unauthorized.' }, 401);
  }
  const isPlatformHost =
    (await isPlatformHostConnection(env.DB, connection.id)) ||
    (await isPlatformHostingAccount(env.DB, connection.accountId));
  if (
    options.allowAccountPublicReader !== true &&
    !isPlatformHost &&
    !(await canUseConnection(env.DB, identity.userId, connection))
  ) {
    return credentialResponse({ error: 'Unauthorized.' }, 401);
  }
  return { connection, credentialHandle: connection.credentialHandle, isPlatformHost };
}

function readBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice(7);
  return token.length >= 32 && token.length <= 512 ? token : null;
}

function credentialResponse(body: Record<string, string>, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
