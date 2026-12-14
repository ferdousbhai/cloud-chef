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
  const heroProject = featuredProjects[0] ?? null;
  const moreProjects = featuredProjects.slice(1);

  return (
    <div className="cloudchef-home-shell grow p-4 sm:px-6 lg:px-8">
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
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-14 py-10 sm:py-16">
          <section
            className={
              heroProject
                ? 'grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] lg:gap-12'
                : 'mx-auto grid w-full max-w-lg justify-items-center gap-7 text-center'
            }
          >
            <div
              className={
                heroProject
                  ? 'grid justify-items-center gap-6 text-center lg:justify-items-start lg:text-left'
                  : 'grid justify-items-center gap-6 text-center'
              }
            >
              <div className="grid gap-3">
                <p className="font-mono text-xs text-content-tertiary">claude · codex · gemini · antigravity</p>
                <h1 className="font-display text-[clamp(2.25rem,5.5vw,3.75rem)] font-bold leading-[1.03] tracking-[-0.04em] text-content-primary text-balance">
                  Use your own AI. Ship live.
                </h1>
                <p className="max-w-md text-base leading-relaxed text-content-secondary text-pretty">
                  Keep the AI subscription you already pay for. Connect via MCP or git; GhostBuild stores your code and
                  hosts it live from $5/mo.
                </p>
              </div>
              <div className="grid w-full max-w-sm gap-2.5">
                <SignInPrompt title="" returnTo="/" showBrand={false} embedded />
                <p
                  className={
                    heroProject ? 'text-xs text-content-tertiary lg:text-left' : 'text-xs text-content-tertiary'
                  }
                >
                  Browse free · Hosting from{' '}
                  <Link
                    to="/pricing"
                    className="font-medium text-content-secondary underline hover:text-content-primary"
                  >
                    $5/mo
                  </Link>
                </p>
              </div>
            </div>

            {heroProject ? (
              <div className="grid gap-3">
                {moreProjects.length === 0 ? (
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-mono text-xs text-content-tertiary">Live on GhostBuild</h2>
                    <Link
                      to="/explore"
                      className="text-xs font-medium text-content-secondary no-underline hover:text-content-primary hover:underline"
                    >
                      See all
                    </Link>
                  </div>
                ) : null}
                <ul className="grid">
                  <ShowcaseProjectCard project={heroProject} />
                </ul>
              </div>
            ) : null}
          </section>

          {moreProjects.length > 0 ? <FeaturedGallery projects={moreProjects} /> : null}
        </div>
      )}

      <LazyToaster />
    </div>
  );
}

function FeaturedGallery({ projects }: { projects: PublicProjectView[] }) {
  const gridClass =
    projects.length === 1
      ? 'grid w-full max-w-md gap-5'
      : projects.length === 2
        ? 'grid w-full gap-5 sm:grid-cols-2'
        : 'grid w-full gap-5 sm:grid-cols-2 lg:grid-cols-3';

  return (
    <section aria-label="Live on GhostBuild" className="grid gap-5 border-t border-bolt-elements-borderColor pt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold tracking-tight text-content-primary sm:text-xl">
          Live on GhostBuild
        </h2>
        <Link
          to="/explore"
          className="inline-flex min-h-8 items-center rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 text-xs font-medium text-content-primary no-underline transition-colors hover:bg-bolt-elements-background-depth-3"
        >
          See all
        </Link>
      </div>
      <ul className={gridClass}>
        {projects.map((project) => (
          <ShowcaseProjectCard key={project.id} project={project} />
        ))}
      </ul>
    </section>
  );
}
