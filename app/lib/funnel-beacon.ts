import { FUNNEL_ENDPOINT, type FunnelEventName } from './funnel-events';

const VISITOR_KEY = 'gb_vid';
const SOURCE_KEY = 'gb_src';
const CAMPAIGN_KEY = 'gb_cmp';

type Attribution = {
  source: string | null;
  campaign: string | null;
};

let fallbackVisitorId: string | null = null;
let cachedAttribution: Attribution | null = null;

function createVisitorId(): string {
  if ('crypto' in globalThis && 'randomUUID' in globalThis.crypto) {
    return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function getVisitorId(): string {
  try {
    const stored = window.sessionStorage.getItem(VISITOR_KEY);
    if (stored && /^[a-zA-Z0-9_-]{8,64}$/.test(stored)) {
      return stored;
    }
    const created = createVisitorId();
    window.sessionStorage.setItem(VISITOR_KEY, created);
    return created;
  } catch {
    fallbackVisitorId ??= createVisitorId();
    return fallbackVisitorId;
  }
}

function detectAttributionFromPage(): Attribution | null {
  const params = new URLSearchParams(window.location.search);
  const utmSource = params.get('utm_source')?.trim();
  const utmCampaign = params.get('utm_campaign')?.trim();
  const gadCampaign = params.get('gad_campaignid')?.trim();
  const hasGoogleClick =
    params.has('gclid') ||
    params.has('gbraid') ||
    params.has('wbraid') ||
    params.has('gad_source') ||
    Boolean(gadCampaign);

  if (utmSource) {
    return { source: utmSource.slice(0, 80), campaign: (utmCampaign || gadCampaign || '').slice(0, 80) || null };
  }
  if (hasGoogleClick) {
    return { source: 'google_ads', campaign: (utmCampaign || gadCampaign || '').slice(0, 80) || null };
  }

  const referrer = document.referrer?.trim();
  if (referrer) {
    try {
      const host = new URL(referrer).hostname.replace(/^www\./, '').toLowerCase();
      const ownHost = window.location.hostname.replace(/^www\./, '').toLowerCase();
      if (host && host !== ownHost && host !== 'accounts.google.com') {
        return { source: host.slice(0, 80), campaign: null };
      }
    } catch {
      // Ignore malformed referrers.
    }
  }
  return null;
}

function getAttribution(): Attribution {
  const fresh = detectAttributionFromPage();
  if (fresh) {
    cachedAttribution = fresh;
    try {
      if (fresh.source) {
        window.sessionStorage.setItem(SOURCE_KEY, fresh.source);
      }
      if (fresh.campaign) {
        window.sessionStorage.setItem(CAMPAIGN_KEY, fresh.campaign);
      } else {
        window.sessionStorage.removeItem(CAMPAIGN_KEY);
      }
    } catch {
      // Ignore private-mode storage refusals.
    }
    return fresh;
  }
  if (cachedAttribution) {
    return cachedAttribution;
  }
  try {
    const source = window.sessionStorage.getItem(SOURCE_KEY)?.trim() || null;
    const campaign = window.sessionStorage.getItem(CAMPAIGN_KEY)?.trim() || null;
    if (source || campaign) {
      cachedAttribution = { source, campaign };
      return cachedAttribution;
    }
  } catch {
    // Ignore unreadable storage.
  }
  return { source: null, campaign: null };
}

let lastTrackedPath: string | null = null;

/** Sends a cookie-free first-party funnel event via `navigator.sendBeacon`. */
export function sendFunnelEvent(event: FunnelEventName, target?: string | null, pathOverride?: string): void {
  try {
    const attribution = getAttribution();
    const payload = JSON.stringify({
      visitorId: getVisitorId(),
      event,
      path: (pathOverride ?? window.location.pathname) || '/',
      target: target ?? null,
      source: attribution.source,
      campaign: attribution.campaign,
    });
    navigator.sendBeacon(FUNNEL_ENDPOINT, new Blob([payload], { type: 'application/json' }));
  } catch {
    // Telemetry must never break UI interactions.
  }
}

export function sendPageView(pathname: string): void {
  const normalized = pathname || '/';
  if (lastTrackedPath === normalized) {
    return;
  }
  lastTrackedPath = normalized;
  sendFunnelEvent('page_view', null, normalized);
}

export function observeElementOnce(
  element: HTMLElement,
  event: FunnelEventName,
  target: string,
): (() => void) | undefined {
  if (!('IntersectionObserver' in globalThis)) {
    return undefined;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        sendFunnelEvent(event, target);
        observer.disconnect();
      }
    },
    { threshold: 0.25 },
  );
  observer.observe(element);
  return () => observer.disconnect();
}
