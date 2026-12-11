/**
 * The managed image every account-runtime builder container starts from under the `durable_object`
 * scheduling policy: Cloudflare's managed Debian trixie image. A container's first start installs
 * only what ProjectBuilder needs (Node, pnpm, git, cf) and keeps the filesystem as its base snapshot
 * in AccountCoordinator DO SQLite (`account-runtime/src/base-container.ts`).
 */
export const ACCOUNT_RUNTIME_MANAGED_IMAGE = 'cloudflare/debian-trixie';

export const ACCOUNT_RUNTIME_CONTAINER_SCHEDULING_POLICY = 'durable_object';

/** Recorded in `account_runtimes.image_digest` so policy/image changes trigger an upgrade. */
export const ACCOUNT_RUNTIME_IMAGE = `${ACCOUNT_RUNTIME_MANAGED_IMAGE} (${ACCOUNT_RUNTIME_CONTAINER_SCHEDULING_POLICY}, builder)`;
