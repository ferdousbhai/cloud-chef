import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useState } from 'react';
import { PlusIcon } from '@radix-ui/react-icons';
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
        <nav aria-label="Discover" className="flex items-center gap-1">
          <LinkButton variant="subtle" size="xs" to="/explore">
            Explore
          </LinkButton>
        </nav>
      </div>
      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="primary"
          size="xs"
          icon={<PlusIcon />}
          aria-label="Ship an app"
          onClick={() => setShowShip(true)}
        >
          <span>
            Ship<span className="hidden sm:inline"> an app</span>
          </span>
        </Button>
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
