import { useEffect, useState, type ReactNode } from 'react';
import { formatDistanceToNowStrict } from '~/lib/dates';
import { CodeIcon, DotsHorizontalIcon, ExternalLinkIcon, ReloadIcon, RocketIcon } from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { Menu } from '@ui/Menu';
import { Spinner } from '@ui/Spinner';
import type { ProjectDeployment, ProjectDeploymentState, ProjectPerson } from '~/lib/cloudflare/org-projects.client';
import { ProjectPeople } from './ProjectPeople';

/** How a project's latest shipping run is doing, and what can be done about it. */
export type CardDeploy = {
  /** The newest shipping run's state; null before the first (or for code-only projects). */
  state: ProjectDeploymentState | null;
  reason: string | null;
  /** What a running ship is doing now, and since when (milliseconds). */
  step?: ProjectDeployment['step'];
  stepStartedAt?: number | null;
  /** Ships again after a failure; left out for someone who may only view the project. */
  onRetry?: () => void;
  retrying?: boolean;
  onShowLog?: () => void;
  /** Shows the ship's log as it runs. */
  onShowProgress?: () => void;
  /** Ships to the Worker the project's config names, which was taken, instead of the one it went to. */
  onUseWantedWorker?: () => void;
};

/** Whether a shipping run is still on its way. A superseded one counts, since a newer one is coming after it. */
export function deployInProgress(state: ProjectDeploymentState | null | undefined): boolean {
  return state === 'queued' || state === 'building' || state === 'deploying' || state === 'superseded';
}

/** One project card on the home page: name, description, live/code status, recent activity, and quick actions. */
export function ProjectCard({
  title,
  href = null,
  description = null,
  updatedAt,
  updatedBy = null,
  siteUrl,
  subtitle,
  isPublic = false,
  badge,
  deploy,
  note,
  openThreads,
  people = [],
  onPeople,
  primary,
  menuItems,
}: {
  title: string;
  /** Direct link to the project page when clicking the title. */
  href?: string | null;
  description?: string | null;
  updatedAt: string | null;
  updatedBy?: string | null;
  siteUrl: string | null;
  subtitle?: string | null;
  isPublic?: boolean;
  badge?: string;
  deploy?: CardDeploy;
  note?: string | null;
  openThreads?: { count: number; href: string } | null;
  people?: readonly ProjectPerson[];
  onPeople?: () => void;
  primary: ReactNode;
  menuItems: ReactNode;
}) {
  const shipping = deploy !== undefined && deployInProgress(deploy.state);

  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-4 shadow-xs">
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-base font-semibold text-content-primary" title={title}>
            {href ? (
              <a href={href} className="text-inherit no-underline hover:underline">
                {title}
              </a>
            ) : (
              title
            )}
          </h3>
          {isPublic ? <PublicBadge /> : null}
          <div className="ml-auto shrink-0">
            <ProjectPeople project={title} people={people} onManage={onPeople} />
          </div>
        </div>

        {description ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-content-secondary wrap-anywhere">{description}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
          {shipping ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-2 py-0.5 text-content-secondary"
            >
              <Spinner className="size-3" />
              <PublishProgress deploy={deploy} />
            </span>
          ) : siteUrl ? (
            <a
              href={siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-emerald-500/12 px-2 py-0.5 font-medium text-emerald-700 no-underline hover:underline dark:text-emerald-300"
            >
              <RocketIcon className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{siteHost(siteUrl)}</span>
            </a>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-bolt-elements-background-depth-2 px-2 py-0.5 text-content-secondary">
              <CodeIcon className="size-3 shrink-0" aria-hidden />
              Code
            </span>
          )}
          {badge ? <span className="text-content-tertiary">· {badge}</span> : null}
        </div>

        <p className="truncate text-xs text-content-tertiary">
          {subtitle ? <span className="font-mono">{subtitle}</span> : null}
          {subtitle && updatedAt ? ' · ' : null}
          {updatedAt ? (
            <>
              Updated{' '}
              <time dateTime={updatedAt}>{formatDistanceToNowStrict(new Date(updatedAt), { addSuffix: true })}</time>
              {updatedBy ? ` by ${updatedBy}` : null}
            </>
          ) : null}
        </p>

        {openThreads && openThreads.count > 0 ? (
          <p className="truncate text-xs">
            <a href={openThreads.href} className="text-content-link no-underline hover:underline">
              {openThreads.count} open {openThreads.count === 1 ? 'comment thread' : 'comment threads'}
            </a>
          </p>
        ) : null}
      </div>

      {deploy ? <DeployNote deploy={deploy} title={title} /> : null}
      {note ? (
        <p role="alert" className="text-xs wrap-anywhere text-bolt-elements-icon-error">
          {note}
        </p>
      ) : null}

      <div className="mt-auto flex min-w-0 items-center gap-2 border-t border-bolt-elements-borderColor pt-3">
        {primary}
        {siteUrl ? (
          <a
            href={siteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClassNames({ variant: 'neutral', size: 'xs' })}
            aria-label={`Open site: ${title}`}
          >
            <ExternalLinkIcon />
            Live site
          </a>
        ) : null}
        <div className="ml-auto">
          <Menu
            buttonProps={{
              variant: 'subtle',
              size: 'xs',
              title: `More for ${subtitle ?? title}`,
              icon: <DotsHorizontalIcon />,
            }}
          >
            {menuItems}
          </Menu>
        </div>
      </div>
    </li>
  );
}

