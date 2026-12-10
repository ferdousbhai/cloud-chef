import { createFileRoute } from '@tanstack/react-router';
import { MovePage } from '~/components/move/MovePage';
import { createSocialPageHead } from '~/lib/social-meta';
import moveStyles from '~/styles/move.css?url';
import trustStyles from '~/styles/trust.css?url';

/** The same page as `/move`, opening on a Shopify shop: Shopify stays as the backend, and the storefront moves. */
export const Route = createFileRoute('/shopify')({
  head: () => {
    const head = createSocialPageHead({
      title: 'A custom storefront for your Shopify shop | CloudChef',
      description:
        'Keep Shopify for products, checkout and payments, and own everything your customers see: CloudChef rebuilds your storefront as your own web app in your own Cloudflare account.',
      path: '/shopify',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef — make your own software and share it',
    });
    return {
      ...head,
      links: [...head.links, { rel: 'stylesheet', href: trustStyles }, { rel: 'stylesheet', href: moveStyles }],
    };
  },
  component: () => <MovePage variant="shopify" />,
});
