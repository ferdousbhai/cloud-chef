import { createFileRoute } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { env } from 'cloudflare:workers';
import { PricingPage } from '~/components/showcase/PricingPage';
import { readStripeConfig } from '~/lib/.server/hosting/stripe';
import { createPublicPageHead } from '~/lib/social-meta';

const loadPricingConfig = createServerFn({ method: 'GET' }).handler(() => {
  return { stripeEnabled: readStripeConfig(env).configured };
});

export const Route = createFileRoute('/pricing')({
  loader: () => loadPricingConfig(),
  head: () =>
    createPublicPageHead({
      title: 'Pricing | GhostBuild',
      description: 'Hosting for apps built with your own AI: $5/mo Starter, $20/mo Pro, or free with an invite.',
      path: '/pricing',
    }),
  component: PricingRoute,
});

function PricingRoute() {
  const { stripeEnabled } = Route.useLoaderData();
  return <PricingPage initialStripeEnabled={stripeEnabled} />;
}