function PublicBadge() {
  return (
    <span
      className="shrink-0 rounded-full border border-bolt-elements-borderColor px-2 py-0.5 text-[11px] font-medium text-content-secondary"
      title="Anyone can open this project, read its code, and remix it"
    >
      Public
    </span>
  );
}

const STEP_LABELS = {
  preparing: 'Setting up a build machine',
  installing: 'Installing packages',
  building: 'Building',
  migrating: 'Updating database',
  publishing: 'Shipping to Cloudflare',
} as const;

function PublishProgress({ deploy }: { deploy: CardDeploy }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!deploy.step) {
    return <>{deploy.state === 'queued' ? 'Waiting to start…' : 'Shipping…'}</>;
  }
  const seconds = deploy.stepStartedAt ? Math.max(0, Math.floor((now - deploy.stepStartedAt) / 1_000)) : null;
  return (
    <>
      {STEP_LABELS[deploy.step]}…{' '}
      {seconds === null ? null : (
        <span className="tabular-nums text-content-tertiary">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
      )}
    </>
  );
}

function DeployNote({ deploy, title }: { deploy: CardDeploy; title: string }) {
  if (deployInProgress(deploy.state) && deploy.onShowProgress) {
    return (
      <div className="text-xs">
        <Button size="xs" variant="subtle" onClick={deploy.onShowProgress}>
          Show progress
        </Button>
      </div>
    );
  }
  if (deploy.state === 'failed') {
    return (
      <div role="alert" className="grid gap-2 text-xs">
        <p className="text-content-secondary">
          <span className="font-medium text-bolt-elements-icon-error">{"Didn't ship"}</span>
          {deploy.reason ? <>. {deploy.reason}</> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          {deploy.onRetry ? (
            <Button
              size="xs"
              variant="neutral"
              icon={<ReloadIcon />}
              loading={deploy.retrying}
              aria-label={`Try shipping ${title} again`}
              onClick={deploy.onRetry}
            >
              Try again
            </Button>
          ) : null}
          {deploy.onShowLog ? (
            <Button size="xs" variant="subtle" onClick={deploy.onShowLog}>
              View log
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  if (deploy.state === 'succeeded' && deploy.reason) {
    return (
      <div className="grid gap-2 text-xs">
        <p className="text-content-secondary">{deploy.reason}</p>
        {deploy.onUseWantedWorker ? (
          <div>
            <Button size="xs" variant="neutral" loading={deploy.retrying} onClick={deploy.onUseWantedWorker}>
              Use the existing Worker instead
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return null;
}

function siteHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function ProjectCardSkeletons({ count = 3 }: { count?: number }) {
  return (
    <ul aria-hidden className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <li
          key={index}
          className="flex min-w-0 flex-col gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-4 motion-safe:animate-pulse"
        >
          <div className="h-4 w-2/3 rounded-sm bg-bolt-elements-background-depth-3" />
          <div className="h-3 w-full rounded-sm bg-bolt-elements-background-depth-2" />
          <div className="h-5 w-24 rounded-full bg-bolt-elements-background-depth-2" />
          <div className="mt-2 h-7 w-20 rounded bg-bolt-elements-background-depth-2" />
        </li>
      ))}
    </ul>
  );
}
