export type AccountRuntimeTarget = {
  endpoint: string;
  token: string;
};

/**
 * Sends a request to an account runtime Worker over its HTTPS `*.workers.dev` endpoint.
 *
 * Do NOT route this through a Cloudflare Service Binding from the `cloudchef` control-plane Worker:
 * account runtimes call back to `https://ghostbuild.dev/api/cloudflare/runtime-projects/*` over HTTPS
 * (`postRuntimeRoute`). When invoked via a Service Binding from `cloudchef` (which serves the
 * `ghostbuild.dev` Custom Domain), the runtime executes inside `cloudchef`'s same-zone Custom Domain
 * request context and Cloudflare blocks the loopback callback to `ghostbuild.dev` at the edge without
 * invoking `cloudchef`, causing HTTP 500 across git smart-HTTP, branches, MCP, and repository routes.
 */
export function fetchAccountRuntime(
  runtime: AccountRuntimeTarget,
  target: URL | string,
  init?: RequestInit,
): Promise<Response> {
  const url = target instanceof URL ? target : new URL(target, runtime.endpoint);
  return fetch(url, init);
}
