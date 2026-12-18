import { lazy, Suspense } from 'react';
import { Link } from '@tanstack/react-router';
import { ShowcaseProjectCard } from '~/components/showcase/ShowcaseProjectCard';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';
import type { PublicProjectView } from '~/lib/showcase';
import { SignInPrompt } from './SignInPrompt';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);

export function Homepage({ featuredProjects = [] }: { featuredProjects?: PublicProjectView[] }) {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);

  return (
    <div className="cloudchef-home-shell grow px-3 pb-12 pt-4 sm:px-6 lg:px-8">
      {isPending ? (
        <h1 className="sr-only">GhostBuild</h1>
      ) : signedIn ? (
        <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-5 pb-12">
          <h1 className="sr-only">GhostBuild</h1>
          <Suspense fallback={null}>
            <ProjectsHome />
          </Suspense>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-10 pb-8 pt-6 sm:gap-12 sm:pt-12">
          <section className="mx-auto grid w-full max-w-xl justify-items-center gap-6 text-center">
            <div className="grid gap-3">
              <p className="font-mono text-xs text-content-tertiary">claude · codex · gemini</p>
              <h1 className="font-display text-[clamp(2.25rem,4.8vw,3.5rem)] font-medium leading-[1.06] tracking-[-0.038em] text-content-primary text-balance">
                Use your own AI. Ship live.
              </h1>
              <p className="mx-auto max-w-md text-sm leading-relaxed text-content-secondary text-pretty sm:text-[15px]">
                Bring the AI subscription you already pay for. Edit and ship live from desktop, web, or mobile from
                $5/mo.
              </p>
            </div>
            <div className="grid w-full justify-items-center gap-2.5">
              <SignInPrompt title="" returnTo="/" showBrand={false} embedded />
              <p className="text-xs text-content-tertiary">
                Browse free · Hosting from{' '}
                <Link to="/pricing" className="text-content-secondary underline hover:text-content-primary">
                  $5/mo
                </Link>
              </p>
            </div>
          </section>

          {featuredProjects.length > 0 ? <FeaturedGallery projects={featuredProjects} /> : null}
        </div>
      )}

      <LazyToaster />
    </div>
  );
}

function FeaturedGallery({ projects }: { projects: PublicProjectView[] }) {
  const gridClass =
    projects.length === 1
      ? 'mx-auto grid w-full max-w-2xl gap-3'
      : projects.length === 2
        ? 'mx-auto grid w-full max-w-5xl gap-3 sm:grid-cols-2'
        : 'grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-3';

  return (
    <section aria-label="Live on GhostBuild" className="grid gap-5">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <h2 className="font-mono text-xs text-content-tertiary">Live on GhostBuild</h2>
        <Link
          to="/explore"
          className="text-xs font-medium text-content-secondary no-underline transition-colors hover:text-content-primary"
        >
          Explore all →
        </Link>
      </div>
      <ul className={gridClass}>
        {projects.map((project, index) => (
          <ShowcaseProjectCard key={project.id} project={project} eager={index < 6} />
        ))}
      </ul>
    </section>
  );
}
