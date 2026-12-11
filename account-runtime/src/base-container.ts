import { ACCOUNT_RUNTIME_MANAGED_IMAGE } from '../../app/lib/.server/cloudflare/account-runtime-image';
import { sha256Hex } from '../../app/lib/hex-digest';
import { ContainerProcesses, waitForContainerExec } from './container-process';
import { shellQuote } from './shell-quote';

/**
 * The slim base every ProjectBuilder container starts from under the `durable_object` policy.
 * Unlike the retired workspace container, it carries no computerd, no FUSE, and no tmux —
 * only Node, pnpm, git, cf, and the standard shell/archive utilities a build uses.
 */

const BASE_NODE_VERSION = '26.14.0';
const BASE_NODE_SHA256 = '9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1';
export const BASE_PNPM_VERSION = '12.28.0';
const BASE_CF_CLI_VERSION = '1.0.0';

const BASE_SYSTEM_PACKAGES = [
  'ca-certificates',
  'coreutils',
  'curl',
  'findutils',
  'git',
  'jq',
  'libatomic1',
  'passwd',
  'procps',
  'tar',
  'unzip',
  'util-linux',
  'xz-utils',
  'zip',
] as const;

const BASE_KEY_FILE = '/opt/cloudchef/base-container-key';

/**
 * The builder's idle entrypoint: collects orphaned child processes while build steps run via `exec`.
 */
export const IDLE_ENTRYPOINT = [
  '/bin/bash',
  '-c',
  'trap "exit 0" TERM INT; while :; do sleep 3600 & wait $!; done',
] as const;

const BASE_CONTAINER_EXEC_READY_TIMEOUT_MS = 2 * 60_000;
const BASE_SETUP_TIMEOUT_MS = 10 * 60_000;

/** Cloudflare keeps a container snapshot for 30 days after creation or last restore. */
export const BASE_SNAPSHOT_USABLE_MS = 29 * 24 * 60 * 60_000;

/** Lease duration for the single start allowed to take the base snapshot. */
export const BASE_SETUP_CLAIM_LEASE_MS = BASE_SETUP_TIMEOUT_MS + 5 * 60_000;

/** Minimal environment passed to builder container commands. */
export const BUILDER_CONTAINER_COMMAND_ENV = {
  HOME: '/root',
  npm_config_verify_deps_before_run: 'false',
  CF_SEND_TELEMETRY: 'false',
} as const;

function strictScript(lines: readonly string[]): string {
  return ['set -euo pipefail', ...lines].join('\n');
}

function baseSetupCommands(): string[] {
  const node = `node-v${BASE_NODE_VERSION}-linux-x64`;
  const cfRoot = '/opt/cloudchef/cf';
  const npmFlags = '--ignore-scripts --no-audit --no-fund --loglevel=error --registry=https://registry.npmjs.org/';
  return [
    'export DEBIAN_FRONTEND=noninteractive',
    'apt-get update -qq',
    `apt-get install -y -qq --no-install-recommends ${BASE_SYSTEM_PACKAGES.join(' ')} >/dev/null`,
    'rm -rf /var/lib/apt/lists/*',
    'work="$(mktemp -d)"',
    `curl -fsSL --retry 3 -o "$work/node.tar.xz" ${shellQuote(`https://nodejs.org/dist/v${BASE_NODE_VERSION}/${node}.tar.xz`)}`,
    `echo ${shellQuote(`${BASE_NODE_SHA256}  `)}"$work/node.tar.xz" | sha256sum -c --quiet -`,
    'rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/include/node',
    'rm -f /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack',
    'tar -xJf "$work/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner',
    'rm -f /usr/local/CHANGELOG.md /usr/local/LICENSE /usr/local/README.md',
    `test "$(node --version)" = ${shellQuote(`v${BASE_NODE_VERSION}`)}`,
    `npm install --global pnpm@${BASE_PNPM_VERSION} ${npmFlags} >/dev/null`,
    `test "$(pnpm --version)" = ${shellQuote(BASE_PNPM_VERSION)}`,
    `mkdir -p ${shellQuote(cfRoot)}`,
    `npm install --prefix ${shellQuote(cfRoot)} --no-save --omit=optional ${npmFlags} cf@${BASE_CF_CLI_VERSION} >/dev/null`,
    `test -x ${shellQuote(`${cfRoot}/node_modules/.bin/cf`)}`,
    'mkdir -p /opt/cloudchef/pnpm-store',
    'rm -rf "$work" /root/.npm /root/.cache',
  ];
}

function baseSetupScript(key: string): string {
  return strictScript([...baseSetupCommands(), `printf %s ${shellQuote(key)} > ${shellQuote(BASE_KEY_FILE)}`]);
}

let baseKey: Promise<string> | null = null;

function baseSnapshotKey(): Promise<string> {
  baseKey ??= sha256Hex(`${ACCOUNT_RUNTIME_MANAGED_IMAGE}\0${strictScript(baseSetupCommands())}`).then(
    (digest) => `${ACCOUNT_RUNTIME_MANAGED_IMAGE}@builder-${digest}`,
  );
  return baseKey;
}

export type BaseSnapshotRecord = { snapshotId: string | null; refreshedAt: number | null };

