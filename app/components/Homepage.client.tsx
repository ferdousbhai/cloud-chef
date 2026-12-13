import { lazy, Suspense } from 'react';
import { CodeIcon, DesktopIcon, RocketIcon } from '~/components/ui/inline-icons';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';
import { classNames } from '~/utils/classNames';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);
const SignInPrompt = lazy(() => import('./SignInPrompt').then((module) => ({ default: module.SignInPrompt })));

export function Homepage() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);

  return (
    <div className={classNames('cloudchef-home-shell grow p-4 sm:px-6 lg:px-8', { 'studio-hero-glow': !signedIn })}>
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
        <div className="mx-auto my-auto grid w-full max-w-xl gap-7 py-10 sm:py-16">
          <div className="grid justify-items-center gap-3 text-center">
            <h1 className="max-w-lg font-display text-4xl font-bold tracking-tight text-content-primary text-balance sm:text-5xl">
              Your space for code &amp; live apps.
            </h1>
            <p className="max-w-md text-base leading-relaxed text-content-secondary text-pretty">
              Build locally with your AI agent. Push once to go live. Share everything from your profile.
            </p>
          </div>
          <Suspense fallback={null}>
            <SignInPrompt title="" returnTo="/" showBrand={false} embedded />
          </Suspense>
          <ul
            aria-label="How CloudChef works"
            className="grid grid-cols-1 gap-3 text-center text-xs text-content-secondary sm:grid-cols-3"
          >
            <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-400">
                <DesktopIcon className="size-4" aria-hidden />
              </span>
              <div className="grid gap-0.5">
                <span className="text-sm font-semibold text-content-primary sm:text-xs">Build locally</span>
                <span className="text-xs text-content-tertiary sm:text-[11px]">With your AI agent</span>
              </div>
            </li>
            <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-400">
                <CodeIcon className="size-4" aria-hidden />
              </span>
              <div className="grid gap-0.5">
                <span className="text-sm font-semibold text-content-primary sm:text-xs">Save your code</span>
                <span className="text-xs text-content-tertiary sm:text-[11px]">Full history &amp; remixes</span>
              </div>
            </li>
            <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-400">
                <RocketIcon className="size-4" aria-hidden />
              </span>
              <div className="grid gap-0.5">
                <span className="text-sm font-semibold text-content-primary sm:text-xs">Live in one push</span>
                <span className="text-xs text-content-tertiary sm:text-[11px]">Zero cloud setup</span>
              </div>
            </li>
          </ul>
        </div>
      )}

      <LazyToaster />
    </div>
  );
}
