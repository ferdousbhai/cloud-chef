import * as z from 'zod/mini';
import { publicOrigin } from '~/lib/.server/public-origin';
import {
  CloudflareAccountHoldsEmailError,
  cloudflareAccountHoldsEmail,
  createAuthSession,
  getAuthSession,
  normalizeEmail,
  upsertVerifiedEmailUser,
} from '~/lib/.server/auth';
import { IdentityConflictError } from '~/lib/.server/identity-conflict-error';
import { hasSameOrigin, readJsonRequest, safeReturnTo, withinAddressRateLimit } from '~/lib/.server/request-guards';
import { bytesToBase64Url, sha256Hex } from '~/lib/hex-digest';
import { ACCOUNT_MADE_WITH_CLOUDFLARE_CODE } from '~/lib/sign-in-account-notice';

/**
 * Signing in with a one-time link sent by email, to the CloudChef account with that address or a new one.
 * Only the link's SHA-256 is stored. The emailed link opens a page whose button completes the sign-in, so a
 * mail scanner that fetches the link can't use it up. The form answers the same for every address.
 */
const EMAIL_SIGN_IN_LINK_TTL_MS = 15 * 60_000;
/** Links sent to one address per hour, so the form can't be used to flood someone's inbox. */
export const EMAIL_SIGN_IN_LINKS_PER_HOUR = 5;
const EMAIL_SIGN_IN_PATH = '/sign-in/email';
/** Who CloudChef's emails (sign-in links, invites) come from. */
export const SENDER = { email: 'noreply@cloudchef.build', name: 'CloudChef' };

const startSchema = z.strictObject({
  email: z.email().check(z.maxLength(254)),
  callbackURL: z.optional(z.string().check(z.maxLength(2_048))),
});
const describeSchema = z.strictObject({ token: z.string().check(z.minLength(32), z.maxLength(128)) });
const completeSchema = z.extend(describeSchema, { separateAccount: z.optional(z.boolean()) });

export async function startEmailSignInAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  if (!hasSameOrigin(request)) {
    return Response.json({ error: 'Invalid request origin.' }, { status: 403 });
  }
  if (!(await withinAddressRateLimit(env.SIGN_IN_RATE_LIMITER, request))) {
    return Response.json({ error: 'Too many sign-in attempts. Try again shortly.' }, { status: 429 });
  }
  const body = await readJsonRequest(request, startSchema, 'Enter a valid email address.');
  if ('response' in body) {
    return body.response;
  }
  const payload = body.data;
  if (!env.SIGN_IN_EMAIL) {
    return Response.json({ error: 'Email sign-in is not configured for this environment.' }, { status: 503 });
  }
  const email = normalizeEmail(payload.email);
  const now = Date.now();
  // The same answer either way: whether a link went out says nothing about the address.
  const accepted = Response.json({ sent: true }, { status: 202 });
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const origin = publicOrigin(request);
  // Counted and recorded in one statement, so requests racing for the same address can't each see room
  // for one more link: only a request whose token was recorded sends an email.
  const recorded = await env.DB.prepare(
    `INSERT INTO email_sign_in_tokens (token_hash, email, return_to, expires_at, created_at)
     SELECT ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM email_sign_in_tokens WHERE email = ? AND created_at > ?) < ?`,
  )
    .bind(
      await sha256Hex(token),
      email,
      safeReturnTo(payload.callbackURL, origin),
      now + EMAIL_SIGN_IN_LINK_TTL_MS,
      now,
      email,
      now - 60 * 60_000,
      EMAIL_SIGN_IN_LINKS_PER_HOUR,
    )
    .run();
  if (recorded.meta.changes !== 1) {
    return accepted;
  }
  const link = new URL(EMAIL_SIGN_IN_PATH, origin);
  link.searchParams.set('token', token);
  try {
    await env.SIGN_IN_EMAIL.send({
      from: SENDER,
      to: email,
      subject: 'Sign in to CloudChef',
      text: signInText(link.toString()),
      html: signInHtml(link.toString()),
    });
  } catch {
    console.error('Unable to send a CloudChef sign-in email');
    return Response.json({ error: 'The sign-in email could not be sent. Try again shortly.' }, { status: 502 });
  }
  return accepted;
}

