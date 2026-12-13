import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import * as z from 'zod/mini';
import { ACCOUNT_RUNTIME_SHA256, ACCOUNT_RUNTIME_SOURCE } from '~/generated/account-runtime.generated';
import { abortableSleep } from '~/lib/abortable-sleep';
import { sha256Hex } from '~/lib/hex-digest';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { waitForAccountRuntimeReadiness } from '~/lib/.server/cloudflare/account-runtime-readiness';
import { findAccountRuntime, upsertAccountRuntime } from '~/lib/.server/cloudflare/account-runtime-repository';
import { deriveAccountRuntimeSecret } from '~/lib/.server/cloudflare/account-runtime-secret';
import {
  requireActiveCloudflareConnection,
  type CloudflareConnection,
} from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { missingCoreOAuthScopes } from '~/lib/.server/cloudflare/cloudflare-oauth-scope-manifest';
import { openConnectionAccountApi } from '~/lib/.server/cloudflare/connection-account-api';
import { readPlatformHostingConfig, type PlatformHostingEnv } from '~/lib/.server/hosting/types';
import type { UserCloudflareAccountApi } from '~/lib/.server/cloudflare/user-account-api';
import {
  changeAccountRuntimeUpgradeWindow,
  claimAccountRuntimeUpgradeWindow,
  RuntimeSecretRefusedError,
  RuntimeUpgradeWindowRefusedError,
} from '~/lib/.server/cloudflare/account-runtime-upgrade-window';

type ProvisioningParams = {
  connectionId: string;
  connectionGeneration: number;
};

const provisioningErrorSchema = z.object({
  status: z.literal('error'),
  errorCode: z.enum(['workspace_plan_required', 'workspace_eligibility_unknown', 'workspace_preparation_failed']),
  upgradeUrl: z.nullable(z.string()),
});

type ProvisioningError = z.infer<typeof provisioningErrorSchema>;

const redeployedFailureSchema = z.object({ status: z.literal('error'), redeployed: z.literal(true) });

export type AccountRuntimeProvisioningResult =
  { status: 'ready' } | { status: 'deferred' } | (ProvisioningError & { redeployed?: true });

export type AccountRuntimeProvisioningLaunchResult = { status: 'preparing' } | ProvisioningError;

const STEP_CONFIG = {
  retries: { limit: 5, delay: '10 seconds', backoff: 'exponential' },
  timeout: '10 minutes',
} as const;
const LONG_STEP_CONFIG = {
  retries: { limit: 7, delay: '15 seconds', backoff: 'exponential' },
  timeout: '30 minutes',
} as const;

const UPGRADE_FIRST_WAIT_MS = 30_000;
const UPGRADE_LONGEST_WAIT_MS = 2 * 60_000;
const UPGRADE_MAX_WAIT_MS = 60 * 60_000;
const EARLIER_GENERATION_MAX_WAIT_MS = 15 * 60_000;
const UPGRADE_WINDOW_RENEWAL_MS = 60_000;

export type AccountRuntimeProvisioningStep = {
  do<T>(name: string, config: typeof STEP_CONFIG | typeof LONG_STEP_CONFIG, operation: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: number): Promise<void>;
};

type DeployAttempt =
  | { status: 'deployed'; builderNamespaceId: string; windowed?: false }
  | { status: 'busy'; checkedAt: number; waitMs: number };

type HeldStepAttempt = { status: 'done' } | { status: 'busy'; checkedAt: number; waitMs: number };

type ProvisioningAccountApi = Pick<
  UserCloudflareAccountApi,
  | 'readWorkspaceContainersEntitlement'
  | 'getWorkersSubdomain'
  | 'deployAccountRuntimeWorker'
  | 'enableWorkerSubdomain'
  | 'ensureWorkspaceRuntimeContainer'
>;

export type AccountRuntimeProvisioningDependencies = {
  requireConnection: typeof requireActiveCloudflareConnection;
  openAccountApi(env: Env, connection: CloudflareConnection): Promise<ProvisioningAccountApi>;
  deriveSecret: typeof deriveAccountRuntimeSecret;
  waitForReadiness: typeof waitForAccountRuntimeReadiness;
  upsertRuntime: typeof upsertAccountRuntime;
  findRuntime: typeof findAccountRuntime;
  claimUpgradeWindow: typeof claimAccountRuntimeUpgradeWindow;
  changeUpgradeWindow: typeof changeAccountRuntimeUpgradeWindow;
};

