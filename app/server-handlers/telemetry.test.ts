import { describe, expect, it } from 'vitest';
import { createAuthSession } from '~/lib/.server/auth';
import { controlPlaneDatabase, createProvenEmailUser, envWith } from '~/test/control-plane-d1';
import { pruneFunnelEventsBestEffort, telemetryAction } from './telemetry';

const ORIGIN = 'https://ghostbuild.dev';
const SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15';

type TelemetryInput = {
  visitorId?: string;
  event?: string;
  path?: string;
  target?: string | null;
  source?: string | null;
  campaign?: string | null;
};

function postTelemetry(
  body: TelemetryInput,
  options: { origin?: string; userAgent?: string; cookie?: string; country?: string } = {},
): Request {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'User-Agent': options.userAgent ?? SAFARI_UA,
  });
  if (options.origin !== '') {
    headers.set('Origin', options.origin ?? ORIGIN);
  }
  if (options.cookie) {
    headers.set('Cookie', options.cookie);
  }
  const request = new Request(`${ORIGIN}/api/t`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (options.country) {
    Object.defineProperty(request, 'cf', { value: { country: options.country } });
  }
  return request;
}

describe('POST /api/t first-party funnel telemetry', () => {
  it('rejects cross-origin requests and unknown event names', async () => {
    const { db } = controlPlaneDatabase();
    const env = envWith({ DB: db });

    const crossOrigin = await telemetryAction({
      request: postTelemetry(
        { visitorId: 'visitor_1234', event: 'page_view', path: '/' },
        { origin: 'https://evil.test' },
      ),
      env,
    });
    expect(crossOrigin.status).toBe(403);

    const invalidEvent = await telemetryAction({
      request: postTelemetry({ visitorId: 'visitor_1234', event: 'arbitrary_event', path: '/' }),
      env,
    });
    expect(invalidEvent.status).toBe(400);
  });

  it('ignores bot user agents without writing to D1', async () => {
    const { database, db } = controlPlaneDatabase();
    const env = envWith({ DB: db });

    const response = await telemetryAction({
      request: postTelemetry(
        { visitorId: 'visitor_1234', event: 'page_view', path: '/' },
        { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      ),
      env,
    });
    expect(response.status).toBe(204);
    expect(database.prepare('SELECT COUNT(*) AS n FROM funnel_events').get()).toEqual({ n: 0 });
  });

  it('records sanitized first-party events with attribution, coarse device, country, and optional signed-in user id', async () => {
    const { database, db } = controlPlaneDatabase();
    const env = envWith({ DB: db });

    const anonymous = await telemetryAction({
      request: postTelemetry(
        {
          visitorId: 'visitor_abc123',
          event: 'connect_ai_cta',
          path: '/?gclid=secret-click-id#hash',
          target: 'gemini',
          source: 'google_ads',
          campaign: '24634827736',
        },
        { country: 'CA' },
      ),
      env,
    });
    expect(anonymous.status).toBe(204);

    const user = await createProvenEmailUser(db, 'ada@example.com');
    const { cookie } = await createAuthSession(env, user.id, new Request(`${ORIGIN}/`));
    const signedIn = await telemetryAction({
      request: postTelemetry(
        {
          visitorId: 'visitor_abc123',
          event: 'plan_click',
          path: '/pricing',
          target: 'starter',
          source: 'google_ads',
          campaign: '24634827736',
        },
        {
          cookie: cookie.split(';')[0],
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
          country: 'US',
        },
      ),
      env,
    });
    expect(signedIn.status).toBe(204);

    const rows = database
      .prepare(
        'SELECT visitor_id, user_id, event, path, target, source, campaign, country, device FROM funnel_events ORDER BY created_at ASC',
      )
      .all();
    expect(rows).toEqual([
      {
        visitor_id: 'visitor_abc123',
        user_id: null,
        event: 'connect_ai_cta',
        path: '/',
        target: 'gemini',
        source: 'google_ads',
        campaign: '24634827736',
        country: 'CA',
        device: 'desktop',
      },
      {
        visitor_id: 'visitor_abc123',
        user_id: user.id,
        event: 'plan_click',
        path: '/pricing',
        target: 'starter',
        source: 'google_ads',
        campaign: '24634827736',
        country: 'US',
        device: 'mobile',
      },
    ]);
  });

  it('prunes funnel events older than 90 days', async () => {
    const { database, db } = controlPlaneDatabase();
    const now = Date.UTC(2026, 11, 18);
    const ninetyOneDaysAgo = now - 91 * 24 * 60 * 60 * 1_000;
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1_000;

    database
      .prepare(
        `INSERT INTO funnel_events (id, created_at, visitor_id, event, path) VALUES
         ('old-1', ?, 'v1', 'page_view', '/'),
         ('new-1', ?, 'v2', 'page_view', '/')`,
      )
      .run(ninetyOneDaysAgo, tenDaysAgo);

    await pruneFunnelEventsBestEffort(db, now);
    expect(database.prepare('SELECT id FROM funnel_events').all()).toEqual([{ id: 'new-1' }]);
  });
});
