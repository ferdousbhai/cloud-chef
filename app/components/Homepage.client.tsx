import { lazy, Suspense } from 'react';
import { CodeIcon, DesktopIcon, RocketIcon } from '~/components/ui/inline-icons';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);
const SignInPrompt = lazy(() => import('./SignInPrompt').then((module) => ({ default: module.SignInPrompt })));

export function Homepage() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);

  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
      {isPending ? (
        <h1 className="sr-only">CloudChef</h1>
      ) : signedIn ? (
        <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-5 pb-12">
          <h1 className="sr-only">CloudChef</h1>
          <Suspense fallback={null}>
            <ProjectsHome />
          </Suspense>
        </div>
      ) : (
        <div className="mx-auto grid w-full max-w-lg gap-6 py-8 sm:py-14">
          <div className="grid gap-2 text-center">
            <h1 className="font-display text-3xl font-bold tracking-tight text-content-primary sm:text-4xl">
              Your space for code &amp; live apps.
            </h1>
            <p className="text-sm text-content-secondary">
              Build with your local AI. Push once to go live. Share like a profile.
            </p>
          </div>
          <Suspense fallback={null}>
            <SignInPrompt title="Sign in" returnTo="/" showBrand={false} />
          </Suspense>
          <ul
            aria-label="How CloudChef works"
            className="grid grid-cols-3 gap-2.5 text-center text-xs text-content-secondary"
          >
            <li className="showcase-card grid justify-items-center gap-1.5 px-3 py-3.5">
              <DesktopIcon className="size-4 text-content-primary" aria-hidden />
              <span className="font-medium text-content-primary">Build locally</span>
              <span className="text-[11px] text-content-tertiary">With your AI agent</span>
            </li>
            <li className="showcase-card grid justify-items-center gap-1.5 px-3 py-3.5">
              <CodeIcon className="size-4 text-content-primary" aria-hidden />
              <span className="font-medium text-content-primary">Save your code</span>
              <span className="text-[11px] text-content-tertiary">Full history &amp; remixes</span>
            </li>
            <li className="showcase-card grid justify-items-center gap-1.5 px-3 py-3.5">
              <RocketIcon className="size-4 text-content-primary" aria-hidden />
              <span className="font-medium text-content-primary">Live in one push</span>
              <span className="text-[11px] text-content-tertiary">Zero cloud setup</span>
            </li>
          </ul>
        </div>
      )}

      <LazyToaster />
    </div>
  );
}
