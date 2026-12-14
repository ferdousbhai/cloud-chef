import { createFileRoute, notFound } from '@tanstack/react-router';
import { PersonPage } from '~/components/showcase/PersonPage';
import { PersonNotFound } from '~/components/showcase/PersonNotFound';
import { ShowcaseShell } from '~/components/showcase/ShowcaseShell';
import { loadPersonPage } from '~/lib/showcase-loaders';
import { createPublicPageHead } from '~/lib/social-meta';
import showcaseStyles from '~/styles/showcase.css?url';

/** A person's public profile at `/<username>`: their name, bio, and public projects. */
export const Route = createFileRoute('/$username/')({
  loader: async ({ params }) => {
    const data = await loadPersonPage({ data: params.username });
    if (!data) {
      throw notFound();
    }
    return data;
  },
  head: ({ loaderData }) => {
    if (!loaderData) {
      return { links: [{ rel: 'stylesheet', href: showcaseStyles }] };
    }
    const { person } = loaderData;
    return createPublicPageHead({
      title: `${person.name} (@${person.username}) | GhostBuild`,
      description:
        person.bio ??
        `${person.name} has ${person.projects === 1 ? '1 project' : `${person.projects} projects`} on GhostBuild.`,
      path: `/${person.username}`,
    });
  },
  component: PersonRoute,
  notFoundComponent: PersonMissing,
});

function PersonMissing() {
  const { username } = Route.useParams();
  return (
    <ShowcaseShell>
      <PersonNotFound username={username} />
    </ShowcaseShell>
  );
}

function PersonRoute() {
  const data = Route.useLoaderData();
  return (
    <ShowcaseShell>
      <PersonPage key={data.person.username} person={data.person} projects={data.projects} next={data.next} />
    </ShowcaseShell>
  );
}
