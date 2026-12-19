import * as z from 'zod/mini';
import { constantTimeEqual } from '~/lib/constant-time-equal';
import type { PaidHostingPlan } from '~/lib/hosting-plans';

const STRIPE_API_BASE = 'https://api.stripe.com/v1';
const WEBHOOK_TOLERANCE_SECONDS = 300;
const STRIPE_REQUEST_TIMEOUT_MS = 15_000;

export type StripeConfig = {
  configured: boolean;
  secretKey: string | null;
  webhookSecret: string | null;
  starterPriceId: string | null;
  proPriceId: string | null;
  scalePriceId: string | null;
};

const stripeEnvSchema = z.looseObject({
  STRIPE_SECRET_KEY: z.catch(z.optional(z.string()), undefined),
  STRIPE_WEBHOOK_SECRET: z.catch(z.optional(z.string()), undefined),
  STRIPE_STARTER_PRICE_ID: z.catch(z.optional(z.string()), undefined),
  STRIPE_PRO_PRICE_ID: z.catch(z.optional(z.string()), undefined),
  STRIPE_SCALE_PRICE_ID: z.catch(z.optional(z.string()), undefined),
});

function trimOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/** Reads optional Stripe Worker secrets via Zod boundary parsing so deploys succeed before Stripe is configured. */
export function readStripeConfig(env: Partial<Env>): StripeConfig {
  const parsed = stripeEnvSchema.safeParse(env);
  if (!parsed.success) {
    return {
      configured: false,
      secretKey: null,
      webhookSecret: null,
      starterPriceId: null,
      proPriceId: null,
      scalePriceId: null,
    };
  }
  const secretKey = trimOrNull(parsed.data.STRIPE_SECRET_KEY);
  const webhookSecret = trimOrNull(parsed.data.STRIPE_WEBHOOK_SECRET);
  const starterPriceId = trimOrNull(parsed.data.STRIPE_STARTER_PRICE_ID);
  const proPriceId = trimOrNull(parsed.data.STRIPE_PRO_PRICE_ID);
  const scalePriceId = trimOrNull(parsed.data.STRIPE_SCALE_PRICE_ID);
  return {
    configured: Boolean(secretKey && starterPriceId && proPriceId),
    secretKey,
    webhookSecret,
    starterPriceId,
    proPriceId,
    scalePriceId,
  };
}

function priceIdForPlan(config: StripeConfig, plan: PaidHostingPlan): string | null {
  if (plan === 'scale') {
    return config.scalePriceId;
  }
  return plan === 'pro' ? config.proPriceId : config.starterPriceId;
}

export function planForStripePriceId(config: StripeConfig, priceId: string | null | undefined): PaidHostingPlan | null {
  if (!priceId) {
    return null;
  }
  if (config.scalePriceId && priceId === config.scalePriceId) {
    return 'scale';
  }
  if (config.proPriceId && priceId === config.proPriceId) {
    return 'pro';
  }
  if (config.starterPriceId && priceId === config.starterPriceId) {
    return 'starter';
  }
  return null;
}

const sessionUrlSchema = z.looseObject({ url: z.url() });
const stripeErrorSchema = z.looseObject({
  error: z.optional(z.looseObject({ message: z.optional(z.string()) })),
});
const expandedSubscriptionSchema = z.looseObject({
  id: z.string().check(z.minLength(1)),
  status: z.nullish(z.string()),
  current_period_end: z.nullish(z.number()),
  trial_end: z.nullish(z.number()),
  cancel_at_period_end: z.nullish(z.boolean()),
  items: z.nullish(
    z.looseObject({
      data: z.optional(
        z.array(
          z.looseObject({
            current_period_end: z.nullish(z.number()),
            price: z.nullish(z.looseObject({ id: z.nullish(z.string()) })),
          }),
        ),
      ),
    }),
  ),
});
const retrievedCheckoutSessionSchema = z.looseObject({
  id: z.string().check(z.minLength(1)),
  status: z.nullish(z.string()),
  payment_status: z.nullish(z.string()),
  client_reference_id: z.nullish(z.string()),
  customer: z.nullish(z.union([z.string(), z.looseObject({ id: z.string().check(z.minLength(1)) })])),
  subscription: z.nullish(z.union([z.string(), expandedSubscriptionSchema])),
  metadata: z.nullish(
    z.looseObject({
      userId: z.nullish(z.string()),
      plan: z.nullish(z.string()),
    }),
  ),
});

export type RetrievedStripeCheckoutSession = {
  id: string;
  complete: boolean;
  userId: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  priceId: string | null;
  metadataPlan: string | null;
  currentPeriodEndMs: number | null;
  cancelAtPeriodEnd: boolean;
};

async function postStripeSessionUrl(secretKey: string, path: string, params: URLSearchParams): Promise<string> {
  const response = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
    signal: AbortSignal.timeout(STRIPE_REQUEST_TIMEOUT_MS),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedError = stripeErrorSchema.safeParse(payload);
    throw new Error(
      parsedError.success ? parsedError.data.error?.message || 'Stripe request failed.' : 'Stripe request failed.',
    );
  }
  return sessionUrlSchema.parse(payload).url;
}

