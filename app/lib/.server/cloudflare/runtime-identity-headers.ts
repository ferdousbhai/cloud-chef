/**
 * Who a workspace runtime says it is, sent as headers on every call to the control plane's runtime
 * routes, beside the bearer secret that proves it. Headers, so the control plane can check the secret
 * before reading a body that may be megabytes long.
 */
const RUNTIME_USER_HEADER = 'X-CloudChef-User-Id';
const RUNTIME_CONNECTION_HEADER = 'X-CloudChef-Connection-Id';
const RUNTIME_GENERATION_HEADER = 'X-CloudChef-Connection-Generation';
const RUNTIME_KIND_HEADER = 'X-CloudChef-Runtime-Kind';

export type RuntimeIdentity = {
  userId: string;
  connectionId: string;
  connectionGeneration: number;
  /** Set by a per-account runtime (`account-runtime`), authenticated by the connection's secret. */
  runtimeKind?: 'account';
};

export function runtimeIdentityHeaders(identity: RuntimeIdentity) {
  return {
    [RUNTIME_USER_HEADER]: identity.userId,
    [RUNTIME_CONNECTION_HEADER]: identity.connectionId,
    [RUNTIME_GENERATION_HEADER]: String(identity.connectionGeneration),
    [RUNTIME_KIND_HEADER]: identity.runtimeKind === 'account' ? 'account' : 'workspace',
  };
}

/** The identity a request's headers name, or null when they are missing, partial, or malformed. */
export function readRuntimeIdentityHeaders(headers: Headers): RuntimeIdentity | null {
  const userId = headers.get(RUNTIME_USER_HEADER);
  const connectionId = headers.get(RUNTIME_CONNECTION_HEADER);
  const generation = headers.get(RUNTIME_GENERATION_HEADER);
  const kind = headers.get(RUNTIME_KIND_HEADER);
  if (
    !userId ||
    !connectionId ||
    !generation ||
    userId.length > 512 ||
    connectionId.length > 512 ||
    !/^[1-9]\d{0,14}$/.test(generation) ||
    (kind !== null && kind !== 'account' && kind !== 'workspace')
  ) {
    return null;
  }
  const identity: RuntimeIdentity = { userId, connectionId, connectionGeneration: Number(generation) };
  if (kind === 'account') {
    identity.runtimeKind = 'account';
  }
  return identity;
}
