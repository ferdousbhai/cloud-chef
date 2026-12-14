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
      title: 'GhostBuild — Bring your own AI. Ship live apps.',
      description:
        'The Replit & Lovable alternative for people who already have Claude, Codex, or Gemini. Connect via 1-click MCP or git, store your code, and ship live from $5/mo—zero AI credit markup.',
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
