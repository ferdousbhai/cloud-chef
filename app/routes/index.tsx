import { createFileRoute } from '@tanstack/react-router';
import { Homepage } from '~/components/Homepage';
import { Header } from '~/components/header/Header';
import { loadFeaturedProjects } from '~/lib/showcase-loaders';
import { createSocialPageHead } from '~/lib/social-meta';
import { TrustFooter } from '~/components/trust/TrustLinks';

export const Route = createFileRoute('/')({
  loader: async () => loadFeaturedProjects(),
  head: () =>
    createSocialPageHead({
      title: 'GhostBuild: Use your own AI, ship live',
      description:
        'Turn chats in Gemini, Claude, or ChatGPT into live personal apps you can share with a link. Bring your own AI; hosting starts at $5/mo.',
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
      <Homepage featuredProjects={featuredProjects} />
      <TrustFooter />
    </div>
  );
}
