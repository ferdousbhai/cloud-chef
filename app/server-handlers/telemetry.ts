import * as z from 'zod/mini';
import { getSessionUserId, hasAuthSessionCookie } from '~/lib/.server/auth';
import { hasSameOrigin, readJsonRequest, withinAddressRateLimit } from '~/lib/.server/request-guards';
import { FUNNEL_EVENT_NAMES } from '~/lib/funnel-events';

const MAX_TELEMETRY_BYTES = 1_024;
const FUNNEL_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;
const NO_STORE = { 'Cache-Control': 'no-store' };

const BOT_UA_PATTERN =
  /\b(bot|crawl|spider|slurp|probe|facebookexternalhit|twitterbot|curl|wget|python|httpx|aiohttp|undici|headlesschrome|lighthouse|playwright|puppeteer|guzzle)\b/i;

const telemetrySchema = z.object({
  visitorId: z.string().check(z.regex(/^[a-zA-Z0-9_-]{8,64}$/)),
  event: z.enum(FUNNEL_EVENT_NAMES),
  path: z.string().check(z.minLength(1), z.maxLength(160)),
  target: z.optional(z.nullable(z.string().check(z.maxLength(120)))),
  source: z.optional(z.nullable(z.string().check(z.maxLength(80)))),
  campaign: z.optional(z.nullable(z.string().check(z.maxLength(80)))),
});

const requestWithCfSchema = z.looseObject({
  cf: z.optional(
    z.looseObject({
      country: z.optional(z.string()),
    }),
  ),
});

function sanitizePath(raw: string): string {
  const withoutQuery = raw.split(/[?#]/, 1)[0] ?? '/';
  const prefixed = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  return prefixed.slice(0, 120) || '/';
}

function sanitizeOptional(value: string | null | undefined, maxLength: number): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.slice(0, maxLength);
}

function coarseDeviceFromUserAgent(ua: string): 'mobile' | 'tablet' | 'desktop' {
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) {
    return 'tablet';
  }
  if (/mobile|iphone|ipod|android|blackberry|iemobile|opera mini/i.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

function countryFromRequest(request: Request): string | null {
  const parsed = requestWithCfSchema.safeParse(request);
  const country = parsed.success ? parsed.data.cf?.country?.trim().toUpperCase() : undefined;
  return country && /^[A-Z]{2}$/.test(country) ? country : null;
}

/**
 * `POST /api/t`: privacy-preserving first-party funnel event ingestion.
 * Stores no cookies, IP addresses, or raw User-Agent strings; links `user_id` only when already signed in.
 */
export async function telemetryAction({
  request,
  env,
  ctx,
}: {
  request: Request;
  env: Env;
  ctx?: ExecutionContext;
}): Promise<Response> {
  if (!hasSameOrigin(request)) {
    return Response.json({ error: 'Invalid request origin.' }, { status: 403, headers: NO_STORE });
  }
  const userAgent = request.headers.get('user-agent') ?? '';
  if (!userAgent || BOT_UA_PATTERN.test(userAgent)) {
    return new Response(null, { status: 204, headers: NO_STORE });
  }
  if (
    env.CLIENT_TELEMETRY_RATE_LIMITER &&
    !(await withinAddressRateLimit(env.CLIENT_TELEMETRY_RATE_LIMITER, request))
  ) {
    return Response.json({ error: 'Too many events.' }, { status: 429, headers: NO_STORE });
  }

  const body = await readJsonRequest(request, telemetrySchema, 'Invalid telemetry event.', MAX_TELEMETRY_BYTES);
  if ('response' in body) {
    return body.response;
  }

  const now = Date.now();
  const path = sanitizePath(body.data.path);
  const target = sanitizeOptional(body.data.target, 120);
  const source = sanitizeOptional(body.data.source, 80);
  const campaign = sanitizeOptional(body.data.campaign, 80);
  const country = countryFromRequest(request);
  const device = coarseDeviceFromUserAgent(userAgent);
  const shouldLookupUser = hasAuthSessionCookie(request);

  const persist = async () => {
    try {
      const userId = shouldLookupUser ? await getSessionUserId(env, request) : null;
      await env.DB.prepare(
        `INSERT INTO funnel_events (id, created_at, visitor_id, user_id, event, path, target, source, campaign, country, device)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
      )
        .bind(
          crypto.randomUUID(),
          now,
          body.data.visitorId,
          userId,
          body.data.event,
          path,
          target,
          source,
          campaign,
          country,
          device,
        )
        .run();
    } catch {
      // Telemetry must never surface errors or block user journeys.
    }
  };

  if (ctx) {
    ctx.waitUntil(persist());
  } else {
    await persist();
  }

  return new Response(null, { status: 204, headers: NO_STORE });
}

/** Deletes funnel events older than 90 days during scheduled maintenance. */
export async function pruneFunnelEventsBestEffort(db: D1Database, now = Date.now()): Promise<void> {
  try {
    await db
      .prepare('DELETE FROM funnel_events WHERE created_at < ?1')
      .bind(now - FUNNEL_RETENTION_MS)
      .run();
  } catch {
    // Best-effort maintenance cleanup.
  }
}
