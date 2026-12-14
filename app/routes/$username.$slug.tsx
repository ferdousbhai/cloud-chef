import { createFileRoute, notFound, redirect } from '@tanstack/react-router';
import { MemberPost, PostPage } from '~/components/showcase/PostPage';
import { ShowcaseShell } from '~/components/showcase/ShowcaseShell';
import { loadProjectPage } from '~/lib/showcase-loaders';
import { createPublicPageHead } from '~/lib/social-meta';
import showcaseStyles from '~/styles/showcase.css?url';

/**
 * A project's page at `/<owner>/<slug>` (its git address without `.git`). Public projects render on the server for
 * anyone; private projects resolve in the browser for invited members (`MemberPost`).
 */
export const Route = createFileRoute('/$username/$slug')({
  loader: async ({ params }) => {
    const project = await loadProjectPage({ data: { owner: params.username, slug: params.slug } });
    if (!project) {
      throw notFound();
    }
    if (project.slug !== params.slug) {
      throw redirect({
        to: '/$username/$slug',
        params: { username: params.username, slug: project.slug },
        statusCode: 301,
      });
    }
    return project;
  },
  head: ({ loaderData, params }) => {
    if (!loaderData) {
      return { links: [{ rel: 'stylesheet', href: showcaseStyles }] };
    }
    const path = `/${params.username}/${params.slug}`;
    return createPublicPageHead({
      title: `${loaderData.owner.username}/${loaderData.name} | GhostBuild`,
      description: loaderData.description || `${loaderData.name} by ${loaderData.owner.name} on GhostBuild.`,
      path,
      imagePath: loaderData.coverUrl,
      imageAlt: `${loaderData.name} by @${loaderData.owner.username} on GhostBuild`,
    });
  },
  component: ProjectRoute,
  notFoundComponent: ProjectMissing,
});

function ProjectMissing() {
  const { username, slug } = Route.useParams();
  return (
    <ShowcaseShell>
      <MemberPost owner={username} slug={slug} />
    </ShowcaseShell>
  );
}

function ProjectRoute() {
  const project = Route.useLoaderData();
  return (
    <ShowcaseShell>
      <PostPage key={project.id} project={project} />
    </ShowcaseShell>
  );
}