const defaultDependencies: AccountRuntimeProvisioningDependencies = {
  requireConnection: requireActiveCloudflareConnection,
  openAccountApi: openConnectionAccountApi,
  deriveSecret: deriveAccountRuntimeSecret,
  waitForReadiness: waitForAccountRuntimeReadiness,
  upsertRuntime: upsertAccountRuntime,
  findRuntime: findAccountRuntime,
  claimUpgradeWindow: claimAccountRuntimeUpgradeWindow,
  changeUpgradeWindow: changeAccountRuntimeUpgradeWindow,
};

/** The one thin runtime Worker name for a connected Cloudflare account. */
export async function accountRuntimeWorkerName(connection: { accountId: string; id: string }): Promise<string> {
  const suffix = (await sha256Hex(`${connection.accountId}:${connection.id}`)).slice(0, 16);
  return `cloudchef-account-${suffix}`;
}

export function connectionProvisionsAccountRuntime(
  connection: CloudflareConnection,
  connectionGeneration: number,
  env?: PlatformHostingEnv,
): boolean {
  if (connection.generation !== connectionGeneration) {
    return false;
  }
  if (env) {
    const config = readPlatformHostingConfig(env);
    if (config.apiToken && (!config.accountId || config.accountId === connection.accountId)) {
      return true;
    }
  }
  return connection.credentialHandle !== null && missingCoreOAuthScopes(connection.grantedOAuthScopes).length === 0;
}

export function isCurrentAccountRuntime(runtime: { runtimeVersion: string; imageDigest: string }): boolean {
  return runtime.runtimeVersion === ACCOUNT_RUNTIME_SHA256 && runtime.imageDigest === ACCOUNT_RUNTIME_IMAGE;
}

async function provisioningInstanceId(params: ProvisioningParams): Promise<string> {
  return `account-${await sha256Hex(
    `${params.connectionId}\0${params.connectionGeneration}\0${ACCOUNT_RUNTIME_SHA256}\0${ACCOUNT_RUNTIME_IMAGE}`,
  )}`;
}

async function createOrGetInstance(args: {
  env: Pick<Env, 'ACCOUNT_RUNTIME_PROVISIONING'>;
  connectionId: string;
  connectionGeneration: number;
}): Promise<'created' | WorkflowInstance> {
  const params: ProvisioningParams = {
    connectionId: args.connectionId,
    connectionGeneration: args.connectionGeneration,
  };
  const id = await provisioningInstanceId(params);
  try {
    const { created } = await args.env.ACCOUNT_RUNTIME_PROVISIONING.createBatch({
      instances: [{ id, params, retention: { successRetention: '1 day', errorRetention: '1 day' } }],
    });
    if (created.length > 0) {
      return 'created';
    }
  } catch {
    // Existing workflow instance for this connection generation and runtime build.
  }
  return args.env.ACCOUNT_RUNTIME_PROVISIONING.get(id);
}

function provisioningErrorOutput(status: InstanceStatus): ProvisioningError | null {
  const parsed = provisioningErrorSchema.safeParse(status.output);
  return parsed.success ? parsed.data : null;
}

/** Start or inspect provisioning of a connection's single account runtime. */
export async function startAccountRuntimeProvisioning(args: {
  env: Pick<Env, 'ACCOUNT_RUNTIME_PROVISIONING'>;
  connectionId: string;
  connectionGeneration: number;
  retry?: boolean;
  isReady: () => Promise<boolean>;
}): Promise<AccountRuntimeProvisioningLaunchResult> {
  const instance = await createOrGetInstance(args);
  if (instance === 'created') {
    return { status: 'preparing' };
  }
  const status = await instance.status();
  const error = provisioningErrorOutput(status);
  if (args.retry && (status.status === 'errored' || status.status === 'terminated' || error)) {
    await instance.restart();
    return { status: 'preparing' };
  }
  if (error) {
    return error;
  }
  if (status.status === 'complete') {
    if (!(await args.isReady())) {
      await instance.restart();
    }
    return { status: 'preparing' };
  }
  return status.status === 'errored' || status.status === 'terminated'
    ? { status: 'error', errorCode: 'workspace_preparation_failed', upgradeUrl: null }
    : { status: 'preparing' };
}

