import { createFileRoute } from '@tanstack/react-router';
import { ClientHeader, ClientHomepage } from '~/components/ClientRouteComponents';
import { loadExplorePage } from '~/lib/showcase-loaders';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  loader: () => loadExplorePage(),
  head: () =>
    createSocialPageHead({
      title: 'CloudChef',
      description: 'Live apps running on Cloudflare. Try one, remix it, or ship your own.',
      path: '/',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef',
    }),
  component: Index,
});

function Index() {
  const feed = Route.useLoaderData();
  return (
    <div className="flex min-h-full flex-col bg-bolt-elements-background-depth-1">
      <ClientHeader />
      <ClientHomepage initialFeed={feed} />
      <TrustFooter />
    </div>
  );
}
