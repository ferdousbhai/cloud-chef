import { lazy, Suspense, useEffect, useState } from 'react';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { VisualFeed } from '~/components/showcase/ExplorePage';
import { ShowcaseViewerProvider } from '~/components/showcase/ViewerContext';
import { authClient } from '~/lib/auth-client';
import type { ExplorePageData } from '~/lib/showcase-loaders';
import { captureProductEvent } from '~/lib/telemetry.client';
import { classNames } from '~/utils/classNames';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);

type HomeView = 'feed' | 'apps';

function readInitialHomeView(): HomeView {
  if (!('window' in globalThis)) {
    return 'feed';
  }
  return new URLSearchParams(window.location.search).get('view') === 'apps' ? 'apps' : 'feed';
}

export function Homepage({ initialFeed }: { initialFeed: ExplorePageData }) {
  const { data: session } = authClient.useSession();
  const [view, setView] = useState<HomeView>(readInitialHomeView);

  useEffect(() => {
    void captureProductEvent('landing_viewed');
  }, []);

  const selectView = (next: HomeView) => {
    setView(next);
    if ('window' in globalThis) {
      const url = new URL(window.location.href);
      if (next === 'feed') {
        url.searchParams.delete('view');
      } else {
        url.searchParams.set('view', 'apps');
      }
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  };

  const signedIn = Boolean(session);

  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
      <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-5 pb-12">
        <h1 className="sr-only">CloudChef</h1>
        {signedIn ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bolt-elements-borderColor pb-3 pt-1">
            <div role="tablist" aria-label="Home view" className="flex items-center gap-1">
              <HomeTabButton active={view === 'feed'} label="Feed" onClick={() => selectView('feed')} />
              <HomeTabButton active={view === 'apps'} label="My apps" onClick={() => selectView('apps')} />
            </div>
          </div>
        ) : null}

        {!signedIn || view === 'feed' ? (
          <ShowcaseViewerProvider postIds={[]}>
            <VisualFeed
              initialPosts={initialFeed.posts}
              initialNext={initialFeed.next}
              tags={initialFeed.tags}
              syncUrl={false}
            />
          </ShowcaseViewerProvider>
        ) : (
          <Suspense fallback={null}>
            <ProjectsHome />
          </Suspense>
        )}
      </div>

      <LazyToaster active={signedIn} />
    </div>
  );
}

function HomeTabButton({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={classNames(
        'rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
        active
          ? 'bg-content-primary text-bolt-elements-background-depth-1'
          : 'text-content-secondary hover:bg-bolt-elements-background-depth-2 hover:text-content-primary',
      )}
    >
      {label}
    </button>
  );
}
