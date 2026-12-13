import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import {
  connectionProvisionsAccountRuntime,
  isCurrentAccountRuntime,
  sweepAccountRuntimeProvisioning,
  type AccountRuntimeSweepOutcome,
} from '~/workflows/account-runtime-provisioning';
import { ACCOUNT_RUNTIME_IMAGE } from './account-runtime-image';
import { findAccountRuntime, listConnectionsNeedingAccountRuntime } from './account-runtime-repository';
import { findActiveCloudflareConnection } from './cloudflare-connection-repository';

const SWEEP_MAX_LAUNCHES = 10;
const SWEEP_INTERVAL_MS = 15 * 60_000;
const FAILED_RESTART_EVERY_SWEEPS = 4;

type AccountRuntimeSweepSummary = Record<AccountRuntimeSweepOutcome, number> & { skipped: number };

/**
 * Provisions an account runtime for every active Cloudflare connection that lacks one, and upgrades
 * outdated ready runtimes during quiet build windows.
 */
export async function sweepAccountRuntimes(args: {
  env: Pick<Env, 'DB' | 'ACCOUNT_RUNTIME_PROVISIONING'>;
  scheduledTime: number;
}): Promise<AccountRuntimeSweepSummary> {
  const summary: AccountRuntimeSweepSummary = { started: 0, restarted: 0, running: 0, left: 0, skipped: 0 };
  const sweep = Math.floor(args.scheduledTime / SWEEP_INTERVAL_MS);
  const candidates = await listConnectionsNeedingAccountRuntime(args.env.DB, {
    runtimeVersion: ACCOUNT_RUNTIME_SHA256,
    imageDigest: ACCOUNT_RUNTIME_IMAGE,
  });
  const restartFailed = sweep % FAILED_RESTART_EVERY_SWEEPS === 0;
  for (const candidate of candidates) {
    if (summary.started + summary.restarted >= SWEEP_MAX_LAUNCHES) {
      break;
    }
    try {
      const connection = await findActiveCloudflareConnection(args.env.DB, candidate.connectionId);
      if (!connection || !connectionProvisionsAccountRuntime(connection, candidate.connectionGeneration, args.env)) {
        summary.skipped += 1;
        continue;
      }
      const outcome = await sweepAccountRuntimeProvisioning({
        env: args.env,
        connectionId: candidate.connectionId,
        connectionGeneration: candidate.connectionGeneration,
        restartFailed,
        isCurrent: async () => {
          const runtime = await findAccountRuntime(args.env.DB, candidate.connectionId);
          return (
            runtime !== null &&
            runtime.connectionGeneration === candidate.connectionGeneration &&
            isCurrentAccountRuntime(runtime)
          );
        },
      });
      summary[outcome] += 1;
    } catch (error) {
      summary.skipped += 1;
      console.warn({
        event: 'account_runtime_sweep_failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  if (candidates.length > 0) {
    console.info({ event: 'account_runtime_sweep', candidates: candidates.length, ...summary });
  }
  return summary;
}

export async function sweepAccountRuntimesBestEffort(
  env: Pick<Env, 'DB' | 'ACCOUNT_RUNTIME_PROVISIONING'>,
  scheduledTime: number,
): Promise<void> {
  try {
    await sweepAccountRuntimes({ env, scheduledTime });
  } catch (error) {
    console.error('Account runtime sweep failed', error instanceof Error ? error.message : 'Unknown error');
  }
}
