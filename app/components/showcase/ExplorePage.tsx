import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@ui/Button';
import { lazyToast } from '~/lib/lazy-toast';
import { loadExploreProjects } from '~/lib/showcase-api';
import { type ExploreSort, type PublicProjectView, type ShowcaseCursor } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { ShowcaseProjectCard } from './ShowcaseProjectCard';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

/**
 * `/explore`: visual gallery of live apps and remixable projects across GhostBuild.
 */
export function ExplorePage({
  projects: initialProjects,
  next: initialNext,
}: {
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
}) {
  const [sort, setSort] = useState<ExploreSort>('latest');
  const [search, setSearch] = useState('');
  const [projects, setProjects] = useState(initialProjects);
  const [next, setNext] = useState(initialNext);
  const [switching, setSwitching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const didMount = useRef(false);
  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);

  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        setSwitching(true);
        loadExploreProjects(sort, null, controller.signal, search)
          .then((page) => {
            if (!controller.signal.aborted) {
              setProjects(page.projects);
              setNext(page.next);
            }
          })
          .catch(() => {
            if (!controller.signal.aborted) {
              lazyToast.error('Could not load projects right now.');
            }
          })
          .finally(() => {
            if (!controller.signal.aborted) {
              setSwitching(false);
            }
          });
      },
      search.trim() ? 220 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [sort, search]);

  const loadMore = () => {
    if (!next) {
      return;
    }
    setLoadingMore(true);
    loadExploreProjects(sort, next, undefined, search)
      .then((page) => {
        setProjects((current) => [...current, ...page.projects]);
        setNext(page.next);
      })
      .catch(() => lazyToast.error('More projects could not be loaded.'))
      .finally(() => setLoadingMore(false));
  };

  return (
    <ShowcaseViewerProvider projectIds={projectIds}>
      <ExplorePageContent
        sort={sort}
        search={search}
        projects={projects}
        next={next}
        switching={switching}
        loadingMore={loadingMore}
        onChangeSort={setSort}
        onChangeSearch={setSearch}
        onLoadMore={loadMore}
      />
    </ShowcaseViewerProvider>
  );
}

function ExplorePageContent({
  sort,
  search,
  projects,
  next,
  switching,
  loadingMore,
  onChangeSort,
  onChangeSearch,
  onLoadMore,
}: {
  sort: ExploreSort;
  search: string;
  projects: PublicProjectView[];
  next: ShowcaseCursor | null;
  switching: boolean;
  loadingMore: boolean;
  onChangeSort: (sort: ExploreSort) => void;
  onChangeSearch: (nextSearch: string) => void;
  onLoadMore: () => void;
}) {
  const { viewer, hasLiked, likeCountFor, toggleLike } = useShowcaseViewer();
  const trimmedSearch = search.trim();
  const sorts: readonly { id: ExploreSort; label: string }[] = viewer?.signedIn
    ? [
        { id: 'latest', label: 'Latest' },
        { id: 'popular', label: 'Most loved' },
        { id: 'following', label: 'Following' },
      ]
    : [
        { id: 'latest', label: 'Latest' },
        { id: 'popular', label: 'Most loved' },
      ];

  return (
    <main className="mx-auto w-full max-w-[1520px] px-3 pb-16 pt-6 sm:px-6 sm:pt-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="grid gap-1">
          <h1 className="font-display text-2xl font-medium tracking-[-0.03em] text-content-primary sm:text-3xl">
            Explore
          </h1>
          <p className="text-sm text-content-secondary">Live apps built with local AI agents.</p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <input
            type="search"
            value={search}
            onChange={(event) => onChangeSearch(event.target.value)}
            placeholder="Search apps or @creators…"
            aria-label="Search public projects"
            className="h-9 w-full rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 text-xs text-content-primary placeholder:text-content-tertiary sm:w-56"
          />
          <div
            role="tablist"
            aria-label="Sort projects"
            className="inline-flex items-center gap-1 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-1"
          >
            {sorts.map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={sort === option.id}
                onClick={() => onChangeSort(option.id)}
                className={classNames(
                  'rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
                  sort === option.id
                    ? 'bg-content-primary text-bolt-elements-background-depth-1'
                    : 'text-content-secondary hover:text-content-primary',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <section aria-label="Public projects" className="mt-6 sm:mt-8">
        {switching ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((item) => (
              <div
                key={item}
                className="aspect-16/10 animate-pulse rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/60"
              />
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div className="showcase-card grid justify-items-center gap-3 px-6 py-16 text-center">
            <p className="text-base font-semibold text-content-primary">
              {trimmedSearch
                ? `No projects matching “${trimmedSearch}”`
                : sort === 'following'
                  ? 'Your following feed is quiet'
                  : 'No public projects yet'}
            </p>
            <p className="max-w-sm text-sm text-content-secondary">
              {trimmedSearch
                ? 'Try a different keyword or clear the search.'
                : sort === 'following'
                  ? 'Follow people to see their shipped apps here.'
                  : 'Make a project public to show it here.'}
            </p>
            {trimmedSearch ? (
              <Button size="sm" variant="neutral" onClick={() => onChangeSearch('')}>
                Clear search
              </Button>
            ) : sort === 'following' ? (
              <Button size="sm" variant="neutral" onClick={() => onChangeSort('latest')}>
                Browse latest
              </Button>
            ) : null}
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((project, index) => (
              <ShowcaseProjectCard
                key={project.id}
                project={project}
                eager={index < 6}
                like={{
                  liked: hasLiked(project.id),
                  count: likeCountFor(project.id, project.likeCount ?? 0),
                  onToggle: () => toggleLike(project.id, project.likeCount ?? 0),
                }}
              />
            ))}
          </ul>
        )}
        {next && !switching ? (
          <div className="mt-8 flex justify-center">
            <Button variant="neutral" loading={loadingMore} onClick={onLoadMore}>
              Load more
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
