import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Cross2Icon, MagnifyingGlassIcon } from '@radix-ui/react-icons';
import { lazyToast } from '~/lib/lazy-toast';
import { Button } from '@ui/Button';
import { TextInput } from '@ui/TextInput';
import { loadExplorePage } from '~/lib/showcase-api';
import { normalizeHashtag, type PostView, type ShowcaseCursor } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { PostGrid } from './PostGrid';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

type Page = { posts: PostView[]; next: ShowcaseCursor | null };
type FeedFilter = { query: string; tag: string | null };

function readInitialFilter(): FeedFilter {
  if (!('window' in globalThis)) {
    return { query: '', tag: null };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    query: params.get('q')?.trim() ?? '',
    tag: normalizeHashtag(params.get('tag')),
  };
}

/**
 * `/explore`: everyone's posts, newest first, for anyone, signed in or not — with text search, clickable `#hashtag`
 * filters, and Everyone / Following switch.
 */
export function ExplorePage({ posts, next, tags = [] }: Page & { tags?: string[] }) {
  return (
    <ShowcaseViewerProvider postIds={[]}>
      <main className="mx-auto grid w-full max-w-6xl gap-5 px-3 pb-16 pt-6 sm:px-6 sm:pt-8">
        <VisualFeed
          initialPosts={posts}
          initialNext={next}
          tags={tags}
          heading="Explore"
          subtitle="Live apps built with AI. Open one to try it, or remix it into your own account."
          syncUrl
        />
      </main>
    </ShowcaseViewerProvider>
  );
}

/**
 * Reusable Instagram-style visual app feed used by both `/` (Home) and `/explore`: search bar, `#hashtag` topic
 * pills, Everyone / Following toggle, visual `PostGrid`, and cursor pagination.
 */
