import { createClientOnlyFn } from '@tanstack/react-start';
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useState } from 'react';
import { Button } from '@ui/Button';
import { authClient } from '~/lib/auth-client';
import { BrandLink } from '~/components/BrandLink';
import { LinkButton } from '~/components/ui/LinkButton';

const LazySignedInHeaderControls = lazy(() =>
  import('./SignedInHeaderControls.client').then((module) => ({ default: module.SignedInHeaderControls })),
);
const LazyShipAppDialog = lazy(() =>
  import('~/components/projects/ShipAppDialog.client').then((module) => ({ default: module.ShipAppDialog })),
);
const getSignedInHeaderControls = createClientOnlyFn(() => LazySignedInHeaderControls);
const getShipAppDialog = createClientOnlyFn(() => LazyShipAppDialog);

export function Header() {
  const { data: session, isPending } = authClient.useSession();
  const [showShip, setShowShip] = useState(false);
  const SignedInHeaderControls = session ? getSignedInHeaderControls() : undefined;
  const ShipAppDialog = showShip ? getShipAppDialog() : undefined;

  return (
    <header className="cloudchef-header flex h-(--header-height) items-center overflow-x-auto overflow-y-hidden border-b px-3 py-0.5 sm:px-4">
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
              className: 'bg-bolt-elements-background-depth-3 text-content-primary',
            }}
            className="rounded-full px-3 py-1 text-xs font-medium text-content-secondary no-underline transition-colors hover:bg-bolt-elements-background-depth-3/70 hover:text-content-primary"
          >
            Explore
          </Link>
          <Link
            to="/pricing"
            activeProps={{
              className: 'bg-bolt-elements-background-depth-3 text-content-primary',
            }}
            className="rounded-full px-3 py-1 text-xs font-medium text-content-secondary no-underline transition-colors hover:bg-bolt-elements-background-depth-3/70 hover:text-content-primary"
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
          <LinkButton variant="neutral" size="xs" to="/sign-in">
            Sign in
          </LinkButton>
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
