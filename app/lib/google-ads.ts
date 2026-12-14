const ADS_ID_PATTERN = /^AW-[0-9]{6,15}$/;
const ADS_LABEL_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

export type GoogleAdsPublicConfig = {
  id: string;
  signupLabel: string | null;
  purchaseLabel: string | null;
};

type GtagCommand =
  | ['js', Date]
  | ['config', string]
  | ['event', 'conversion', { send_to: string; value?: number; currency?: string; transaction_id?: string }];

declare global {
  interface Window {
    dataLayer?: GtagCommand[];
    gtag?: (...args: GtagCommand) => void;
  }
}

const PURCHASE_SENT_PREFIX = 'ghostbuild:ads-purchase:';

/** Encodes public Google Ads tag config into a single compact meta string. */
export function encodeGoogleAdsConfig(config: GoogleAdsPublicConfig): string {
  return `${config.id}|${config.signupLabel ?? ''}|${config.purchaseLabel ?? ''}`;
}

function decodeGoogleAdsConfig(raw: string | null | undefined): GoogleAdsPublicConfig | null {
  if (!raw) {
    return null;
  }
  const [id = '', signup = '', purchase = ''] = raw.split('|');
  if (!ADS_ID_PATTERN.test(id)) {
    return null;
  }
  return {
    id,
    signupLabel: ADS_LABEL_PATTERN.test(signup) ? signup : null,
    purchaseLabel: ADS_LABEL_PATTERN.test(purchase) ? purchase : null,
  };
}

/** Fires the Google Ads paid subscription conversion with Stripe's session ID as transaction_id for deduplication. */
export function trackGoogleAdsPurchase(args: {
  transactionId: string;
  value: number;
  currency?: string;
  config?: GoogleAdsPublicConfig | null;
}): boolean {
  if (!('window' in globalThis)) {
    return false;
  }
  const config =
    args.config ??
    decodeGoogleAdsConfig(document.querySelector<HTMLMetaElement>('meta[name="ghostbuild-ads"]')?.content);
  if (!config?.purchaseLabel) {
    return false;
  }
  const dedupeKey = `${PURCHASE_SENT_PREFIX}${args.transactionId}`;
  try {
    if (window.sessionStorage.getItem(dedupeKey) === '1') {
      return false;
    }
    window.sessionStorage.setItem(dedupeKey, '1');
  } catch {
    // Continue even if storage is unavailable.
  }
  window.dataLayer = window.dataLayer ?? [];
  if (!window.gtag) {
    window.gtag = (...cmd: GtagCommand) => {
      window.dataLayer?.push(cmd);
    };
  }
  window.gtag('event', 'conversion', {
    send_to: `${config.id}/${config.purchaseLabel}`,
    value: args.value,
    currency: args.currency ?? 'USD',
    transaction_id: args.transactionId,
  });
  return true;
}
