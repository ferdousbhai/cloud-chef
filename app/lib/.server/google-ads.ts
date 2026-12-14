import * as z from 'zod/mini';
import type { GoogleAdsPublicConfig } from '~/lib/google-ads';

const ADS_ID_PATTERN = /^AW-[0-9]{6,15}$/;
const ADS_LABEL_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

const googleAdsEnvSchema = z.looseObject({
  GOOGLE_ADS_ID: z.catch(z.optional(z.string()), undefined),
  GOOGLE_ADS_SIGNUP_LABEL: z.catch(z.optional(z.string()), undefined),
  GOOGLE_ADS_PURCHASE_LABEL: z.catch(z.optional(z.string()), undefined),
});

type GoogleAdsEnv = Partial<Env> & {
  GOOGLE_ADS_ID?: string;
  GOOGLE_ADS_SIGNUP_LABEL?: string;
  GOOGLE_ADS_PURCHASE_LABEL?: string;
};

/** Reads optional Google Ads conversion tag settings from Worker env; returns null when disabled. */
export function readGoogleAdsConfig(env: GoogleAdsEnv): GoogleAdsPublicConfig | null {
  const parsed = googleAdsEnvSchema.safeParse(env);
  if (!parsed.success) {
    return null;
  }
  const id = parsed.data.GOOGLE_ADS_ID?.trim() ?? '';
  if (!ADS_ID_PATTERN.test(id)) {
    return null;
  }
  const signup = parsed.data.GOOGLE_ADS_SIGNUP_LABEL?.trim() ?? '';
  const purchase = parsed.data.GOOGLE_ADS_PURCHASE_LABEL?.trim() ?? '';
  return {
    id,
    signupLabel: ADS_LABEL_PATTERN.test(signup) ? signup : null,
    purchaseLabel: ADS_LABEL_PATTERN.test(purchase) ? purchase : null,
  };
}
