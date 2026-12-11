import type { RuntimeConnectionIdentity } from './cloudflare-api-runtime-identity';
import { runtimeIdentityHeaders } from './runtime-identity-headers';

const RUNTIME_ROUTE_TIMEOUT_MS = 30_000;

type AccountRuntimeClientEnv = {
  CLOUDCHEF_CONTROL_PLANE_ENDPOINT: string;
  CONTROL_PLANE_SECRET: string;
};

type AccountRuntimeIdentity = Pick<
  RuntimeConnectionIdentity,
  'userId' | 'connectionId' | 'connectionGeneration' | 'runtimeKind'
>;

type RuntimeRouteValue = string | number | boolean | null | undefined;
type RuntimeRouteBody = Record<string, RuntimeRouteValue | string[] | Record<string, RuntimeRouteValue>[]>;

/** The control plane's runtime-facing routes, authenticated with the account runtime's own secret. */
type RuntimeRoute =
  | 'runtime-projects/open'
  | 'runtime-projects/imported'
  | 'runtime-projects/abandon-import'
  | 'runtime-projects/register-import'
  | 'runtime-projects/register-upload'
  | 'runtime-projects/name'
  | 'runtime-projects/status'
  | 'runtime-projects/site'
  | 'runtime-projects/deployments/claim'
  | 'runtime-projects/deployments/retry'
  | 'runtime-projects/deployments/report'
  | 'runtime-projects/deployments/credential'
  | 'runtime-projects/deletable'
  | 'runtime-projects/main-rewrite'
  | 'runtime-projects/main-rewritten'
  | 'runtime-projects/main-pushed'
  | 'runtime-projects/deleted'
  | 'runtime-projects/member';

/**
 * Calls one of the control plane's runtime routes as this account runtime, carrying `body` as JSON.
 */
export function postRuntimeRoute(
  env: AccountRuntimeClientEnv,
  identity: AccountRuntimeIdentity,
  route: RuntimeRoute,
  body: RuntimeRouteBody = {},
  timeoutMs = RUNTIME_ROUTE_TIMEOUT_MS,
): Promise<Response> {
  return fetch(runtimeRouteEndpoint(env.CLOUDCHEF_CONTROL_PLANE_ENDPOINT, route), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.CONTROL_PLANE_SECRET}`,
      'content-type': 'application/json',
      ...runtimeIdentityHeaders(identity),
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function runtimeRouteEndpoint(value: string, route: RuntimeRoute): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(`/api/cloudflare/${route}`, value);
  } catch {
    throw new Error('The CloudChef control-plane endpoint is invalid.');
  }
  if (endpoint.protocol !== 'https:' && endpoint.hostname !== 'localhost' && endpoint.hostname !== '127.0.0.1') {
    throw new Error('The CloudChef control-plane endpoint must use HTTPS.');
  }
  return endpoint;
}
