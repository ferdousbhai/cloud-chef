import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  CheckCircledIcon,
  CopyIcon,
  CounterClockwiseClockIcon,
  ExclamationTriangleIcon,
  ExternalLinkIcon,
  ReloadIcon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { ConfirmationDialog } from '@ui/ConfirmationDialog';
import { Spinner } from '@ui/Spinner';
import { enableShippingPrompt, fixDeployPrompt, fixRuntimeErrorPrompt, fixSecretLeakPrompt } from '~/lib/ai-prompts';
import {
  loadProjectDeployments,
  loadProjectHealth,
  restoreProjectVersion,
  retryProjectDeploy,
  shortCommit,
  type ProjectDeploymentRun,
  type ProjectDeploymentsResponse,
  type ProjectHealthResponse,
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
 * Versions & Health tab for a project page: shows plain-English Safety & Health (secret scan, 24h runtime errors,
 * custom domains) for members, lists production & preview versions with live polling, 1-click "Restore this version"
 * rollback, build log viewer, and 1-click "Copy fix prompt for AI" on failures or errors.
 */
export function ProjectDeploysTab({
  projectId,
  projectName,
  fullName = null,
  canEdit = false,
}: {
  projectId: string;
  projectName: string;
  fullName?: string | null;
  canEdit?: boolean;
}) {
  const [data, setData] = useState<ProjectDeploymentsResponse | null>(null);
  const [health, setHealth] = useState<ProjectHealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logRun, setLogRun] = useState<ProjectDeploymentRun | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<ProjectDeploymentRun | null>(null);
  const [restoring, setRestoring] = useState(false);

  const projectRef = fullName ?? projectId;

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
            setError(messageOf(cause, 'Versions could not be loaded.'));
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

  const canViewHealth = data?.canViewLogs === true;
  useEffect(() => {
    if (!canViewHealth) {
      return undefined;
    }
    const controller = new AbortController();
    loadProjectHealth(projectId, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setHealth(loaded);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [canViewHealth, projectId]);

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

  const copyPrompt = (prompt: string, label = 'Copied fix prompt for your AI.') => {
    void navigator.clipboard
      .writeText(prompt)
      .then(() => lazyToast.success(label))
      .catch(() => lazyToast.error('Could not copy to clipboard.'));
  };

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

  const confirmRestore = async () => {
    if (!restoreTarget) {
      return;
    }
    setRestoring(true);
    try {
      await restoreProjectVersion(projectId, restoreTarget.commit);
      lazyToast.success(`Restoring version ${shortCommit(restoreTarget.commit)}…`);
      setRestoreTarget(null);
      await fetchRuns();
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'That version could not be restored. Try again.'));
    } finally {
      setRestoring(false);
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
        <Spinner /> Loading versions…
      </div>
    );
  }

  const latestLiveId = data.deployments.find((run) => run.kind === 'production' && run.state === 'succeeded')?.id;

  return (
    <div className="grid gap-4">
      {health ? <HealthSummaryCard health={health} projectRef={projectRef} onCopyPrompt={copyPrompt} /> : null}

      {data.deployments.length === 0 ? (
        <div className="showcase-card grid gap-3 p-6 text-sm text-content-secondary">
          <div className="grid gap-1">
            <p className="font-semibold text-content-primary">Code only (not live yet)</p>
            <p>
              Push an <code className="font-mono text-xs">index.html</code>, a web app with a build script, or a{' '}
              <code className="font-mono text-xs">ghostbuild.json</code> to{' '}
              <code className="font-mono text-xs">main</code> and GhostBuild deploys it automatically.
            </p>
          </div>
          {canEdit ? (
            <div>
              <Button
                size="xs"
                variant="neutral"
                icon={<CopyIcon />}
                onClick={() =>
                  copyPrompt(
                    enableShippingPrompt(projectRef, window.location.origin),
                    'Copied shipping prompt for your AI.',
                  )
                }
              >
                Copy ship prompt for your AI
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="showcase-card divide-y divide-bolt-elements-borderColor overflow-hidden">
          {data.deployments.map((run) => {
            const active = ACTIVE_STATES.has(run.state);
            const isLive = run.id === latestLiveId;
            const canRestore = data.canRetry && run.kind === 'production' && run.state === 'succeeded' && !isLive;
            const when = timeAgo(Date.parse(run.updatedAt));
            return (
              <div key={run.id} className="grid gap-2 px-4 py-3.5 text-sm sm:flex sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 grid gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <DeployStatusBadge state={run.state} step={run.step} isLive={isLive} />
                    {run.kind !== 'production' ? (
                      <span className="rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 text-xs font-medium text-content-primary">
                        Preview
                      </span>
                    ) : null}
                    <code className="font-mono text-xs text-content-primary">{run.branch}</code>
                    <code className="font-mono text-xs text-content-tertiary">{shortCommit(run.commit)}</code>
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
                  {run.state === 'failed' && data.canRetry ? (
                    <>
                      <Button
                        size="xs"
                        variant="neutral"
                        icon={<CopyIcon />}
                        onClick={() =>
                          copyPrompt(
                            fixDeployPrompt({
                              projectRef,
                              branch: run.branch,
                              commit: run.commit,
                              stage: run.failureStage,
                              reason: run.reason,
                              origin: window.location.origin,
                            }),
                          )
                        }
                      >
                        Copy fix prompt
                      </Button>
                      <Button
                        size="xs"
                        variant="neutral"
                        icon={<ReloadIcon />}
                        loading={retryingId === run.id}
                        onClick={() => void retry(run)}
                      >
                        Retry
                      </Button>
                    </>
                  ) : null}
                  {canRestore ? (
                    <Button
                      size="xs"
                      variant="neutral"
                      icon={<CounterClockwiseClockIcon />}
                      onClick={() => setRestoreTarget(run)}
                    >
                      Restore this version
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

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

      {restoreTarget ? (
        <ConfirmationDialog
          onClose={() => {
            if (!restoring) {
              setRestoreTarget(null);
            }
          }}
          onConfirm={() => void confirmRestore()}
          confirmText={restoring ? 'Restoring…' : 'Restore version'}
          dialogTitle={`Restore version ${shortCommit(restoreTarget.commit)}?`}
          dialogBody={<p>Publishes a new live version matching this one.</p>}
        />
      ) : null}
    </div>
  );
}

function HealthSummaryCard({
  health,
  projectRef,
  onCopyPrompt,
}: {
  health: ProjectHealthResponse;
  projectRef: string;
  onCopyPrompt: (prompt: string, label?: string) => void;
}) {
  const [showAllFindings, setShowAllFindings] = useState(false);
  const hasSecretIssue = health.safety.status === 'warning' && health.safety.findings.length > 0;
  const hasIncompleteScan = health.safety.status === 'incomplete';
  const hasRuntimeErrors = health.runtime.status === 'errors' && health.runtime.errorCount24h > 0;
  const visibleFindings = showAllFindings ? health.safety.findings : health.safety.findings.slice(0, 5);

  return (
    <section className="showcase-card grid gap-3 p-4 text-xs" aria-label="App safety and health">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-sm text-content-primary">Safety & health</span>
        <StatusPill
          tone={hasSecretIssue || hasIncompleteScan ? 'warn' : health.safety.status === 'ok' ? 'ok' : 'neutral'}
          label={
            hasSecretIssue
              ? `${health.safety.findings.length} secret ${health.safety.findings.length === 1 ? 'warning' : 'warnings'}`
              : hasIncompleteScan
                ? 'Safety scan incomplete'
                : health.safety.status === 'ok'
                  ? 'No exposed secrets'
                  : 'Safety scan pending'
          }
        />
        {health.secretsCount ? (
          <StatusPill
            tone="neutral"
            label={`${health.secretsCount} ${health.secretsCount === 1 ? 'secret' : 'secrets'}`}
          />
        ) : null}
        {health.runtime.status !== 'unavailable' ? (
          <StatusPill
            tone={hasRuntimeErrors ? 'error' : 'ok'}
            label={
              hasRuntimeErrors
                ? `${health.runtime.errorCount24h} ${health.runtime.errorCount24h === 1 ? 'error' : 'errors'} (24h)`
                : '0 errors (24h)'
            }
          />
        ) : null}
        {health.domains.length > 0 ? <StatusPill tone="ok" label={health.domains.join(', ')} /> : null}
      </div>

      {hasIncompleteScan ? (
        <div
          role="alert"
          className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-content-primary"
        >
          <p className="font-medium">
            {health.safety.skippedFiles
              ? `Safety scan could not finish (${health.safety.skippedFiles === 1 ? '1 file' : `${health.safety.skippedFiles} files`} not scanned).`
              : 'Safety scan could not finish checking every file in this project.'}
          </p>
          <p className="text-content-secondary">
            Public publishing is blocked until every eligible file is scanned cleanly.
          </p>
        </div>
      ) : null}

      {hasSecretIssue ? (
        <div
          role="alert"
          className="grid gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-content-primary"
        >
          <p className="font-medium">
            Possible secrets were found in your code. Keep keys in Settings → Secrets before sharing publicly.
          </p>
          <ul className="list-disc pl-4 text-content-secondary">
            {visibleFindings.map((item) => (
              <li key={`${item.path}:${item.line ?? 'file'}:${item.label}`}>
                <code className="font-mono">{item.line ? `${item.path}:${item.line}` : item.path}</code>: {item.label}
              </li>
            ))}
          </ul>
          {health.safety.findings.length > 5 ? (
            <div>
              <Button size="xs" variant="subtle" onClick={() => setShowAllFindings((current) => !current)}>
                {showAllFindings ? 'Show fewer' : `Show ${health.safety.findings.length - 5} more`}
              </Button>
            </div>
          ) : null}
          <div>
            <Button
              size="xs"
              variant="neutral"
              icon={<CopyIcon />}
              onClick={() =>
                onCopyPrompt(
                  fixSecretLeakPrompt({
                    projectRef,
                    findings: health.safety.findings,
                    origin: window.location.origin,
                  }),
                )
              }
            >
              Copy fix prompt
            </Button>
          </div>
        </div>
      ) : null}

      {hasRuntimeErrors ? (
        <div
          role="alert"
          className="grid gap-2 rounded-md border border-red-500/35 bg-red-500/10 p-3 text-content-primary"
        >
          <p className="font-medium">Recent errors from your live app:</p>
          <ul className="grid gap-1 font-mono text-[11px] text-content-secondary">
            {health.runtime.recentErrors.map((entry, index) => (
              <li key={`${entry.timestamp}-${index}`} className="truncate">
                {entry.statusCode ? `[${entry.statusCode}] ` : ''}
                {entry.message || entry.outcome || 'App error'}
              </li>
            ))}
          </ul>
          <div>
            <Button
              size="xs"
              variant="neutral"
              icon={<CopyIcon />}
              onClick={() => {
                const summary = health.runtime.recentErrors
                  .map(
                    (entry) =>
                      `${entry.statusCode ? `[${entry.statusCode}] ` : ''}${entry.message || entry.outcome || 'error'}`,
                  )
                  .join('; ');
                onCopyPrompt(
                  fixRuntimeErrorPrompt({
                    projectRef,
                    errorSummary: summary,
                    origin: window.location.origin,
                  }),
                );
              }}
            >
              Copy fix prompt
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function StatusPill({ tone, label }: { tone: 'ok' | 'warn' | 'error' | 'neutral'; label: string }) {
  const styles =
    tone === 'ok'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
      : tone === 'warn'
        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
        : tone === 'error'
          ? 'bg-red-500/15 text-red-700 dark:text-red-300'
          : 'bg-bolt-elements-background-depth-2 text-content-secondary';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${styles}`}>
      {tone === 'ok' ? (
        <CheckCircledIcon className="size-3.5" aria-hidden />
      ) : tone === 'warn' || tone === 'error' ? (
        <ExclamationTriangleIcon className="size-3.5" aria-hidden />
      ) : null}
      {label}
    </span>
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
          Published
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
          Replaced
        </span>
      );
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
