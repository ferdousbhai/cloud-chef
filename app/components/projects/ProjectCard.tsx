import { useEffect, useState, type ReactNode } from 'react';
import { formatDistanceToNowStrict } from '~/lib/dates';
import { DotsHorizontalIcon, ExternalLinkIcon, ReloadIcon } from '~/components/ui/inline-icons';
import { Button, buttonClassNames } from '@ui/Button';
import { Menu } from '@ui/Menu';
import { Spinner } from '@ui/Spinner';
import { ProjectPreviewTile } from '~/components/showcase/ProjectPreview';
import type { ProjectDeployment, ProjectDeploymentState, ProjectPerson } from '~/lib/cloudflare/org-projects.client';
import { ProjectPeople } from './ProjectPeople';

/** How a project's latest deployment run is doing, and what can be done about it. */
export type CardDeploy = {
  state: ProjectDeploymentState | null;
  reason: string | null;
  step?: ProjectDeployment['step'];
  stepStartedAt?: number | null;
  onRetry?: () => void;
  retrying?: boolean;
  onShowLog?: () => void;
  onShowProgress?: () => void;
};

/** Whether a deployment run is still in progress. */
export function deployInProgress(state: ProjectDeploymentState | null | undefined): boolean {
  return state === 'queued' || state === 'building' || state === 'deploying' || state === 'superseded';
}

/**
 * Visual project card for the signed-in home grid: live preview / gradient cover, title, caption,
 * status & collaborators, and crisp quick actions.
 */
export function ProjectCard({
  title,
  href = null,
  description = null,
  updatedAt,
  updatedBy = null,
  siteUrl,
  siteFrameable = null,
  coverUrl = null,
  pinned = false,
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
  href?: string | null;
  description?: string | null;
  updatedAt: string | null;
  updatedBy?: string | null;
  siteUrl: string | null;
  siteFrameable?: boolean | null;
  coverUrl?: string | null;
  pinned?: boolean;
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
    <li className="visual-project-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 shadow-xs">
      <ProjectPreviewTile
        name={title}
        seed={subtitle ?? title}
        siteUrl={siteUrl}
        siteFrameable={siteFrameable}
        coverUrl={coverUrl}
        pinned={pinned}
        isPublic={isPublic}
        showPrivacyBadge
        shipping={shipping}
        href={href}
      />

      <div className="flex flex-1 flex-col gap-3 p-4">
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
            <div className="ml-auto shrink-0">
              <ProjectPeople project={title} people={people} onManage={onPeople} />
            </div>
          </div>

          {description ? (
            <p className="line-clamp-2 text-xs leading-relaxed text-content-secondary wrap-anywhere">{description}</p>
          ) : null}

          {shipping ? (
            <div className="pt-0.5 text-xs">
              <span
                role="status"
                className="inline-flex items-center gap-1.5 rounded-full border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-2.5 py-0.5 text-content-secondary"
              >
                <Spinner className="size-3" />
                <PublishProgress deploy={deploy} />
              </span>
            </div>
          ) : null}

          <p className="truncate text-xs text-content-tertiary">
            {subtitle ? <span className="font-mono">{subtitle}</span> : null}
            {badge ? (
              <>
                {subtitle ? ' · ' : ''}
                {badge}
              </>
            ) : null}
            {(subtitle || badge) && updatedAt ? ' · ' : null}
            {updatedAt ? (
              <>
                <time dateTime={updatedAt}>{formatDistanceToNowStrict(new Date(updatedAt), { addSuffix: true })}</time>
                {updatedBy ? ` by ${updatedBy}` : null}
              </>
            ) : null}
          </p>

          {openThreads && openThreads.count > 0 ? (
            <p className="truncate text-xs">
              <a href={openThreads.href} className="text-content-link no-underline hover:underline">
                {openThreads.count} open {openThreads.count === 1 ? 'comment' : 'comments'}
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
              Live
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

const STEP_LABELS = {
  preparing: 'Getting ready',
  installing: 'Setting things up',
  building: 'Building',
  migrating: 'Updating data',
  publishing: 'Going live',
} as const;

function PublishProgress({ deploy }: { deploy: CardDeploy }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!deploy.step) {
    return <>{deploy.state === 'queued' ? 'Starting…' : 'Going live…'}</>;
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
          See details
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
              See details
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  return null;
}

export function ProjectCardSkeletons({ count = 3 }: { count?: number }) {
  return (
    <ul aria-hidden className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <li
          key={index}
          className="overflow-hidden rounded-2xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1"
        >
          <div className="aspect-16/10 w-full animate-pulse bg-bolt-elements-background-depth-2" />
          <div className="grid gap-2.5 p-4">
            <div className="h-4 w-1/2 animate-pulse rounded bg-bolt-elements-background-depth-2" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-bolt-elements-background-depth-2" />
            <div className="mt-2 h-7 w-2/3 animate-pulse rounded bg-bolt-elements-background-depth-2" />
          </div>
        </li>
      ))}
    </ul>
  );
}
