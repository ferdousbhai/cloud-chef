/** Canonical Worker name of GhostBuild's shared managed platform runtime in the same Cloudflare account. */
export const PLATFORM_RUNTIME_WORKER_NAME = 'cloudchef-account-5d0a747e955a0d42';

export type AccountRuntimeTarget = {
  endpoint: string;
  token: string;
  workerName?: string;
};

/**
 * Sends a request to an account runtime Worker.
 * Uses the zero-hop Cloudflare Service Binding (`env.PLATFORM_RUNTIME`) whenever the target is the
 * shared managed platform runtime, avoiding DNS/TLS/public-egress latency while preserving identical
 * capability-token and Origin verification; falls back to HTTPS `fetch` for external runtimes and tests.
 */
export function fetchAccountRuntime(
  env: Partial<{ PLATFORM_RUNTIME: Pick<Fetcher, 'fetch'> }>,
  runtime: AccountRuntimeTarget,
  target: URL | string,
  init?: RequestInit,
): Promise<Response> {
  const url = target instanceof URL ? target : new URL(target, runtime.endpoint);
  if (env.PLATFORM_RUNTIME && runtime.workerName === PLATFORM_RUNTIME_WORKER_NAME) {
    return env.PLATFORM_RUNTIME.fetch(new Request(url, init));
  }
  return fetch(url, init);
}
