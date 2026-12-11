import { createClientOnlyFn } from '@tanstack/react-start';
import { ClientOnly } from '@tanstack/react-router';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { BrandLink } from '~/components/BrandLink';
import { HomeHeroCopy } from '~/components/HomeHeroCopy';
import { Loading } from '~/components/Loading';
import { PostGrid } from '~/components/showcase/PostGrid';
import { LinkButton } from '~/components/ui/LinkButton';
import type { ExplorePageData } from '~/lib/showcase-loaders';

type EmptyProps = Record<string, never>;

/** A client-only component, showing `fallback` on the server and while its code loads. */
function createClientComponent<TProps extends object>(getComponent: () => ComponentType<TProps>, fallback: ReactNode) {
  function HydratedClientComponent(props: TProps) {
    // The same module-level lazy component on every call (see the Lazy* constants below): nothing is made here.
    const Component = getComponent();
    return (
      <Suspense fallback={fallback}>
        {/* oxlint-disable-next-line react/static-components */}
        <Component {...props} />
      </Suspense>
    );
  }

  return function ClientComponent(props: TProps) {
    return (
      <ClientOnly fallback={fallback}>
        <HydratedClientComponent {...props} />
      </ClientOnly>
    );
  };
}

const LazyHeader = lazy(() => import('~/components/header/Header').then((mod) => ({ default: mod.Header })));
const LazyHomepage = lazy(() => import('~/components/Homepage.client').then((mod) => ({ default: mod.Homepage })));
const LazySettingsContent = lazy(() =>
  import('~/components/SettingsContent.client').then((mod) => ({ default: mod.SettingsContent })),
);
const LazyNotifications = lazy(() =>
  import('~/components/showcase/Notifications.client').then((mod) => ({ default: mod.Notifications })),
);
const LazyReports = lazy(() =>
  import('~/components/showcase/Reports.client').then((mod) => ({ default: mod.Reports })),
);
const LazyTelemetryPreference = lazy(() =>
  import('~/components/trust/TelemetryPreference.client').then((mod) => ({ default: mod.TelemetryPreference })),
);

const getClientHeader = createClientOnlyFn(() => LazyHeader);
const getClientHomepage = createClientOnlyFn(() => LazyHomepage);
const getClientSettingsContent = createClientOnlyFn(() => LazySettingsContent);
const getClientNotifications = createClientOnlyFn(() => LazyNotifications);
const getClientReports = createClientOnlyFn(() => LazyReports);
const getClientTelemetryPreference = createClientOnlyFn(() => LazyTelemetryPreference);

export const ClientHeader = createClientComponent<EmptyProps>(getClientHeader, <HeaderLoadingFallback />);

export function ClientHomepage({ initialFeed }: { initialFeed: ExplorePageData }) {
  const fallback = <HomepageLoadingFallback initialFeed={initialFeed} />;
  return (
    <ClientOnly fallback={fallback}>
      <HydratedHomepage initialFeed={initialFeed} fallback={fallback} />
    </ClientOnly>
  );
}

function HydratedHomepage({ initialFeed, fallback }: { initialFeed: ExplorePageData; fallback: ReactNode }) {
  const Homepage = getClientHomepage();
  return (
    <Suspense fallback={fallback}>
      {/* oxlint-disable-next-line react/static-components */}
      <Homepage initialFeed={initialFeed} />
    </Suspense>
  );
}

export const ClientSettingsContent = createClientComponent<{ authorizationError?: string | null }>(
  getClientSettingsContent,
  <Loading message="Loading settings…" />,
);
export const ClientNotifications = createClientComponent<EmptyProps>(
  getClientNotifications,
  <Loading message="Loading notifications…" />,
);
export const ClientReports = createClientComponent<EmptyProps>(
  getClientReports,
  <Loading message="Loading reports…" />,
);
export const ClientTelemetryPreference = createClientComponent<EmptyProps>(getClientTelemetryPreference, null);

function HeaderLoadingFallback() {
  return (
    <header className="cloudchef-header flex h-(--header-height) items-center overflow-x-auto overflow-y-hidden border-b px-3 py-0.5 sm:px-4">
      <div className="z-40 flex shrink-0 items-center gap-3 text-content-primary">
        <BrandLink
          variant="header"
          className="flex items-center gap-2 rounded-md text-content-primary no-underline"
          nameClassName="cloudchef-brand-name font-display text-lg font-bold leading-none text-content-primary"
        />
        <nav aria-label="Discover" className="hidden items-center gap-1 sm:flex">
          <LinkButton variant="subtle" size="xs" to="/explore">
            Explore
          </LinkButton>
        </nav>
      </div>
      <span className="sr-only" role="status">
        Loading navigation…
      </span>
    </header>
  );
}

function HomepageLoadingFallback({ initialFeed }: { initialFeed: ExplorePageData }) {
  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
      <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-6 pb-12">
        <section className="cloudchef-home-copy grid max-w-2xl gap-3 py-4 sm:py-6" aria-labelledby="loading-intro">
          <HomeHeroCopy headingId="loading-intro" pitch />
        </section>
        {initialFeed.posts.length > 0 ? <PostGrid posts={initialFeed.posts} showAuthor /> : null}
      </div>
    </div>
  );
}
