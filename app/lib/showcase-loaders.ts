import { createServerFn } from '@tanstack/react-start';
import { env } from 'cloudflare:workers';
import { readOnlyDb } from '~/lib/.server/d1-read';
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
    return findPersonPage(readOnlyDb(db), username);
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
    return findProjectByAddress(readOnlyDb(db), data.owner, data.slug);
  });

export type ExplorePageData = {
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
};

const FEATURED_CACHE_KEY = 'https://ghostbuild.dev/__internal/cache/featured-projects/v1';
const FEATURED_CACHE_TTL_SECONDS = 45;
const EXPLORE_CACHE_KEY = 'https://ghostbuild.dev/__internal/cache/explore-latest/v1';
const EXPLORE_CACHE_TTL_SECONDS = 30;

function edgeCache(): Cache | null {
  if (!('caches' in globalThis)) {
    return null;
  }
  // SAFETY: Cloudflare Workers exposes `caches.default` on the standard global `CacheStorage`.
  const cacheStorage = globalThis.caches as CacheStorage & { default?: Cache };
  return cacheStorage.default ?? null;
}

async function cachedPublicJson<T>(cacheKey: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const cache = edgeCache();
  if (!cache) {
    return load();
  }
  const key = new Request(cacheKey);
  try {
    const hit = await cache.match(key);
    if (hit) {
      // SAFETY: only JSON payloads serialized by this helper are stored under these internal cache keys.
      return (await hit.json()) as T;
    }
  } catch {
    // Fall through to live D1 read if edge cache lookup fails.
  }
  const fresh = await load();
  try {
    await cache.put(
      key,
      new Response(JSON.stringify(fresh), {
        headers: {
          'content-type': 'application/json',
          'cache-control': `public, max-age=${ttlSeconds}`,
        },
      }),
    );
  } catch {
    // Non-fatal: serve fresh data even if cache write is skipped.
  }
  return fresh;
}

/** `/explore`: initial page of public live projects for SSR. */
export const loadExplorePage = createServerFn({ method: 'GET' }).handler(async (): Promise<ExplorePageData> => {
  const db = database();
  if (!db) {
    return { projects: [], next: null };
  }
  return cachedPublicJson(EXPLORE_CACHE_KEY, EXPLORE_CACHE_TTL_SECONDS, () =>
    listExploreProjects(readOnlyDb(db), { sort: 'latest', viewerId: null }),
  );
});

/** `/`: highlighted public live projects for the signed-out visual showcase strip. */
export const loadFeaturedProjects = createServerFn({ method: 'GET' }).handler(
  async (): Promise<PublicProjectView[]> => {
    const db = database();
    if (!db) {
      return [];
    }
    return cachedPublicJson(FEATURED_CACHE_KEY, FEATURED_CACHE_TTL_SECONDS, () =>
      listFeaturedProjects(readOnlyDb(db), 6),
    );
  },
);
