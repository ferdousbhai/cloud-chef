import { lazy, Suspense } from 'react';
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
        <div className="mx-auto grid w-full max-w-lg gap-6 py-6 sm:py-10">
          <Suspense fallback={null}>
            <SignInPrompt
              title="Sign in to CloudChef"
              description="Build personalized projects, store code, and ship on your own Cloudflare."
              returnTo="/"
              showBrand={false}
            />
          </Suspense>
          <ol
            aria-label="How CloudChef works"
            className="grid gap-2.5 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/50 p-4 text-xs text-content-secondary"
          >
            <li className="flex items-start gap-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 font-semibold text-content-primary">
                1
              </span>
              <span>
                <strong className="font-medium text-content-primary">Sign in</strong> — connect your Cloudflare account
                for your own projects, or join a shared project with no Cloudflare needed.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 font-semibold text-content-primary">
                2
              </span>
              <span>
                <strong className="font-medium text-content-primary">Copy one prompt into Antigravity</strong> (or
                Claude Code / Codex) to connect automatically.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 font-semibold text-content-primary">
                3
              </span>
              <span>
                <strong className="font-medium text-content-primary">Build, store, and ship</strong> — any code saves
                cleanly; add <code className="font-mono">cloudflare.config.ts</code> to go live on every push.
              </span>
            </li>
          </ol>
        </div>
      )}

      <LazyToaster />
    </div>
  );
}
