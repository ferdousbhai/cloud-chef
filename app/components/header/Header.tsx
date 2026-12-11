import { lazy, Suspense } from 'react';
import { authClient } from '~/lib/auth-client';
import { BrandLink } from '~/components/BrandLink';
import { LinkButton } from '~/components/ui/LinkButton';

const SignedInHeaderControls = lazy(() =>
  import('./SignedInHeaderControls.client').then((module) => ({ default: module.SignedInHeaderControls })),
);

export function Header() {
  const { data: session, isPending } = authClient.useSession();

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
        {session ? (
          <Suspense fallback={null}>
            <SignedInHeaderControls session={session} />
          </Suspense>
        ) : !isPending ? (
          <LinkButton variant="neutral" size="xs" to="/sign-in">
            Sign in
          </LinkButton>
        ) : null}
      </div>
    </header>
  );
}