type BaseStartPlan = { kind: 'restore'; snapshotId: string } | { kind: 'setup' };

function chooseBaseStart(record: BaseSnapshotRecord | null, now: number): BaseStartPlan {
  if (record?.snapshotId && record.refreshedAt !== null && now - record.refreshedAt < BASE_SNAPSHOT_USABLE_MS) {
    return { kind: 'restore', snapshotId: record.snapshotId };
  }
  return { kind: 'setup' };
}

/** Storage adapter for the runtime's single base snapshot handle (backed by AccountCoordinator DO SQLite). */
export type BaseSnapshotStorage = {
  findSnapshot(key: string): Promise<BaseSnapshotRecord | null>;
  claimSnapshot(key: string, holder: string, now: number): Promise<boolean>;
  recordSnapshot(key: string, holder: string, snapshot: { id: string; size: number }, now: number): Promise<boolean>;
  releaseSnapshot(key: string, holder: string): Promise<void>;
  refreshSnapshot(key: string, snapshotId: string, now: number): Promise<void>;
  discardSnapshot(key: string, snapshotId: string): Promise<void>;
};

type BaseContainer = Pick<Container, 'start' | 'exec' | 'snapshotContainer' | 'destroy' | 'running'>;

type BaseContainerStartOptions = {
  entrypoint: readonly string[];
  env: Record<string, string>;
  enableInternet: boolean;
  instance: NonNullable<ContainerStartupOptions['instance']>;
};

export type BaseContainerStart = { source: 'snapshot' | 'setup'; snapshotTaken: boolean };

export async function startBaseContainer(args: {
  container: BaseContainer;
  store: BaseSnapshotStorage;
  holder: string;
  options: BaseContainerStartOptions;
  now?: () => number;
}): Promise<BaseContainerStart> {
  const now = args.now ?? Date.now;
  const key = await baseSnapshotKey();
  const { container, store } = args;
  const common: Omit<ContainerStartupOptions, 'image' | 'containerSnapshot'> = {
    entrypoint: [...args.options.entrypoint],
    enableInternet: args.options.enableInternet,
    env: args.options.env,
    instance: args.options.instance,
  };
  const plan = chooseBaseStart(await store.findSnapshot(key), now());
  if (plan.kind === 'restore') {
    try {
      container.start({ ...common, containerSnapshot: { id: plan.snapshotId } });
      await waitForContainerExec(container, BASE_CONTAINER_EXEC_READY_TIMEOUT_MS);
      if ((await readContainerText(container, ['cat', BASE_KEY_FILE])) !== key) {
        throw new Error('The restored container is not this release’s base.');
      }
      await store.refreshSnapshot(key, plan.snapshotId, now());
      return { source: 'snapshot', snapshotTaken: false };
    } catch (error) {
      console.warn({
        event: 'base_snapshot_restore_failed',
        error: error instanceof Error ? error.message : String(error),
      });
      await store.discardSnapshot(key, plan.snapshotId);
      if (container.running) {
        await container.destroy().catch(() => undefined);
      }
    }
  }
  container.start({ ...common, image: ACCOUNT_RUNTIME_MANAGED_IMAGE });
  await waitForContainerExec(container, BASE_CONTAINER_EXEC_READY_TIMEOUT_MS);
  await runBaseSetup(container, key);
  if (!(await store.claimSnapshot(key, args.holder, now()))) {
    return { source: 'setup', snapshotTaken: false };
  }
  try {
    const snapshot = await container.snapshotContainer({ name: `cloudchef-builder-${key.slice(-16)}` });
    const kept = await store.recordSnapshot(key, args.holder, snapshot, now());
    console.info({ event: 'base_snapshot_taken', size: snapshot.size, kept });
    return { source: 'setup', snapshotTaken: kept };
  } catch (error) {
    console.warn({ event: 'base_snapshot_failed', error: error instanceof Error ? error.message : String(error) });
    await store.releaseSnapshot(key, args.holder);
    return { source: 'setup', snapshotTaken: false };
  }
}

async function runBaseSetup(container: BaseContainer, key: string): Promise<void> {
  const startedAt = Date.now();
  const process = await new ContainerProcesses(
    async () => container,
    () => null,
  ).exec(['/bin/bash', '-c', baseSetupScript(key)], { timeout: BASE_SETUP_TIMEOUT_MS, env: { HOME: '/root' } });
  const output = await process.output({
    encoding: 'utf8',
    maxBytes: 8 * 1024,
    timeout: BASE_SETUP_TIMEOUT_MS + 30_000,
  });
  if (output.exitCode !== 0) {
    throw new Error(
      `The builder container's base setup ${output.timedOut ? 'did not finish in time' : `failed (exit ${output.exitCode})`}: ${output.stderr.trim().slice(-2_000)}`,
    );
  }
  console.info({ event: 'base_setup_completed', durationMs: Date.now() - startedAt });
}

async function readContainerText(container: Pick<Container, 'exec'>, command: string[]): Promise<string> {
  const process = await container.exec(command, { stdout: 'pipe', stderr: 'ignore' });
  const [code, text] = await Promise.all([process.exitCode, new Response(process.stdout).text()]);
  if (code !== 0) {
    throw new Error(`${command[0]} exited ${code}.`);
  }
  return text;
}
