import { createClientOnlyFn } from '@tanstack/react-start';
import { ClientOnly } from '@tanstack/react-router';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Loading } from '~/components/Loading';
import type { PublicProjectView } from '~/lib/showcase';

type EmptyProps = Record<string, never>;
type HomepageProps = { featuredProjects?: PublicProjectView[] };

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

const getClientHomepage = createClientOnlyFn(() => LazyHomepage);
const getClientSettingsContent = createClientOnlyFn(() => LazySettingsContent);
const getClientNotifications = createClientOnlyFn(() => LazyNotifications);
const getClientReports = createClientOnlyFn(() => LazyReports);

export const ClientHomepage = createClientComponent<HomepageProps>(getClientHomepage, <HomepageLoadingFallback />);

export const ClientSettingsContent = createClientComponent<EmptyProps>(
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

function HomepageLoadingFallback() {
  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
      <h1 className="sr-only">GhostBuild</h1>
    </div>
  );
}