export type AccountRuntimeSweepOutcome = 'started' | 'restarted' | 'running' | 'left';

export async function sweepAccountRuntimeProvisioning(args: {
  env: Pick<Env, 'ACCOUNT_RUNTIME_PROVISIONING'>;
  connectionId: string;
  connectionGeneration: number;
  restartFailed: boolean;
  isCurrent: () => Promise<boolean>;
}): Promise<AccountRuntimeSweepOutcome> {
  const instance = await createOrGetInstance(args);
  if (instance === 'created') {
    return 'started';
  }
  const status = await instance.status();
  if (status.status === 'errored' || status.status === 'terminated' || provisioningErrorOutput(status)) {
    const redeployed = redeployedFailureSchema.safeParse(status.output).success;
    if (!args.restartFailed && !redeployed) {
      return 'left';
    }
    await instance.restart();
    return 'restarted';
  }
  if (status.status !== 'complete') {
    return 'running';
  }
  if (await args.isCurrent()) {
    return 'left';
  }
  await instance.restart();
  return 'restarted';
}

export class AccountRuntimeProvisioningWorkflow extends WorkflowEntrypoint<Env, ProvisioningParams> {
  override async run(
    event: Readonly<WorkflowEvent<ProvisioningParams>>,
    step: WorkflowStep,
  ): Promise<AccountRuntimeProvisioningResult> {
    return runAccountRuntimeProvisioningWorkflow({ env: this.env, event, step });
  }
}

