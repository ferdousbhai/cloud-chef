import { readJsonBodyWithLimit } from '~/lib/bounded-body';
import * as z from 'zod/mini';

const MAX_UPGRADE_WINDOW_RESPONSE_BYTES = 1_024;
const UPGRADE_WINDOW_TIMEOUT_MS = 30_000;
const claimResponseSchema = z.union([
  z.strictObject({ granted: z.literal(true) }),
  z.strictObject({ granted: z.literal(false), busy: z.int().check(z.nonnegative()) }),
]);

/** Names the upgrade asking, so another cannot claim, renew or release the window it holds. */
const UPGRADE_WINDOW_HOLDER_HEADER = 'cloudchef-upgrade-holder';

function upgradeWindowHeaders(controlPlaneSecret: string, holder: string): HeadersInit {
  return {
    authorization: `Bearer ${controlPlaneSecret}`,
    'content-type': 'application/json',
    [UPGRADE_WINDOW_HOLDER_HEADER]: holder,
  };
}

type AccountRuntimeUpgradeWindow = { status: 'granted' } | { status: 'busy'; busy: number };

/**
 * Ask a live account runtime for the window to redeploy it in: granted only while no build or deploy
 * is active, or just finished. Any other failure throws, for the Workflow step to retry; it is never taken as idle.
 */
export async function claimAccountRuntimeUpgradeWindow(args: {
  endpoint: string;
  controlPlaneSecret: string;
  targetVersion: string;
  /** The upgrade's Workflow instance. */
  holder: string;
}): Promise<AccountRuntimeUpgradeWindow> {
  const response = await fetch(new URL('/v1/upgrade-window', args.endpoint), {
    method: 'POST',
    headers: upgradeWindowHeaders(args.controlPlaneSecret, args.holder),
    body: JSON.stringify({ targetVersion: args.targetVersion }),
    signal: AbortSignal.timeout(UPGRADE_WINDOW_TIMEOUT_MS),
  });
  // A refused secret is a failure to retry, never a reason to redeploy without asking.
  if (response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    throw new RuntimeSecretRefusedError();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The account runtime could not report its activity (HTTP ${response.status}).`);
  }
  const claim = claimResponseSchema.safeParse(
    await readJsonBodyWithLimit(response, MAX_UPGRADE_WINDOW_RESPONSE_BYTES, 'Account runtime upgrade window'),
  );
  if (!claim.success) {
    throw new Error('The account runtime returned an invalid upgrade window response.');
  }
  return claim.data.granted ? { status: 'granted' } : { status: 'busy', busy: claim.data.busy };
}

/** The runtime refused the secret its upgrade window was asked with. */
export class RuntimeSecretRefusedError extends Error {
  constructor() {
    super('The account runtime refused the control plane secret for its upgrade window.');
    this.name = 'RuntimeSecretRefusedError';
  }
}

/**
 * The runtime would not open a window that lapsed again, since work started on it while none was open:
 * the upgrade waits for that work, as it waits for a busy runtime before it redeploys.
 */
export class RuntimeUpgradeWindowRefusedError extends Error {
  constructor(readonly busy: number) {
    super('The account runtime started work while its upgrade window had lapsed.');
    this.name = 'RuntimeUpgradeWindowRefusedError';
  }
}

const holdRefusalSchema = z.strictObject({ held: z.literal(false), busy: z.int().check(z.nonnegative()) });

/**
 * Keep the claimed window open (`hold`) while the upgrade replaces the builder container application and waits for
 * the new runtime, or close it (`release`) once that runtime serves.
 */
export async function changeAccountRuntimeUpgradeWindow(args: {
  change: 'hold' | 'release';
  endpoint: string;
  controlPlaneSecret: string;
  targetVersion: string;
  /** The upgrade's Workflow instance, the one that claimed the window. */
  holder: string;
}): Promise<void> {
  const response = await fetch(new URL('/v1/upgrade-window', args.endpoint), {
    method: args.change === 'hold' ? 'PUT' : 'DELETE',
    headers: upgradeWindowHeaders(args.controlPlaneSecret, args.holder),
    body: JSON.stringify({ targetVersion: args.targetVersion }),
    signal: AbortSignal.timeout(UPGRADE_WINDOW_TIMEOUT_MS),
  });
  if (args.change === 'hold' && response.status === 409) {
    const refusal = holdRefusalSchema.safeParse(
      await readJsonBodyWithLimit(response, MAX_UPGRADE_WINDOW_RESPONSE_BYTES, 'Account runtime upgrade window'),
    );
    if (refusal.success) {
      throw new RuntimeUpgradeWindowRefusedError(refusal.data.busy);
    }
  }
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) {
    throw new Error(`The account runtime could not ${args.change} its upgrade window (HTTP ${response.status}).`);
  }
}
