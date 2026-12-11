import { useEffect, useState, type ReactNode } from 'react';
import { formatDistanceToNowStrict } from '~/lib/dates';
import { DotsHorizontalIcon, ExternalLinkIcon, ReloadIcon } from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { Menu } from '@ui/Menu';
import { Spinner } from '@ui/Spinner';
import type { ProjectDeployment, ProjectDeploymentState, ProjectPerson } from '~/lib/cloudflare/org-projects.client';
import { ProjectPeople } from './ProjectPeople';

/** How a project CloudChef publishes itself is doing: its newest publish, and what can be done about it. */
export type CardDeploy = {
  /** The newest publish's state; null before the first. */
  state: ProjectDeploymentState | null;
  reason: string | null;
  /** What a running publish is doing now, and since when (milliseconds). */
  step?: ProjectDeployment['step'];
  stepStartedAt?: number | null;
  /** Publishes again after a failure; left out for someone who may only view the project. */
  onRetry?: () => void;
  retrying?: boolean;
  onShowLog?: () => void;
  /** Shows the publish's log as it runs. */
  onShowProgress?: () => void;
  /** Publishes to the Worker the project's config names, which was taken, instead of the one it went to. */
  onUseWantedWorker?: () => void;
};

/** Whether a publish is still on its way. A superseded one counts, since a newer one is coming after it. */
export function deployInProgress(state: ProjectDeploymentState | null | undefined): boolean {
  return state === 'queued' || state === 'building' || state === 'deploying' || state === 'superseded';
}

