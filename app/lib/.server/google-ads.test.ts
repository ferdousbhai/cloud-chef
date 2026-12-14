// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { encodeGoogleAdsConfig, trackGoogleAdsPurchase } from '~/lib/google-ads';
import { readGoogleAdsConfig } from './google-ads';

afterEach(() => {
  delete window.gtag;
  delete window.dataLayer;
  window.sessionStorage.clear();
  document.head.replaceChildren();
});

describe('Google Ads conversion configuration and tracking', () => {
  it('returns null when GOOGLE_ADS_ID is missing or malformed and parses valid env settings', () => {
    expect(readGoogleAdsConfig({})).toBeNull();
    expect(readGoogleAdsConfig({ GOOGLE_ADS_ID: 'not-valid' })).toBeNull();
    expect(
      readGoogleAdsConfig({
        GOOGLE_ADS_ID: 'AW-123456789',
        GOOGLE_ADS_SIGNUP_LABEL: 'abcDEF_123',
        GOOGLE_ADS_PURCHASE_LABEL: 'xyz789-QWE',
      }),
    ).toEqual({
      id: 'AW-123456789',
      signupLabel: 'abcDEF_123',
      purchaseLabel: 'xyz789-QWE',
    });
  });

  it('reads config from meta tag and deduplicates purchase conversions per Stripe checkout session', () => {
    const meta = document.createElement('meta');
    meta.name = 'ghostbuild-ads';
    meta.content = encodeGoogleAdsConfig({
      id: 'AW-123456789',
      signupLabel: 'signup_lbl',
      purchaseLabel: 'purchase_lbl',
    });
    document.head.appendChild(meta);

    expect(trackGoogleAdsPurchase({ transactionId: 'cs_live_1', value: 20 })).toBe(true);
    expect(trackGoogleAdsPurchase({ transactionId: 'cs_live_1', value: 20 })).toBe(false);
    expect(trackGoogleAdsPurchase({ transactionId: 'cs_live_2', value: 5 })).toBe(true);

    expect(window.dataLayer).toEqual([
      [
        'event',
        'conversion',
        { send_to: 'AW-123456789/purchase_lbl', value: 20, currency: 'USD', transaction_id: 'cs_live_1' },
      ],
      [
        'event',
        'conversion',
        { send_to: 'AW-123456789/purchase_lbl', value: 5, currency: 'USD', transaction_id: 'cs_live_2' },
      ],
    ]);
  });
});