export function VisualFeed({
  initialPosts,
  initialNext,
  tags = [],
  heading,
  subtitle,
  syncUrl = false,
}: {
  initialPosts: PostView[];
  initialNext: ShowcaseCursor | null;
  tags?: string[];
  heading?: string;
  subtitle?: string;
  syncUrl?: boolean;
}) {
  const { viewer } = useShowcaseViewer();
  const [initialFilter] = useState<FeedFilter>(() => (syncUrl ? readInitialFilter() : { query: '', tag: null }));
  const hasInitialFilter = initialFilter.query.length > 0 || initialFilter.tag !== null;
  const [page, setPage] = useState<Page | null>(hasInitialFilter ? null : { posts: initialPosts, next: initialNext });
  const [following, setFollowing] = useState(false);
  const [searchInput, setSearchInput] = useState(initialFilter.query);
  const [activeQuery, setActiveQuery] = useState(initialFilter.query);
  const [activeTag, setActiveTag] = useState<string | null>(initialFilter.tag);
  const [loading, setLoading] = useState(false);
  const followsAnyone = viewer?.signedIn === true && viewer.followsAnyone;

  const updateUrl = useCallback(
    (query: string, tag: string | null) => {
      if (!syncUrl || !('window' in globalThis)) {
        return;
      }
      const url = new URL(window.location.href);
      if (query) {
        url.searchParams.set('q', query);
      } else {
        url.searchParams.delete('q');
      }
      if (tag) {
        url.searchParams.set('tag', tag);
      } else {
        url.searchParams.delete('tag');
      }
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    },
    [syncUrl],
  );

  const fetchFiltered = useCallback(
    (nextFollowing: boolean, nextQuery: string, nextTag: string | null, signal?: AbortSignal) => {
      if (!nextFollowing && !nextQuery && !nextTag) {
        setPage({ posts: initialPosts, next: initialNext });
        return;
      }
      setPage(null);
      loadExplorePage(null, nextFollowing, signal, { query: nextQuery, tag: nextTag })
        .then((loaded) => {
          if (!signal?.aborted) {
            setPage(loaded);
          }
        })
        .catch(() => {
          if (!signal?.aborted) {
            setPage({ posts: initialPosts, next: initialNext });
            lazyToast.error('Posts couldn’t be loaded. Try again.');
          }
        });
    },
    [initialPosts, initialNext],
  );

  useEffect(() => {
    if (!hasInitialFilter) {
      return undefined;
    }
    const controller = new AbortController();
    loadExplorePage(null, false, controller.signal, { query: initialFilter.query, tag: initialFilter.tag })
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setPage(loaded);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPage({ posts: initialPosts, next: initialNext });
          lazyToast.error('Posts couldn’t be loaded. Try again.');
        }
      });
    return () => controller.abort();
  }, [hasInitialFilter, initialFilter.query, initialFilter.tag, initialNext, initialPosts]);

  const chooseFollowing = (onlyFollowed: boolean) => {
    setFollowing(onlyFollowed);
    fetchFiltered(onlyFollowed, activeQuery, activeTag);
  };

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = searchInput.trim();
    setActiveQuery(cleaned);
    updateUrl(cleaned, activeTag);
    fetchFiltered(following, cleaned, activeTag);
  };

  const toggleTag = (tag: string | null) => {
    const nextTag = activeTag === tag ? null : tag;
    setActiveTag(nextTag);
    updateUrl(activeQuery, nextTag);
    fetchFiltered(following, activeQuery, nextTag);
  };

  const clearFilters = () => {
    setSearchInput('');
    setActiveQuery('');
    setActiveTag(null);
    updateUrl('', null);
    fetchFiltered(following, '', null);
  };

  const more = () => {
    if (!page?.next) {
      return;
    }
    setLoading(true);
    loadExplorePage(page.next, following, undefined, { query: activeQuery, tag: activeTag })
      .then((loaded) =>
        setPage((current) => ({
          posts: [...(current?.posts ?? []), ...loaded.posts],
          next: loaded.next,
        })),
      )
      .catch(() => lazyToast.error('More posts couldn’t be loaded. Try again.'))
      .finally(() => setLoading(false));
  };

  const shownTags = activeTag && !tags.includes(activeTag) ? [activeTag, ...tags] : tags;
  const hasFilters = activeQuery.length > 0 || activeTag !== null;

  return (
    <div className="grid gap-4">
      {heading ? (
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 px-1">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold tracking-tight text-content-primary">{heading}</h1>
            {subtitle ? <p className="text-sm text-content-secondary">{subtitle}</p> : null}
          </div>
          {followsAnyone ? <FeedScopeToggle following={following} onChange={chooseFollowing} /> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-2">
          <form className="relative flex min-w-[220px] flex-1 max-w-md items-center gap-1.5" onSubmit={submitSearch}>
            <MagnifyingGlassIcon
              className="pointer-events-none absolute left-2.5 size-4 text-content-tertiary"
              aria-hidden
            />
            <TextInput
              type="search"
              aria-label="Search apps"
              placeholder="Search apps, creators, or #tags…"
              value={searchInput}
              onChange={(event) => {
                const nextValue = event.target.value;
                setSearchInput(nextValue);
                if (nextValue === '' && activeQuery !== '') {
                  setActiveQuery('');
                  updateUrl('', activeTag);
                  fetchFiltered(following, '', activeTag);
                }
              }}
              className="pl-8 text-xs"
            />
            {searchInput.trim() !== activeQuery ? (
              <Button type="submit" size="xs" variant="neutral">
                Search
              </Button>
            ) : null}
          </form>
          {hasFilters ? (
            <Button size="xs" variant="subtle" icon={<Cross2Icon />} onClick={clearFilters}>
              Clear
            </Button>
          ) : null}
        </div>
        {!heading && followsAnyone ? <FeedScopeToggle following={following} onChange={chooseFollowing} /> : null}
      </div>

      {shownTags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by topic">
          {shownTags.map((tag) => {
            const selected = activeTag === tag;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleTag(tag)}
                className={classNames(
                  'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  selected
                    ? 'border-content-primary bg-content-primary text-bolt-elements-background-depth-1'
                    : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-content-secondary hover:border-content-secondary hover:text-content-primary',
                )}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      ) : null}

      {page === null ? (
        <p className="py-16 text-center text-sm text-content-tertiary" role="status">
          Loading…
        </p>
      ) : page.posts.length === 0 ? (
        <div className="grid justify-items-center gap-2 py-16 text-center text-sm text-content-secondary">
          <p>
            {hasFilters
              ? 'No apps match that filter yet.'
              : following
                ? 'The people you follow haven’t posted anything yet.'
                : 'Nothing here yet. Make an app public and publish it to be the first.'}
          </p>
          {hasFilters ? (
            <Button size="xs" variant="neutral" onClick={clearFilters}>
              Show all apps
            </Button>
          ) : null}
        </div>
      ) : (
        <PostGrid posts={page.posts} showAuthor />
      )}
      {page?.next ? (
        <div className="flex justify-center pt-2">
          <Button variant="neutral" loading={loading} onClick={more}>
            More
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function FeedScopeToggle({ following, onChange }: { following: boolean; onChange: (following: boolean) => void }) {
  return (
    <div role="group" aria-label="Whose posts" className="flex gap-1">
      <Button
        size="xs"
        variant={following ? 'subtle' : 'neutral'}
        aria-pressed={!following}
        onClick={() => onChange(false)}
      >
        Everyone
      </Button>
      <Button
        size="xs"
        variant={following ? 'neutral' : 'subtle'}
        aria-pressed={following}
        onClick={() => onChange(true)}
      >
        Following
      </Button>
    </div>
  );
}
