import { createClientOnlyFn } from '@tanstack/react-start';
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Button } from '@ui/Button';
import { authClient, signInWithGoogle } from '~/lib/auth-client';
import { trackFunnelEvent } from '~/lib/funnel';
import { BrandLink } from '~/components/BrandLink';

const LazySignedInHeaderControls = lazy(() =>
  import('./SignedInHeaderControls.client').then((module) => ({ default: module.SignedInHeaderControls })),
);
const LazyShipAppDialog = lazy(() =>
  import('~/components/projects/ShipAppDialog.client').then((module) => ({ default: module.ShipAppDialog })),
);
const getSignedInHeaderControls = createClientOnlyFn(() => LazySignedInHeaderControls);
const getShipAppDialog = createClientOnlyFn(() => LazyShipAppDialog);
const loadWebMcp = createClientOnlyFn(() => import('~/lib/webmcp.client'));

export function Header() {
  const { data: session, isPending } = authClient.useSession();
  const [showShip, setShowShip] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const signedIn = Boolean(session);
  const SignedInHeaderControls = session ? getSignedInHeaderControls() : undefined;
  const ShipAppDialog = showShip ? getShipAppDialog() : undefined;

  useEffect(() => {
    if (!document.modelContext && !navigator.modelContext) {
      return undefined;
    }
    let canceled = false;
    let unregister: (() => void) | undefined;
    void loadWebMcp()?.then(({ registerGhostBuildWebMcp }) => {
      if (!canceled) {
        unregister = registerGhostBuildWebMcp({ signedIn });
      }
    });
    return () => {
      canceled = true;
      unregister?.();
    };
  }, [signedIn]);

  const startSignIn = async () => {
    trackFunnelEvent('sign_in_click', 'header');
    setSigningIn(true);
    try {
      const returnTo =
        window.location.pathname === '/sign-in' || window.location.pathname === '/sign-in/'
          ? new URL('/', window.location.origin).href
          : window.location.href;
      await signInWithGoogle(returnTo);
    } catch (failure) {
      const [{ lazyToast }, { messageOf }] = await Promise.all([
        import('~/lib/lazy-toast'),
        import('~/lib/json-request'),
      ]);
      lazyToast.error(messageOf(failure, 'Unable to start Google sign-in.'));
      setSigningIn(false);
    }
  };

  return (
    <header className="cloudchef-header sticky top-0 z-40 flex h-(--header-height) items-center overflow-x-auto overflow-y-hidden border-b bg-background-primary/80 px-3 py-0.5 backdrop-blur-xl sm:px-5">
      <div className="z-40 flex shrink-0 items-center gap-3 text-content-primary">
        <BrandLink
          variant="header"
          className="flex items-center gap-2 rounded-md text-content-primary no-underline hover:text-content-primary hover:no-underline"
          nameClassName="cloudchef-brand-name font-display text-lg font-bold leading-none text-content-primary"
        />
        <nav aria-label="Primary" className="flex items-center gap-1 pl-1">
          <Link
            to="/explore"
            activeProps={{
              className: 'text-content-primary font-semibold',
            }}
            className="rounded-md px-2.5 py-1 text-[13px] font-medium text-content-secondary no-underline transition-colors hover:text-content-primary"
          >
            Explore
          </Link>
          <Link
            to="/pricing"
            activeProps={{
              className: 'text-content-primary font-semibold',
            }}
            className="rounded-md px-2.5 py-1 text-[13px] font-medium text-content-secondary no-underline transition-colors hover:text-content-primary"
          >
            Pricing
          </Link>
        </nav>
      </div>
      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-2">
        {session ? (
          <Button
            variant="primary"
            size="xs"
            icon={
              <svg
                width="15"
                height="15"
                viewBox="0 0 15 15"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden
              >
                <path
                  d="M8 2.75a.5.5 0 0 0-1 0V7H2.75a.5.5 0 0 0 0 1H7v4.25a.5.5 0 0 0 1 0V8h4.25a.5.5 0 0 0 0-1H8V2.75Z"
                  fill="currentColor"
                  fillRule="evenodd"
                  clipRule="evenodd"
                />
              </svg>
            }
            aria-label="New project"
            onClick={() => setShowShip(true)}
          >
            <span>
              New<span className="hidden sm:inline"> project</span>
            </span>
          </Button>
        ) : null}
        {SignedInHeaderControls && session ? (
          <Suspense fallback={null}>
            {/* oxlint-disable-next-line react/static-components */}
            <SignedInHeaderControls session={session} />
          </Suspense>
        ) : !isPending ? (
          <Button variant="neutral" size="xs" loading={signingIn} onClick={() => void startSignIn()}>
            Sign in
          </Button>
        ) : null}
      </div>
      {ShipAppDialog ? (
        <Suspense fallback={null}>
          {/* oxlint-disable-next-line react/static-components */}
          <ShipAppDialog onClose={() => setShowShip(false)} />
        </Suspense>
      ) : null}
    </header>
  );
}
