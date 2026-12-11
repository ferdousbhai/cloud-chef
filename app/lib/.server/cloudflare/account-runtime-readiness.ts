import { ACCOUNT_RUNTIME_SERVICE } from '@cloudchef/account-runtime/protocol';
import { z } from 'zod';
import { readJsonBodyWithLimit } from '~/lib/bounded-body';

const MAX_HEALTH_RESPONSE_BYTES = 1_024;
const readinessResponseSchema = z
  .object({
    ok: z.literal(true),
    service: z.literal(ACCOUNT_RUNTIME_SERVICE),
    runtimeVersion: z.string(),
  })
  .strict();

/** One readiness check against a deployed account runtime; the Workflow step provides durable retries. */
export async function waitForAccountRuntimeReadiness(args: {
  endpoint: string;
  controlPlaneSecret: string;
  runtimeVersion: string;
}): Promise<void> {
  const response = await fetch(new URL('/v1/readiness', args.endpoint), {
    headers: { authorization: `Bearer ${args.controlPlaneSecret}` },
    signal: AbortSignal.timeout(2 * 60_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The account runtime is not ready (HTTP ${response.status}).`);
  }
  const payload = readinessResponseSchema.safeParse(
    await readJsonBodyWithLimit(response, MAX_HEALTH_RESPONSE_BYTES, 'Account runtime health'),
  );
  if (!payload.success || payload.data.runtimeVersion !== args.runtimeVersion) {
    throw new Error('The account runtime returned an invalid health response.');
  }
}