/** Creates a Stripe Checkout subscription session for Starter ($5/mo), Pro ($20/mo), or Scale ($50/mo). */
export async function createStripeCheckoutSession(args: {
  config: StripeConfig;
  userId: string;
  email: string;
  customerId: string | null;
  plan: PaidHostingPlan;
  trialPeriodDays?: number;
  successUrl: string;
  cancelUrl: string;
}): Promise<string> {
  const priceId = priceIdForPlan(args.config, args.plan);
  if (!args.config.secretKey || (!priceId && args.plan !== 'scale')) {
    throw new Error('Stripe billing is not configured yet.');
  }
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  if (priceId) {
    params.set('line_items[0][price]', priceId);
  } else {
    // Inline recurring $50/mo price works immediately even before STRIPE_SCALE_PRICE_ID is configured.
    params.set('line_items[0][price_data][currency]', 'usd');
    params.set('line_items[0][price_data][unit_amount]', '5000');
    params.set('line_items[0][price_data][recurring][interval]', 'month');
    params.set('line_items[0][price_data][product_data][name]', 'GhostBuild Scale');
    params.set(
      'line_items[0][price_data][product_data][description]',
      '50 projects, 50M requests/mo, 25 GB storage, 15 collaborators per project',
    );
  }
  params.set('line_items[0][quantity]', '1');
  params.set('client_reference_id', args.userId);
  params.set('success_url', args.successUrl);
  params.set('cancel_url', args.cancelUrl);
  params.set('allow_promotion_codes', 'true');
  params.set('metadata[userId]', args.userId);
  params.set('metadata[plan]', args.plan);
  params.set('subscription_data[metadata][userId]', args.userId);
  params.set('subscription_data[metadata][plan]', args.plan);
  if (args.trialPeriodDays && args.trialPeriodDays > 0) {
    params.set('subscription_data[trial_period_days]', String(args.trialPeriodDays));
    params.set('payment_method_collection', 'always');
    params.set('metadata[trialDays]', String(args.trialPeriodDays));
  }
  if (args.customerId) {
    params.set('customer', args.customerId);
  } else {
    params.set('customer_email', args.email);
  }
  return postStripeSessionUrl(args.config.secretKey, '/checkout/sessions', params);
}

/** Creates a Stripe Customer Billing Portal session so subscribers can upgrade, downgrade, or cancel. */
export async function createStripePortalSession(args: {
  config: StripeConfig;
  customerId: string;
  returnUrl: string;
}): Promise<string> {
  if (!args.config.secretKey) {
    throw new Error('Stripe billing is not configured yet.');
  }
  const params = new URLSearchParams();
  params.set('customer', args.customerId);
  params.set('return_url', args.returnUrl);
  return postStripeSessionUrl(args.config.secretKey, '/billing_portal/sessions', params);
}

/** Retrieves a completed Stripe Checkout Session directly so post-checkout redirects activate immediately without waiting for webhooks. */
export async function retrieveStripeCheckoutSession(args: {
  config: StripeConfig;
  sessionId: string;
}): Promise<RetrievedStripeCheckoutSession> {
  if (!args.config.secretKey) {
    throw new Error('Stripe billing is not configured yet.');
  }
  const response = await fetch(
    `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(args.sessionId)}?expand[]=subscription`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${args.config.secretKey}` },
      signal: AbortSignal.timeout(STRIPE_REQUEST_TIMEOUT_MS),
    },
  );
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedError = stripeErrorSchema.safeParse(payload);
    throw new Error(
      parsedError.success
        ? parsedError.data.error?.message || 'Could not verify checkout.'
        : 'Could not verify checkout.',
    );
  }
  const session = retrievedCheckoutSessionSchema.parse(payload);
  const customerIdParsed = z.string().safeParse(session.customer);
  const customerObjParsed = z.looseObject({ id: z.string().check(z.minLength(1)) }).safeParse(session.customer);
  const customerId = customerIdParsed.success
    ? customerIdParsed.data
    : customerObjParsed.success
      ? customerObjParsed.data.id
      : null;
  const subObjParsed = expandedSubscriptionSchema.safeParse(session.subscription);
  const subIdParsed = z.string().safeParse(session.subscription);
  const sub = subObjParsed.success ? subObjParsed.data : null;
  const subscriptionId = sub?.id ?? (subIdParsed.success ? subIdParsed.data : null);
  const periodEndSec =
    (sub?.status === 'trialing' ? sub.trial_end : null) ??
    sub?.current_period_end ??
    sub?.items?.data?.[0]?.current_period_end ??
    null;
  return {
    id: session.id,
    complete:
      session.status === 'complete' &&
      (session.payment_status === 'paid' || session.payment_status === 'no_payment_required'),
    userId: session.metadata?.userId ?? session.client_reference_id ?? null,
    customerId,
    subscriptionId,
    subscriptionStatus: sub?.status ?? null,
    priceId: sub?.items?.data?.[0]?.price?.id ?? null,
    metadataPlan: session.metadata?.plan ?? null,
    currentPeriodEndMs: periodEndSec ? periodEndSec * 1000 : null,
    cancelAtPeriodEnd: sub?.cancel_at_period_end === true,
  };
}

/** Verifies Stripe's `Stripe-Signature` header (`t=<sec>,v1=<hmac-sha256-hex>`) using constant-time comparison. */
export async function verifyStripeWebhookSignature(args: {
  payload: string;
  signatureHeader: string | null;
  webhookSecret: string;
  nowSec?: number;
}): Promise<boolean> {
  if (!args.signatureHeader) {
    return false;
  }
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of args.signatureHeader.split(',')) {
    const [rawKey, rawVal] = part.split('=', 2);
    const key = rawKey?.trim();
    const val = rawVal?.trim();
    if (!key || !val) {
      continue;
    }
    if (key === 't') {
      const parsed = Number(val);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        timestamp = parsed;
      }
    } else if (key === 'v1') {
      signatures.push(val.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) {
    return false;
  }
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(args.webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(`${timestamp}.${args.payload}`));
  const expectedHex = Array.from(new Uint8Array(mac))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return signatures.some((sig) => constantTimeEqual(sig, expectedHex));
}
