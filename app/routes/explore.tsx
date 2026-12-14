import { createFileRoute } from '@tanstack/react-router';
import { ExplorePage } from '~/components/showcase/ExplorePage';
import { ShowcaseShell } from '~/components/showcase/ShowcaseShell';
import { loadExplorePage } from '~/lib/showcase-loaders';
import { createPublicPageHead } from '~/lib/social-meta';

/**
 * `/explore`: public visual gallery of live apps and remixable projects across CloudChef.
 */
export const Route = createFileRoute('/explore')({
  loader: async () => loadExplorePage(),
  head: () =>
    createPublicPageHead({
      title: 'Explore | GhostBuild',
      description: 'Discover live apps built with local AI agents — preview, inspect code, or remix in one click.',
      path: '/explore',
    }),
  component: ExploreRoute,
});

function ExploreRoute() {
  const { projects, next } = Route.useLoaderData();
  return (
    <ShowcaseShell>
      <ExplorePage projects={projects} next={next} />
    </ShowcaseShell>
  );
}