/**
 * Which address a sign-in link is for, without using it up. The confirmation page shows it, so a link
 * someone else requested for their own address can't quietly sign you into their account.
 */
export async function describeEmailSignInAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  if (!hasSameOrigin(request)) {
    return Response.json({ error: 'Invalid request origin.' }, { status: 403 });
  }
  const body = await readJsonRequest(request, describeSchema, 'This sign-in link is not valid.');
  if ('response' in body) {
    return body.response;
  }
  const link = await env.DB.prepare(
    'SELECT email FROM email_sign_in_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
  )
    .bind(await sha256Hex(body.data.token), Date.now())
    .first<{ email: string }>();
  if (!link) {
    return Response.json(
      { error: 'This sign-in link has been used or has expired. Ask for a new one.' },
      { status: 410 },
    );
  }
  return Response.json({ email: link.email }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function completeEmailSignInAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  if (!hasSameOrigin(request)) {
    return Response.json({ error: 'Invalid request origin.' }, { status: 403 });
  }
  const body = await readJsonRequest(request, completeSchema, 'This sign-in link is not valid.');
  if ('response' in body) {
    return body.response;
  }
  const { token, separateAccount = false } = body.data;
  const now = Date.now();
  const tokenHash = await sha256Hex(token);
  try {
    // Asked before the link is used up: after signing in with Cloudflare, the same link proves the
    // address on that account.
    const signedIn = await getAuthSession(env, request);
    const waiting = await env.DB.prepare(
      'SELECT email FROM email_sign_in_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
    )
      .bind(tokenHash, now)
      .first<{ email: string }>();
    if (
      waiting &&
      !separateAccount &&
      (await cloudflareAccountHoldsEmail(env.DB, waiting.email, signedIn?.user.id ?? null))
    ) {
      return accountMadeWithCloudflare();
    }
  } catch {
    console.error('Unable to complete an email sign-in');
    return Response.json({ error: 'Signing in failed. Try again.' }, { status: 500 });
  }
  // Used once: the update is the claim, so two tabs opening one link can't both sign in.
  const claimed = await env.DB.prepare(
    `UPDATE email_sign_in_tokens SET used_at = ?
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
     RETURNING email, return_to`,
  )
    .bind(now, tokenHash, now)
    .first<{ email: string; return_to: string }>();
  if (!claimed) {
    return Response.json(
      { error: 'This sign-in link has been used or has expired. Ask for a new one.' },
      { status: 410 },
    );
  }
  try {
    const signedIn = await getAuthSession(env, request);
    const user = await upsertVerifiedEmailUser(env.DB, { email: claimed.email }, signedIn?.user.id ?? null, {
      separateAccount,
    });
    const { cookie } = await createAuthSession(env, user.id, request);
    return Response.json(
      { returnTo: safeReturnTo(claimed.return_to, new URL(request.url).origin) },
      { headers: { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof CloudflareAccountHoldsEmailError) {
      return accountMadeWithCloudflare();
    }
    if (error instanceof IdentityConflictError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error('Unable to complete an email sign-in');
    return Response.json({ error: 'Signing in failed. Try again.' }, { status: 500 });
  }
}

function accountMadeWithCloudflare(): Response {
  return Response.json(
    { error: new CloudflareAccountHoldsEmailError().message, code: ACCOUNT_MADE_WITH_CLOUDFLARE_CODE },
    { status: 409 },
  );
}

function signInText(link: string): string {
  return [
    'Sign in to CloudChef with this link:',
    '',
    link,
    '',
    `It works once, for the next ${EMAIL_SIGN_IN_LINK_TTL_MS / 60_000} minutes.`,
    "If you didn't ask to sign in, ignore this email.",
  ].join('\n');
}

function signInHtml(link: string): string {
  const href = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<p>Sign in to CloudChef:</p>
<p><a href="${href}">Sign in</a></p>
<p>The link works once, for the next ${EMAIL_SIGN_IN_LINK_TTL_MS / 60_000} minutes. If you didn't ask to sign in, ignore this email.</p>`;
}
