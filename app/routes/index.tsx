import { createFileRoute } from '@tanstack/react-router';
import { ClientHomepage } from '~/components/ClientRouteComponents';
import { Header } from '~/components/header/Header';
import { loadFeaturedProjects } from '~/lib/showcase-loaders';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  loader: async () => loadFeaturedProjects(),
  head: () =>
    createSocialPageHead({
      title: 'GhostBuild',
      description:
        'Your visual space for code and live apps. Build locally with your AI coding agent, push with git, and share live deployments from your profile.',
      path: '/',
      imagePath: '/social-preview-home-v6.png',
      imageAlt: 'GhostBuild',
    }),
  component: Index,
});

function Index() {
  const featuredProjects = Route.useLoaderData();
  return (
    <div className="flex min-h-full flex-col bg-bolt-elements-background-depth-1">
      <Header />
      <ClientHomepage featuredProjects={featuredProjects} />
      <TrustFooter />
    </div>
  );
}
