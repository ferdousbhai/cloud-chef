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
        <Suspense fallback={null}>
          <SignInPrompt
            title="Sign in to CloudChef"
            description="Build personalized projects, store code, and ship on your own Cloudflare."
            returnTo="/"
            showBrand={false}
          />
        </Suspense>
      )}

      <LazyToaster />
    </div>
  );
}
