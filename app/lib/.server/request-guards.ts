import type * as z from 'zod/mini';
import { InvalidJsonBodyError, PayloadTooLargeError, readJsonBodyWithLimit } from '~/lib/bounded-body';

/** Checks shared by the account handlers: sign-in (Cloudflare, Google, email) and organizations. */

/** Small JSON bodies: an email, a name, a token. */
const MAX_REQUEST_BYTES = 4_096;

export function hasSameOrigin(request: Request): boolean {
  return request.headers.get('origin') === new URL(request.url).origin;
}

/** A path on this origin to return to after signing in; anything else returns to the builder. */
export function safeReturnTo(callbackURL: string | undefined, origin: string): string {
  if (!callbackURL) {
    return '/';
  }
  let callback: URL;
  try {
    callback = new URL(callbackURL, origin);
  } catch {
    // Not a URL at all (`http://[`): there is nowhere safe to return to but the builder.
    return '/';
  }
  if (callback.origin !== origin || callback.pathname.startsWith('//')) {
    return '/';
  }
  const returnTo = `${callback.pathname}${callback.search}${callback.hash}`;
  return returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
}

/** Whether `limiter` still allows a request from this client's address. */
export async function withinAddressRateLimit(limiter: RateLimit, request: Request): Promise<boolean> {
  const { success } = await limiter.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'unknown' });
  return success;
}

/**
 * Prefixes a cookie name with `__Host-` on HTTPS so browsers enforce host-only isolation
 * (no `Domain`, `Path=/`, `Secure`), blocking cookie sharing or cookie tossing from `*.ghostbuild.dev` apps.
 */
export function hostCookieName(baseName: string, request: Request): string {
  return new URL(request.url).protocol === 'https:' ? `__Host-${baseName}` : baseName;
}

/**
 * A `Set-Cookie` value for an HttpOnly, SameSite=Lax cookie sent only to `path`, Secure unless `request`
 * came over plain HTTP. A `maxAge` of 0 clears it.
 */
export function serializeCookie(args: {
  name: string;
  value: string;
  path: string;
  maxAge: number;
  request: Request;
}): string {
  const isHttps = new URL(args.request.url).protocol === 'https:';
  const secure = isHttps ? '; Secure' : '';
  const path = args.name.startsWith('__Host-') ? '/' : args.path;
  return `${args.name}=${encodeURIComponent(args.value)}; Path=${path}; HttpOnly${secure}; SameSite=Lax; Max-Age=${args.maxAge}`;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [candidate, ...value] = part.trim().split('=');
    if (candidate !== name) {
      continue;
    }
    try {
      return decodeURIComponent(value.join('='));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The request body checked against `schema`, or the response that refuses it. `maxBytes` is for the
 * few bodies that carry a list, which a small form's limit would refuse.
 */
export async function readJsonRequest<T>(
  request: Request,
  schema: z.ZodMiniType<T>,
  invalidMessage: string,
  maxBytes = MAX_REQUEST_BYTES,
): Promise<{ data: T } | { response: Response }> {
  try {
    const parsed = schema.safeParse(await readJsonBodyWithLimit(request, maxBytes, 'Request'));
    return parsed.success
      ? { data: parsed.data }
      : { response: Response.json({ error: invalidMessage }, { status: 400 }) };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return { response: Response.json({ error: error.message }, { status: 413 }) };
    }
    if (error instanceof InvalidJsonBodyError) {
      return { response: Response.json({ error: 'Invalid request.' }, { status: 400 }) };
    }
    throw error;
  }
}
