import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { createAuthSession } from '~/lib/.server/auth';
import { resolveUserHostingPlan } from '~/lib/.server/hosting/plans';
import { verifyStripeWebhookSignature } from '~/lib/.server/hosting/stripe';
import { controlPlaneDatabase, createProvenEmailUser, envWith } from '~/test/control-plane-d1';
import {
  billingStatusAction,
  billingWebhookAction,
  operatorAddInviteAction,
  operatorListInvitesAction,
  operatorRemoveInviteAction,
} from './billing';

const ORIGIN = 'https://cloudchef.build';
const OPERATOR_ID = '4128ec6e-8d8b-4c8a-8f93-ea2973525d00';
const WEBHOOK_SECRET = 'whsec_test_secret_1234567890';
const STARTER_PRICE = 'price_starter_5';
const PRO_PRICE = 'price_pro_20';

async function signStripePayload(payload: string, secret: string, timestamp: number): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`));
  const hex = Array.from(new Uint8Array(mac))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `t=${timestamp},v1=${hex}`;
}

async function setupWorld() {
  const { database, db } = controlPlaneDatabase();
  database.exec(`
    INSERT INTO "user" (id, name, email, username, emailVerified, createdAt, updatedAt, email_proven_at)
      VALUES ('${OPERATOR_ID}', 'Operator', 'op@cloudchef.build', 'op', 1, 1, 1, 1);
  `);
  const op = { id: OPERATOR_ID };
  const alice = await createProvenEmailUser(db, 'alice@example.com');
  await db.prepare('UPDATE "user" SET username = ? WHERE id = ?').bind('alice', alice.id).run();

  database.exec(`
    INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at)
      VALUES ('org-host', 'Platform', '${OPERATOR_ID}', 1, 1);
    INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, connected_at, created_at, updated_at, connection_generation)
      VALUES ('conn-host', 'org-host', 'acct-platform', 'Platform', 'active', 1, 1, 1, 1);
    INSERT INTO platform_hosting_backends (id, provider, account_id, host_connection_id, is_default, created_at, updated_at)
      VALUES ('cloudflare-default', 'cloudflare', 'acct-platform', 'conn-host', 1, 1, 1);
  `);

  const env: Env = Object.assign(
    envWith({
      DB: db,
      OPERATOR_USER_IDS: OPERATOR_ID,
    }),
    {
      STRIPE_SECRET_KEY: 'sk_test_123',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      STRIPE_STARTER_PRICE_ID: STARTER_PRICE,
      STRIPE_PRO_PRICE_ID: PRO_PRICE,
    },
  );

  const opCookie = (await createAuthSession(env, op.id, new Request(`${ORIGIN}/`))).cookie.split(';')[0]!;
  const aliceCookie = (await createAuthSession(env, alice.id, new Request(`${ORIGIN}/`))).cookie.split(';')[0]!;

  return { db, env, op, alice, opCookie, aliceCookie };
}

describe('Stripe webhook signature verification', () => {
  it('accepts valid signatures and rejects tampered payloads or stale timestamps', async () => {
    const nowSec = 1_750_000_000;
    const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
    const header = await signStripePayload(payload, WEBHOOK_SECRET, nowSec);

    await expect(
      verifyStripeWebhookSignature({ payload, signatureHeader: header, webhookSecret: WEBHOOK_SECRET, nowSec }),
    ).resolves.toBe(true);
    await expect(
      verifyStripeWebhookSignature({
        payload: `${payload} `,
        signatureHeader: header,
        webhookSecret: WEBHOOK_SECRET,
        nowSec,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyStripeWebhookSignature({ payload, signatureHeader: header, webhookSecret: 'whsec_wrong', nowSec }),
    ).resolves.toBe(false);
    await expect(
      verifyStripeWebhookSignature({
        payload,
        signatureHeader: header,
        webhookSecret: WEBHOOK_SECRET,
        nowSec: nowSec + 301,
      }),
    ).resolves.toBe(false);
  });
});

describe('billing & operator invites server handlers', () => {
  it('processes Stripe checkout, Pro upgrade, payment failure, and cancellation webhooks', async () => {
    const { db, env, alice, aliceCookie } = await setupWorld();
    const nowSec = Math.floor(Date.now() / 1000);

    type TestWebhookEvent = {
      type: string;
      data: {
        object: {
          id?: string;
          customer?: string;
          subscription?: string;
          client_reference_id?: string;
          status?: string;
          cancel_at_period_end?: boolean;
          current_period_end?: number;
          metadata?: { userId?: string; plan?: string };
          items?: { data: Array<{ price: { id: string } }> };
        };
      };
    };

    const postWebhook = async (event: TestWebhookEvent, badSig = false) => {
      const raw = JSON.stringify(event);
      const signature = badSig
        ? `t=${nowSec},v1=${'0'.repeat(64)}`
        : await signStripePayload(raw, WEBHOOK_SECRET, nowSec);
      return billingWebhookAction({
        env,
        request: new Request(`${ORIGIN}/api/billing/webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': signature },
          body: raw,
        }),
      });
    };

    // Invalid signature is rejected.
    expect((await postWebhook({ type: 'checkout.session.completed', data: { object: {} } }, true)).status).toBe(400);

    // Checkout activates Starter and auto-provisions Alice's personal managed space.
    const checkoutRes = await postWebhook({
      type: 'checkout.session.completed',
      data: {
        object: {
          customer: 'cus_alice',
          subscription: 'sub_alice',
          client_reference_id: alice.id,
          metadata: { userId: alice.id, plan: 'starter' },
        },
      },
    });
    expect(checkoutRes.status).toBe(200);
    expect((await resolveUserHostingPlan(db, env, alice.id)).tier).toBe('starter');

    const spaceRow = await db
      .prepare('SELECT id FROM organizations WHERE personal_user_id = ?')
      .bind(alice.id)
      .first<{ id: string }>();
    expect(spaceRow).not.toBeNull();

    // Subscription updated to Pro price upgrades tier immediately.
    const upgradeRes = await postWebhook({
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_alice',
          customer: 'cus_alice',
          status: 'active',
          cancel_at_period_end: true,
          current_period_end: nowSec + 86_400,
          items: { data: [{ price: { id: PRO_PRICE } }] },
        },
      },
    });
    expect(upgradeRes.status).toBe(200);
    const statusRes = await billingStatusAction({
      env,
      request: new Request(`${ORIGIN}/api/billing/status`, { headers: { cookie: aliceCookie } }),
    });
    const statusJson = z
      .looseObject({
        tier: z.string(),
        stripeEnabled: z.boolean(),
        subscription: z.nullable(
          z.looseObject({ plan: z.string(), cancelAtPeriodEnd: z.boolean(), canOpenPortal: z.boolean() }),
        ),
      })
      .parse(await statusRes.json());
    expect(statusJson).toMatchObject({
      tier: 'pro',
      stripeEnabled: true,
      subscription: { plan: 'pro', cancelAtPeriodEnd: true, canOpenPortal: true },
    });

    // Payment failure revokes active hosting until settled.
    await postWebhook({
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_alice', subscription: 'sub_alice' } },
    });
    expect((await resolveUserHostingPlan(db, env, alice.id)).tier).toBe('none');

    // Subscription deletion marks canceled.
    await postWebhook({
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_alice', customer: 'cus_alice', status: 'canceled' } },
    });
    expect((await resolveUserHostingPlan(db, env, alice.id)).subscription?.status).toBe('canceled');
  });

  it('restricts invite endpoints to operators and lets operators add/list/remove friends', async () => {
    const { db, env, alice, opCookie, aliceCookie } = await setupWorld();

    // Non-operator gets 404.
    const forbiddenList = await operatorListInvitesAction({
      env,
      request: new Request(`${ORIGIN}/api/operator/invites`, { headers: { cookie: aliceCookie } }),
    });
    expect(forbiddenList.status).toBe(404);

    // Operator invites Alice (already signed up) — her personal space is provisioned automatically.
    const addRes = await operatorAddInviteAction({
      env,
      request: new Request(`${ORIGIN}/api/operator/invites/add`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: opCookie },
        body: JSON.stringify({ email: 'alice@example.com', note: 'Friend' }),
      }),
    });
    expect(addRes.status).toBe(201);
    const invitesSchema = z.object({
      invites: z.array(z.looseObject({ email: z.string(), signedUp: z.boolean(), username: z.nullable(z.string()) })),
    });
    expect(invitesSchema.parse(await addRes.json()).invites).toEqual([
      expect.objectContaining({ email: 'alice@example.com', signedUp: true, username: 'alice' }),
    ]);
    expect((await resolveUserHostingPlan(db, env, alice.id)).tier).toBe('invited');

    // Operator revokes invite.
    const removeRes = await operatorRemoveInviteAction({
      env,
      request: new Request(`${ORIGIN}/api/operator/invites/remove`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: opCookie },
        body: JSON.stringify({ email: 'alice@example.com' }),
      }),
    });
    expect(removeRes.status).toBe(200);
    expect(invitesSchema.parse(await removeRes.json()).invites).toEqual([]);
    expect((await resolveUserHostingPlan(db, env, alice.id)).tier).toBe('none');
  });
});
