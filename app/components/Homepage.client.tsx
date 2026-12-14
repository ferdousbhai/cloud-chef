import { lazy, Suspense } from 'react';
import { Link } from '@tanstack/react-router';
import { Avatar } from '~/components/showcase/Avatar';
import { ProjectPreviewTile, VisitSitePill } from '~/components/showcase/ProjectPreview';
import { PersonLink, PostLink } from '~/components/showcase/ShowcaseLinks';
import { CodeIcon, DesktopIcon, RocketIcon } from '~/components/ui/inline-icons';
import { LazyToaster } from '~/components/ui/LazyToaster';
import { authClient } from '~/lib/auth-client';
import type { PublicProjectView } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { SignInPrompt } from './SignInPrompt';

const ProjectsHome = lazy(() =>
  import('./projects/ProjectsHome.client').then((module) => ({ default: module.ProjectsHome })),
);

export function Homepage({ featuredProjects = [] }: { featuredProjects?: PublicProjectView[] }) {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);

  return (
    <div className={classNames('cloudchef-home-shell grow p-4 sm:px-6 lg:px-8', { 'studio-hero-glow': !signedIn })}>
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
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-12 py-10 sm:py-16">
          <div className="mx-auto grid w-full max-w-xl gap-7">
            <div className="grid justify-items-center gap-3 text-center">
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-400">
                Bring your own AI — Claude, Codex, Gemini
              </span>
              <h1 className="max-w-lg font-display text-4xl font-bold tracking-tight text-content-primary text-balance sm:text-5xl">
                Your space for code &amp; live apps.
              </h1>
              <p className="max-w-md text-base leading-relaxed text-content-secondary text-pretty">
                The Lovable &amp; Replit alternative with zero built-in AI markup. Use your own Anthropic, OpenAI, or
                Gemini subscription via 1-click MCP or git — ship live with zero cloud setup.
              </p>
            </div>
            <div className="grid gap-2.5">
              <SignInPrompt title="" returnTo="/" showBrand={false} embedded />
              <p className="text-center text-xs text-content-tertiary">
                No AI credits · Browse &amp; remix free · Managed hosting from{' '}
                <Link to="/pricing" className="font-medium text-content-secondary underline hover:text-content-primary">
                  $5/mo
                </Link>
              </p>
            </div>
            <ul
              aria-label="How GhostBuild works"
              className="grid grid-cols-1 gap-3 text-center text-xs text-content-secondary sm:grid-cols-3"
            >
              <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-400">
                  <DesktopIcon className="size-4" aria-hidden />
                </span>
                <div className="grid gap-0.5">
                  <span className="text-sm font-semibold text-content-primary sm:text-xs">Use your own AI</span>
                  <span className="text-xs text-content-tertiary sm:text-[11px]">
                    Claude, Codex &amp; Gemini via MCP
                  </span>
                </div>
              </li>
              <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-400">
                  <CodeIcon className="size-4" aria-hidden />
                </span>
                <div className="grid gap-0.5">
                  <span className="text-sm font-semibold text-content-primary sm:text-xs">Own your code</span>
                  <span className="text-xs text-content-tertiary sm:text-[11px]">Git history &amp; 1-click remix</span>
                </div>
              </li>
              <li className="showcase-card flex items-center gap-3 px-4 py-3.5 text-left sm:grid sm:justify-items-center sm:gap-2 sm:px-3.5 sm:py-4 sm:text-center">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-400">
                  <RocketIcon className="size-4" aria-hidden />
                </span>
                <div className="grid gap-0.5">
                  <span className="text-sm font-semibold text-content-primary sm:text-xs">Live in seconds</span>
                  <span className="text-xs text-content-tertiary sm:text-[11px]">Zero cloud setup</span>
                </div>
              </li>
            </ul>
          </div>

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
      ? 'mx-auto grid w-full max-w-md gap-5'
      : projects.length === 2
        ? 'mx-auto grid w-full max-w-3xl gap-5 sm:grid-cols-2'
        : 'grid w-full gap-5 sm:grid-cols-2 lg:grid-cols-3';

  return (
    <section aria-label="Live on GhostBuild" className="grid gap-5 border-t border-bolt-elements-borderColor pt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="font-display text-lg font-bold tracking-tight text-content-primary sm:text-xl">
            Live on GhostBuild
          </h2>
          <p className="text-xs text-content-secondary sm:text-sm">Open any live app or remix it.</p>
        </div>
        <Link
          to="/explore"
          className="inline-flex items-center gap-1 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3.5 py-1.5 text-xs font-medium text-content-primary no-underline transition-colors hover:bg-bolt-elements-background-depth-3"
        >
          Explore gallery
        </Link>
      </div>
      <ul className={gridClass}>
        {projects.map((project) => (
          <li
            key={project.id}
            className="visual-project-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1"
          >
            <ProjectPreviewTile
              name={project.name}
              seed={`${project.owner.username}/${project.slug}`}
              siteUrl={project.siteUrl}
              siteFrameable={project.siteFrameable}
              coverUrl={project.coverUrl}
              href={project.path}
            />
            <div className="flex flex-1 flex-col gap-2 p-4">
              <PostLink
                path={project.path}
                className="line-clamp-1 text-[15px] font-semibold tracking-tight text-content-primary hover:underline"
              >
                {project.name}
              </PostLink>
              {project.description ? (
                <p className="line-clamp-2 text-xs leading-relaxed text-content-secondary wrap-anywhere">
                  {project.description}
                </p>
              ) : null}
              <div className="mt-auto flex items-center gap-2 pt-2 text-xs text-content-secondary">
                <PersonLink
                  username={project.owner.username}
                  className="flex min-w-0 items-center gap-2 text-content-secondary hover:text-content-primary hover:underline"
                >
                  <Avatar name={project.owner.name} image={project.owner.image} size={20} />
                  <span className="truncate font-mono text-[11px]">@{project.owner.username}</span>
                </PersonLink>
                {project.siteUrl ? (
                  <VisitSitePill siteUrl={project.siteUrl} projectName={project.name} className="ml-auto" />
                ) : null}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
