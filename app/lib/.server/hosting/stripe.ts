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
};

const stripeEnvSchema = z.looseObject({
  STRIPE_SECRET_KEY: z.catch(z.optional(z.string()), undefined),
  STRIPE_WEBHOOK_SECRET: z.catch(z.optional(z.string()), undefined),
  STRIPE_STARTER_PRICE_ID: z.catch(z.optional(z.string()), undefined),
  STRIPE_PRO_PRICE_ID: z.catch(z.optional(z.string()), undefined),
});

function trimOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/** Reads optional Stripe Worker secrets via Zod boundary parsing so deploys succeed before Stripe is configured. */
export function readStripeConfig(env: Partial<Env>): StripeConfig {
  const parsed = stripeEnvSchema.safeParse(env);
  if (!parsed.success) {
    return { configured: false, secretKey: null, webhookSecret: null, starterPriceId: null, proPriceId: null };
  }
  const secretKey = trimOrNull(parsed.data.STRIPE_SECRET_KEY);
  const webhookSecret = trimOrNull(parsed.data.STRIPE_WEBHOOK_SECRET);
  const starterPriceId = trimOrNull(parsed.data.STRIPE_STARTER_PRICE_ID);
  const proPriceId = trimOrNull(parsed.data.STRIPE_PRO_PRICE_ID);
  return {
    configured: Boolean(secretKey && starterPriceId && proPriceId),
    secretKey,
    webhookSecret,
    starterPriceId,
    proPriceId,
  };
}

function priceIdForPlan(config: StripeConfig, plan: PaidHostingPlan): string | null {
  return plan === 'pro' ? config.proPriceId : config.starterPriceId;
}

export function planForStripePriceId(config: StripeConfig, priceId: string | null | undefined): PaidHostingPlan | null {
  if (!priceId) {
    return null;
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

/** Creates a Stripe Checkout subscription session for Starter ($5/mo) or Pro ($20/mo). */
export async function createStripeCheckoutSession(args: {
  config: StripeConfig;
  userId: string;
  email: string;
  customerId: string | null;
  plan: PaidHostingPlan;
  successUrl: string;
  cancelUrl: string;
}): Promise<string> {
  const priceId = priceIdForPlan(args.config, args.plan);
  if (!args.config.secretKey || !priceId) {
    throw new Error('Stripe billing is not configured yet.');
  }
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  params.set('line_items[0][price]', priceId);
  params.set('line_items[0][quantity]', '1');
  params.set('client_reference_id', args.userId);
  params.set('success_url', args.successUrl);
  params.set('cancel_url', args.cancelUrl);
  params.set('allow_promotion_codes', 'true');
  params.set('metadata[userId]', args.userId);
  params.set('metadata[plan]', args.plan);
  params.set('subscription_data[metadata][userId]', args.userId);
  params.set('subscription_data[metadata][plan]', args.plan);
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