export async function runAccountRuntimeProvisioningWorkflow(args: {
  env: Env;
  event: { payload: ProvisioningParams; instanceId: string };
  step: AccountRuntimeProvisioningStep;
  dependencies?: AccountRuntimeProvisioningDependencies;
}): Promise<AccountRuntimeProvisioningResult> {
  let redeployed = false;
  try {
    const dependencies = args.dependencies ?? defaultDependencies;
    const params = args.event.payload;
    const connection = await expectedConnection(args.env, params, dependencies);
    const accountApi = await dependencies.openAccountApi(args.env, connection);
    const workerName = await accountRuntimeWorkerName(connection);

    const inspection = await args.step.do('inspect account', STEP_CONFIG, async () => {
      const entitlement = await accountApi.readWorkspaceContainersEntitlement();
      if (entitlement.status !== 'entitled') {
        return entitlement;
      }
      return { status: 'entitled' as const, workersSubdomain: await accountApi.getWorkersSubdomain() };
    });
    if (inspection.status === 'plan_required') {
      return { status: 'error', errorCode: 'workspace_plan_required', upgradeUrl: inspection.upgradeUrl };
    }
    if (inspection.status === 'undetermined') {
      return { status: 'error', errorCode: 'workspace_eligibility_unknown', upgradeUrl: null };
    }

    const endpoint = `https://${workerName}.${inspection.workersSubdomain}.workers.dev`;
    const secretForGeneration = (connectionGeneration: number) =>
      dependencies.deriveSecret({
        encryptionKeyBase64: args.env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY,
        accountId: connection.accountId,
        connectionId: connection.id,
        connectionGeneration,
      });
    const controlPlaneSecret = await secretForGeneration(params.connectionGeneration);

    const upgradeStartedAt = await args.step.do('inspect live account runtime', STEP_CONFIG, async () => {
      const live = await dependencies.findRuntime(args.env.DB, connection.id);
      return live && live.endpoint === endpoint ? Date.now() : null;
    });

    let builderNamespaceId: string;
    let windowed = upgradeStartedAt !== null;
    for (let attempt = 0; ; attempt += 1) {
      const outcome: DeployAttempt = await args.step.do(
        `deploy account runtime Worker (attempt ${attempt + 1})`,
        STEP_CONFIG,
        async () => {
          await expectedConnection(args.env, params, dependencies);
          let windowedAttempt = upgradeStartedAt !== null;
          if (upgradeStartedAt !== null) {
            const waitMs = await waitBeforeUpgrade({
              dependencies,
              db: args.env.DB,
              params,
              endpoint,
              controlPlaneSecret,
              secretForGeneration,
              holder: args.event.instanceId,
              attempt,
              upgradeStartedAt,
            });
            if (waitMs === 'unwindowed') {
              windowedAttempt = false;
            } else if (waitMs !== null) {
              return { status: 'busy', checkedAt: Date.now(), waitMs };
            }
          }
          const deployed = await accountApi.deployAccountRuntimeWorker({
            workerName,
            source: ACCOUNT_RUNTIME_SOURCE,
            controlPlaneSecret,
            runtimeVersion: ACCOUNT_RUNTIME_SHA256,
            connectionId: connection.id,
            connectionGeneration: connection.generation,
          });
          return windowedAttempt
            ? { status: 'deployed', builderNamespaceId: deployed.builderNamespaceId }
            : { status: 'deployed', builderNamespaceId: deployed.builderNamespaceId, windowed: false };
        },
      );
      if (outcome.status === 'deployed') {
        builderNamespaceId = outcome.builderNamespaceId;
        windowed &&= outcome.windowed !== false;
        redeployed = true;
        break;
      }
      if (upgradeStartedAt !== null && outcome.checkedAt - upgradeStartedAt >= UPGRADE_MAX_WAIT_MS) {
        console.warn({ event: 'account_runtime_upgrade_deferred', reason: 'builds_busy', attempts: attempt + 1 });
        return { status: 'deferred' };
      }
      await args.step.sleep(`wait for idle builds (attempt ${attempt + 1})`, outcome.waitMs);
    }

    const window = {
      endpoint,
      controlPlaneSecret,
      targetVersion: ACCOUNT_RUNTIME_SHA256,
      holder: args.event.instanceId,
    };

    const heldStep = async (
      name: string,
      config: typeof STEP_CONFIG | typeof LONG_STEP_CONFIG,
      operation: () => Promise<void>,
      prepare: () => Promise<void> = async () => undefined,
    ): Promise<void> => {
      if (!windowed) {
        await args.step.do(name, config, async () => {
          await prepare();
          await operation();
        });
        return;
      }
      for (let attempt = 0; ; attempt += 1) {
        const outcome = await args.step.do<HeldStepAttempt>(`${name} (attempt ${attempt + 1})`, config, async () => {
          await prepare();
          try {
            await whileHoldingUpgradeWindow(dependencies, window, operation);
          } catch (error) {
            if (!(error instanceof RuntimeUpgradeWindowRefusedError)) {
              throw error;
            }
            return { status: 'busy', checkedAt: Date.now(), waitMs: upgradeWaitMs(attempt) };
          }
          return { status: 'done' };
        });
        if (outcome.status === 'done') {
          return;
        }
        await args.step.sleep(`wait for idle builds to ${name} (attempt ${attempt + 1})`, outcome.waitMs);
      }
    };

    await heldStep(
      'enable account runtime subdomain',
      STEP_CONFIG,
      async () => undefined,
      async () => {
        await accountApi.enableWorkerSubdomain(workerName);
      },
    );

    await heldStep('deploy builder container', LONG_STEP_CONFIG, async () => {
      await accountApi.ensureWorkspaceRuntimeContainer({
        applicationName: `${workerName}-builder`,
        namespaceId: builderNamespaceId,
      });
    });

    await heldStep('wait for account runtime', LONG_STEP_CONFIG, async () => {
      await dependencies.waitForReadiness({
        endpoint,
        controlPlaneSecret,
        runtimeVersion: ACCOUNT_RUNTIME_SHA256,
      });
    });

    if (windowed) {
      await args.step.do('release upgrade window', STEP_CONFIG, async () => {
        await dependencies.changeUpgradeWindow({ ...window, change: 'release' }).catch(() => {
          console.warn({ event: 'account_runtime_upgrade_window_release_failed' });
        });
      });
    }

    await args.step.do('mark account runtime ready', STEP_CONFIG, async () => {
      await expectedConnection(args.env, params, dependencies);
      await dependencies.upsertRuntime({
        db: args.env.DB,
        connectionId: connection.id,
        connectionGeneration: connection.generation,
        workerName,
        endpoint,
        runtimeVersion: ACCOUNT_RUNTIME_SHA256,
        imageDigest: ACCOUNT_RUNTIME_IMAGE,
        protocolVersion: ACCOUNT_RUNTIME_PROTOCOL_VERSION,
      });
    });

    return { status: 'ready' };
  } catch (error) {
    console.error('Account runtime provisioning failed', error instanceof Error ? error.message : 'Unknown error');
    return redeployed
      ? { status: 'error', errorCode: 'workspace_preparation_failed', upgradeUrl: null, redeployed: true }
      : { status: 'error', errorCode: 'workspace_preparation_failed', upgradeUrl: null };
  }
}

