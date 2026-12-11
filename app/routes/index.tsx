import { createFileRoute } from '@tanstack/react-router';
import { ClientHeader, ClientHomepage } from '~/components/ClientRouteComponents';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  head: () =>
    createSocialPageHead({
      title: 'CloudChef',
      description: 'Ship and share apps running on your own Cloudflare account.',
      path: '/',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef',
    }),
  component: Index,
});

function Index() {
  return (
    <div className="flex min-h-full flex-col bg-bolt-elements-background-depth-1">
      <ClientHeader />
      <ClientHomepage />
      <TrustFooter />
    </div>
  );
}
