import { createServerFn } from '@tanstack/react-start';
import { env } from 'cloudflare:workers';
import {
  findPersonPage,
  findProjectByAddress,
  listExploreProjects,
  listFeaturedProjects,
} from '~/lib/cloudflare/data/posts.server';
import type { PublicPerson, PublicProjectView, ShowcaseCursor } from '~/lib/showcase';

/**
 * Server loaders for public profile pages (`/<username>`) and project pages (`/<owner>/<slug>`).
 * Only public data is read here so SSR responses are identical for every visitor. Private projects and signed-in
 * permissions load in the browser after hydration.
 */

const USERNAME = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const SLUG = /^[a-z0-9-]{1,64}$/;

/** The control plane's database. Absent only where pages are rendered without one (the built-server smoke test). */
function database(): D1Database | null {
  // SAFETY: the Worker's bindings, except in the smoke test, whose stand-in module may have none at all.
  return (env as Partial<Env> | undefined)?.DB ?? null;
}

export type PersonPageData = {
  person: PublicPerson;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
} | null;

/** `/<username>`: the person and their public projects, or null when nobody by that name has a public profile. */
export const loadPersonPage = createServerFn({ method: 'GET' })
  .validator((username: string) => username)
  .handler(async ({ data: username }): Promise<PersonPageData> => {
    const db = database();
    if (!db || !USERNAME.test(username)) {
      return null;
    }
    return findPersonPage(db, username);
  });

export type ProjectPageData = PublicProjectView | null;

/** `/<owner>/<slug>`: the public project at that address, or null when missing or private. */
export const loadProjectPage = createServerFn({ method: 'GET' })
  .validator((address: { owner: string; slug: string }) => address)
  .handler(async ({ data }): Promise<ProjectPageData> => {
    const db = database();
    if (!db || !USERNAME.test(data.owner) || !SLUG.test(data.slug)) {
      return null;
    }
    return findProjectByAddress(db, data.owner, data.slug);
  });

export type ExplorePageData = {
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
};

/** `/explore`: initial page of public live projects for SSR. */
export const loadExplorePage = createServerFn({ method: 'GET' }).handler(async (): Promise<ExplorePageData> => {
  const db = database();
  if (!db) {
    return { projects: [], next: null };
  }
  return listExploreProjects(db, { sort: 'latest', viewerId: null });
});

/** `/`: highlighted public live projects for the signed-out visual showcase strip. */
export const loadFeaturedProjects = createServerFn({ method: 'GET' }).handler(
  async (): Promise<PublicProjectView[]> => {
    const db = database();
    if (!db) {
      return [];
    }
    return listFeaturedProjects(db, 6);
  },
);