async function waitBeforeUpgrade(args: {
  dependencies: AccountRuntimeProvisioningDependencies;
  db: D1Database;
  params: ProvisioningParams;
  endpoint: string;
  controlPlaneSecret: string;
  secretForGeneration: (connectionGeneration: number) => Promise<string>;
  holder: string;
  attempt: number;
  upgradeStartedAt: number;
}): Promise<number | null | 'unwindowed'> {
  const live = await args.dependencies.findRuntime(args.db, args.params.connectionId);
  const claim = (controlPlaneSecret: string) =>
    args.dependencies.claimUpgradeWindow({
      endpoint: args.endpoint,
      controlPlaneSecret,
      targetVersion: ACCOUNT_RUNTIME_SHA256,
      holder: args.holder,
    });
  const claimWithEitherSecret = async (earlierSecret: string) => {
    for (const secret of [earlierSecret, args.controlPlaneSecret]) {
      try {
        return await claim(secret);
      } catch (error) {
        if (!(error instanceof RuntimeSecretRefusedError)) {
          throw error;
        }
      }
    }
    return null;
  };
  const earlierGeneration = live !== null && live.connectionGeneration !== args.params.connectionGeneration;
  const window = earlierGeneration
    ? await claimWithEitherSecret(await args.secretForGeneration(live.connectionGeneration))
    : await claim(args.controlPlaneSecret);
  if (!window) {
    return 'unwindowed';
  }
  if (window.status === 'granted') {
    return null;
  }
  let waitMs = upgradeWaitMs(args.attempt);
  if (earlierGeneration) {
    const waitedMs = Date.now() - args.upgradeStartedAt;
    if (waitedMs >= EARLIER_GENERATION_MAX_WAIT_MS) {
      return 'unwindowed';
    }
    waitMs = Math.min(waitMs, EARLIER_GENERATION_MAX_WAIT_MS - waitedMs);
  }
  return waitMs;
}

function upgradeWaitMs(attempt: number): number {
  return Math.min(UPGRADE_FIRST_WAIT_MS * 2 ** Math.min(attempt, 6), UPGRADE_LONGEST_WAIT_MS);
}

async function whileHoldingUpgradeWindow<T>(
  dependencies: Pick<AccountRuntimeProvisioningDependencies, 'changeUpgradeWindow'>,
  window: { endpoint: string; controlPlaneSecret: string; targetVersion: string; holder: string },
  operation: () => Promise<T>,
): Promise<T> {
  await dependencies.changeUpgradeWindow({ ...window, change: 'hold' });
  const settled = new AbortController();
  const renewals = (async () => {
    for (;;) {
      await abortableSleep(UPGRADE_WINDOW_RENEWAL_MS, settled.signal);
      if (settled.signal.aborted) {
        return;
      }
      await dependencies.changeUpgradeWindow({ ...window, change: 'hold' }).catch(() => undefined);
    }
  })();
  try {
    return await operation();
  } finally {
    settled.abort();
    await renewals;
  }
}

async function expectedConnection(
  env: Env,
  params: ProvisioningParams,
  dependencies: Pick<AccountRuntimeProvisioningDependencies, 'requireConnection'>,
): Promise<CloudflareConnection> {
  if (!env.CLOUDFLARE_CREDENTIAL_ENCRYPTION_KEY) {
    throw new Error('Cloudflare credential encryption is not configured.');
  }
  const connection = await dependencies.requireConnection(env.DB, params.connectionId);
  if (!connectionProvisionsAccountRuntime(connection, params.connectionGeneration, env)) {
    throw new Error('The Cloudflare connection cannot provision an account runtime.');
  }
  return connection;
}
