import { createFileRoute } from '@tanstack/react-router';
import { MovePage } from '~/components/move/MovePage';
import { createSocialPageHead } from '~/lib/social-meta';
import moveStyles from '~/styles/move.css?url';
import trustStyles from '~/styles/trust.css?url';

/** A site someone runs on a rented platform, moved in: rebuilt as their own web app in their own Cloudflare account. */
export const Route = createFileRoute('/move')({
  head: () => {
    const head = createSocialPageHead({
      title: 'Move your site to your own web app | CloudChef',
      description:
        'Leave the rented platform, keep what works, own the rest: CloudChef rebuilds a Shopify shop, WordPress site or other hosted site as your own web app in your own Cloudflare account.',
      path: '/move',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef — make your own software and share it',
    });
    return {
      ...head,
      links: [...head.links, { rel: 'stylesheet', href: trustStyles }, { rel: 'stylesheet', href: moveStyles }],
    };
  },
  component: () => <MovePage variant="move" />,
});
