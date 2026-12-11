import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { ExternalLinkIcon, ReloadIcon } from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import {
  loadProjectDeployments,
  retryProjectDeploy,
  shortCommit,
  type ProjectDeploymentRun,
  type ProjectDeploymentsResponse,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { timeAgo } from '~/lib/showcase';

const DeployLogDialog = lazy(() =>
  import('~/components/projects/DeployLogDialog.client').then((module) => ({ default: module.DeployLogDialog })),
);

const ACTIVE_STATES = new Set<ProjectDeploymentRun['state']>(['queued', 'building', 'deploying']);
const REFRESH_MS = 4_000;

/**
 * Deploys tab for a project page: lists production (`main`) and branch preview deployments with live status polling,
 * build log viewer (for members), and Retry action (for editors).
 */
export function ProjectDeploysTab({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [data, setData] = useState<ProjectDeploymentsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logRun, setLogRun] = useState<ProjectDeploymentRun | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const fetchRuns = useCallback(
    (signal?: AbortSignal) =>
      loadProjectDeployments(projectId, signal)
        .then((loaded) => {
          if (!signal?.aborted) {
            setData(loaded);
            setError(null);
          }
          return loaded;
        })
        .catch((cause) => {
          if (!signal?.aborted) {
            setError(messageOf(cause, 'Deployments could not be loaded.'));
          }
          return null;
        }),
    [projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchRuns(controller.signal);
    return () => controller.abort();
  }, [fetchRuns]);

  const hasActive = (data?.deployments ?? []).some((run) => ACTIVE_STATES.has(run.state));
  useEffect(() => {
    if (!hasActive) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void fetchRuns();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [hasActive, fetchRuns]);

  const retry = async (run: ProjectDeploymentRun, toWantedWorker?: true) => {
    setRetryingId(run.id);
    try {
      await retryProjectDeploy(projectId, run.id, toWantedWorker ? { toWantedWorker: true } : {});
      lazyToast.success('Publish started.');
      await fetchRuns();
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Publish could not be retried. Try again.'));
    } finally {
      setRetryingId(null);
    }
  };

  if (error && !data) {
    return (
      <div role="alert" className="showcase-card p-6 text-sm text-content-secondary">
        {error}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="showcase-card flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
        <Spinner /> Loading deployments…
      </div>
    );
  }
  if (data.deployments.length === 0) {
    return (
      <div className="showcase-card grid gap-2 p-6 text-sm text-content-secondary">
        <p className="font-medium text-content-primary">No deploys yet.</p>
        <p>
          Push <code className="font-mono text-xs">main</code> to publish live, or push another branch for a preview.
        </p>
      </div>
    );
  }

  const latestLiveId = data.deployments.find((run) => run.kind === 'production' && run.state === 'succeeded')?.id;

  return (
    <div className="grid gap-3">
      <div className="showcase-card divide-y divide-bolt-elements-borderColor overflow-hidden">
        {data.deployments.map((run) => {
          const active = ACTIVE_STATES.has(run.state);
          const isLive = run.id === latestLiveId;
          const when = timeAgo(Date.parse(run.updatedAt));
          return (
            <div key={run.id} className="grid gap-2 px-4 py-3.5 text-sm sm:flex sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1 grid gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <DeployStatusBadge state={run.state} step={run.step} isLive={isLive} />
                  <span className="rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 text-xs font-medium text-content-primary">
                    {run.kind === 'production' ? 'Production' : 'Preview'}
                  </span>
                  <code className="font-mono text-xs text-content-primary">{run.branch}</code>
                  <code className="font-mono text-xs text-content-tertiary">{shortCommit(run.commit)}</code>
                  {run.workerName ? (
                    <span className="text-xs text-content-tertiary">Worker {run.workerName}</span>
                  ) : null}
                </div>
                {run.url ? (
                  <a
                    href={run.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex w-fit items-center gap-1 text-xs text-content-link hover:underline"
                  >
                    {run.url}
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                ) : null}
                {run.reason ? <p className="text-xs text-content-secondary">{run.reason}</p> : null}
                <p className="text-xs text-content-tertiary">{/^\d/.test(when) ? `${when} ago` : when}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {data.canViewLogs ? (
                  <Button size="xs" variant="neutral" onClick={() => setLogRun(run)}>
                    {active ? 'Progress' : 'View log'}
                  </Button>
                ) : null}
                {data.canRetry && run.state === 'failed' ? (
                  <Button
                    size="xs"
                    variant="neutral"
                    icon={<ReloadIcon />}
                    loading={retryingId === run.id}
                    onClick={() => void retry(run)}
                  >
                    Retry
                  </Button>
                ) : null}
                {data.canRetry && run.state === 'succeeded' && run.wantedWorkerName ? (
                  <Button
                    size="xs"
                    variant="neutral"
                    loading={retryingId === run.id}
                    onClick={() => void retry(run, true)}
                  >
                    Deploy as {run.wantedWorkerName}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {logRun ? (
        <Suspense fallback={null}>
          <DeployLogDialog
            orgProjectId={projectId}
            deploymentId={logRun.id}
            name={projectName}
            live={ACTIVE_STATES.has(logRun.state)}
            onClose={() => setLogRun(null)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function DeployStatusBadge({
  state,
  step,
  isLive,
}: {
  state: ProjectDeploymentRun['state'];
  step: ProjectDeploymentRun['step'];
  isLive: boolean;
}) {
  if (isLive) {
    return (
      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
        Live
      </span>
    );
  }
  switch (state) {
    case 'succeeded':
      return (
        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          Succeeded
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
          <Spinner /> Queued
        </span>
      );
    case 'building':
    case 'deploying':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
          <Spinner /> {step ? capitalize(step) : capitalize(state)}
        </span>
      );
    case 'failed':
      return (
        <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-300">
          Failed
        </span>
      );
    case 'not_deployable':
      return (
        <span className="rounded-full bg-bolt-elements-background-depth-2 px-2 py-0.5 text-xs font-medium text-content-secondary">
          Code only
        </span>
      );
    case 'superseded':
      return (
        <span className="rounded-full bg-bolt-elements-background-depth-2 px-2 py-0.5 text-xs font-medium text-content-tertiary">
          Superseded
        </span>
      );
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