/** One project on the projects home: what it looks like live, when it last changed, and what can be done. */
export function ProjectCard({
  title,
  href = null,
  updatedAt,
  updatedBy = null,
  siteUrl,
  screenshotUrl = null,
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
  /** Optional direct link to the project page when clicking the thumbnail or title. */
  href?: string | null;
  updatedAt: string | null;
  updatedBy?: string | null;
  siteUrl: string | null;
  /** Public post screenshot URL (`/media/<id>.<ext>`), when available. */
  screenshotUrl?: string | null;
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
  const publishing = deploy !== undefined && deployInProgress(deploy.state);
  const thumbnail = (
    <ProjectThumbnail
      title={title}
      siteUrl={siteUrl}
      screenshotUrl={screenshotUrl}
      placeholder={
        publishing ? (
          <div
            role="status"
            className="flex aspect-16/10 items-center justify-center gap-2 bg-bolt-elements-background-depth-2 text-xs text-content-secondary"
          >
            <Spinner />
            <PublishProgress deploy={deploy} />
          </div>
        ) : undefined
      }
      unpublished={deploy?.state === 'not_deployable' ? 'Code only' : 'Not published yet'}
    />
  );
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 shadow-xs">
      <div className="relative">
        {href ? (
          <a href={href} className="block no-underline" tabIndex={-1}>
            {thumbnail}
          </a>
        ) : (
          thumbnail
        )}
        {siteUrl && publishing ? (
          <span
            role="status"
            className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 py-0.5 text-xs text-content-secondary shadow-xs"
          >
            <Spinner className="size-3" />
            {deploy?.step ? <PublishProgress deploy={deploy} /> : 'Updating…'}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3 border-t border-bolt-elements-borderColor p-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate font-medium text-content-primary" title={title}>
              {href ? (
                <a href={href} className="text-inherit no-underline hover:underline">
                  {title}
                </a>
              ) : (
                title
              )}
            </h3>
            {isPublic ? <PublicBadge /> : null}
            <ProjectPeople project={title} people={people} onManage={onPeople} />
          </div>
          {subtitle ? (
            <p className="truncate text-xs text-content-secondary" title={subtitle}>
              {subtitle}
            </p>
          ) : null}
          <p className="truncate text-xs text-content-tertiary">
            {updatedAt ? (
              <>
                Updated{' '}
                <time dateTime={updatedAt}>{formatDistanceToNowStrict(new Date(updatedAt), { addSuffix: true })}</time>
                {updatedBy ? ` by ${updatedBy}` : null}
              </>
            ) : null}
            {updatedAt && badge ? ' · ' : null}
            {badge}
          </p>
          {openThreads && openThreads.count > 0 ? (
            <p className="truncate text-xs">
              <a href={openThreads.href} className="text-content-link no-underline hover:underline">
                {openThreads.count} open {openThreads.count === 1 ? 'comment thread' : 'comment threads'}
              </a>
            </p>
          ) : null}
        </div>
        {deploy ? <DeployNote deploy={deploy} siteShown={siteUrl !== null} title={title} /> : null}
        {note ? (
          <p role="alert" className="text-xs wrap-anywhere text-bolt-elements-icon-error">
            {note}
          </p>
        ) : null}
        <div className="mt-auto flex min-w-0 items-center gap-2">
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
              Open site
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
      </div>
    </li>
  );
}

function ProjectThumbnail({
  title,
  siteUrl,
  screenshotUrl,
  placeholder,
  unpublished = 'Not published yet',
}: {
  title: string;
  siteUrl: string | null;
  screenshotUrl: string | null;
  placeholder?: ReactNode;
  unpublished?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (screenshotUrl && failedUrl !== screenshotUrl) {
    return (
      <div className="aspect-16/10 overflow-hidden bg-bolt-elements-background-depth-2">
        <img
          src={screenshotUrl}
          alt={title}
          className="size-full object-cover object-top"
          loading="lazy"
          onError={() => setFailedUrl(screenshotUrl)}
        />
      </div>
    );
  }
  if (siteUrl) {
    return (
      <div className="showcase-placeholder flex aspect-16/10 flex-col items-center justify-center gap-2 px-4 text-center">
        <span className="max-w-full truncate font-semibold tracking-tight text-content-primary">{title}</span>
        <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1/80 px-2.5 py-0.5 text-xs text-content-secondary backdrop-blur-xs">
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
          <span className="truncate">{siteHost(siteUrl)}</span>
        </span>
      </div>
    );
  }
  return (
    placeholder ?? (
      <div className="flex aspect-16/10 items-center justify-center bg-bolt-elements-background-depth-2 text-xs text-content-tertiary">
        {unpublished}
      </div>
    )
  );
}

function PublicBadge() {
  return (
    <span
      className="shrink-0 rounded border border-bolt-elements-borderColor px-1.5 py-0.5 text-xs text-content-secondary"
      title="Anyone can open this project, read its code, and remix it"
    >
      Public
    </span>
  );
}

const STEP_LABELS = {
  preparing: 'Setting up a build machine',
  installing: 'Installing the project’s packages',
  building: 'Building the site',
  migrating: 'Updating the database',
  publishing: 'Putting it live on Cloudflare',
} as const;

function PublishProgress({ deploy }: { deploy: CardDeploy }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!deploy.step) {
    return <>{deploy.state === 'queued' ? 'Waiting to start…' : 'Publishing…'}</>;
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

function DeployNote({ deploy, siteShown, title }: { deploy: CardDeploy; siteShown: boolean; title: string }) {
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
          <span className="font-medium text-bolt-elements-icon-error">{"Didn't publish"}</span>
          {deploy.reason ? <>. {deploy.reason}</> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          {deploy.onRetry ? (
            <Button
              size="xs"
              variant="neutral"
              icon={<ReloadIcon />}
              loading={deploy.retrying}
              aria-label={`Try publishing ${title} again`}
              onClick={deploy.onRetry}
            >
              Try again
            </Button>
          ) : null}
          {deploy.onShowLog ? (
            <Button size="xs" variant="subtle" onClick={deploy.onShowLog}>
              Show what happened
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
  if (deploy.state === 'not_deployable' && (siteShown || deploy.reason)) {
    return (
      <p className="text-xs text-content-secondary">
        {siteShown ? <span className="font-medium text-content-primary">Code only</span> : null}
        {siteShown && deploy.reason ? '. ' : null}
        {deploy.reason}
      </p>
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
          className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 motion-safe:animate-pulse"
        >
          <div className="aspect-16/10 bg-bolt-elements-background-depth-2" />
          <div className="flex flex-col gap-2 border-t border-bolt-elements-borderColor p-3">
            <div className="h-4 w-2/3 rounded-sm bg-bolt-elements-background-depth-3" />
            <div className="h-3 w-1/3 rounded-sm bg-bolt-elements-background-depth-2" />
            <div className="mt-2 h-7 w-16 rounded bg-bolt-elements-background-depth-2" />
          </div>
        </li>
      ))}
    </ul>
  );
}
