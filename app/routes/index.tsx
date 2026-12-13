import { createFileRoute } from '@tanstack/react-router';
import { ClientHomepage } from '~/components/ClientRouteComponents';
import { Header } from '~/components/header/Header';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  head: () =>
    createSocialPageHead({
      title: 'CloudChef',
      description:
        'Build personalized projects, store code, and ship to your own Cloudflare account with Antigravity or any AI coding agent.',
      path: '/',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef',
    }),
  component: Index,
});

function Index() {
  return (
    <div className="flex min-h-full flex-col bg-bolt-elements-background-depth-1">
      <Header />
      <ClientHomepage />
      <TrustFooter />
    </div>
  );
}
