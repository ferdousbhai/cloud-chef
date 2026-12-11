import { createFileRoute } from '@tanstack/react-router';
import { ClientHeader, ClientHomepage } from '~/components/ClientRouteComponents';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  head: () =>
    createSocialPageHead({
      title: 'CloudChef | Ship software to your own Cloudflare account',
      description:
        'Build software locally with your coding agent, push with git to your own Cloudflare account, and share live apps anyone can try and fork.',
      path: '/',
      imagePath: '/social-preview-home-v5.png',
      imageAlt: 'CloudChef — ship software to your own Cloudflare account',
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
