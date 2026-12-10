import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useState } from 'react';
import { pageHasParam, PROVE_ADDRESS_WITH_GOOGLE, PROVE_ADDRESS_WITH_PARAM } from '~/lib/sign-in-account-notice';

const LazyProveWithGoogle = lazy(() =>
  import('~/components/ProveWithGoogle.client').then((mod) => ({ default: mod.ProveWithGoogle })),
);
const getProveWithGoogle = createClientOnlyFn(() => LazyProveWithGoogle);

/**
 * The last step for someone whose Google address already had an account made with Cloudflare: back from
 * Cloudflare and signed in, they go through Google once more, which proves the address on that account, so
 * Google opens it from then on. A page without the parameter asks nothing, the session included, and loads
 * none of the auth client.
 */
export function ProveAddressAfterCloudflare() {
  const [asked] = useState(() => pageHasParam(PROVE_ADDRESS_WITH_PARAM, PROVE_ADDRESS_WITH_GOOGLE));
  if (!asked) {
    return null;
  }
  const ProveWithGoogle = getProveWithGoogle();
  return (
    <Suspense fallback={null}>
      {/* oxlint-disable-next-line react/static-components */}
      <ProveWithGoogle />
    </Suspense>
  );
}
