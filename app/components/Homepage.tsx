import { lazy, Suspense, useState } from 'react';
import { createClientOnlyFn } from '@tanstack/react-start';
import { Link } from '@tanstack/react-router';
import { Modal } from '@ui/Modal';
import { McpSetupCard } from '~/components/projects/McpSetupCard';
import { ShowcaseProjectCard } from '~/components/showcase/ShowcaseProjectCard';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';
import type { PublicProjectView } from '~/lib/showcase';
import { SignInPrompt } from './SignInPrompt';

const LazyProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);
const getProjectsHome = createClientOnlyFn(() => LazyProjectsHome);

export function Homepage({ featuredProjects = [] }: { featuredProjects?: PublicProjectView[] }) {
  const { data: session } = authClient.useSession();
  const [connectOpen, setConnectOpen] = useState(false);
  const signedIn = Boolean(session);
  const ProjectsHome = signedIn ? getProjectsHome() : undefined;

  return (
    <div className="cloudchef-home-shell grow px-3 pb-12 pt-4 sm:px-6 lg:px-8">
      {ProjectsHome ? (
        <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-5 pb-12">
          <h1 className="sr-only">GhostBuild</h1>
          <Suspense fallback={null}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectsHome />
          </Suspense>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-10 pb-8 pt-8 sm:gap-12 sm:pt-14">
          <section className="mx-auto grid w-full max-w-lg justify-items-center gap-5 text-center">
            <div className="grid gap-2.5">
              <h1 className="font-display text-[clamp(2.25rem,4.8vw,3.5rem)] font-medium leading-[1.06] tracking-[-0.038em] text-content-primary text-balance">
                Use your own AI. Ship live.
              </h1>
              <p className="text-sm text-content-secondary sm:text-[15px]">
                Code hosting and live deploys via MCP or git.
              </p>
            </div>
            <div className="grid w-full justify-items-center gap-2.5">
              <SignInPrompt title="" returnTo="/" showBrand={false} embedded />
              <p className="font-mono text-xs text-content-tertiary">
                <Link to="/pricing" className="text-content-secondary no-underline hover:text-content-primary">
                  $5/mo
                </Link>
                {' · '}
                <a
                  href="/support#connect-your-ai-app-mcp"
                  onClick={(event) => {
                    event.preventDefault();
                    setConnectOpen(true);
                  }}
                  className="text-content-secondary no-underline hover:text-content-primary"
                >
                  ghostbuild.dev/mcp
                </a>
              </p>
            </div>
          </section>

          {featuredProjects.length > 0 ? <FeaturedGallery projects={featuredProjects} /> : null}
        </div>
      )}

      {connectOpen ? (
        <Modal
          onClose={() => setConnectOpen(false)}
          title="Connect your AI"
          description="Use Gemini, Claude, Antigravity, Codex, or Chrome extensions directly with your GhostBuild repos."
        >
          <McpSetupCard />
        </Modal>
      ) : null}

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
