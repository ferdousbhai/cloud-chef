import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatDistanceToNowStrict } from '~/lib/dates';
import { lazyToast } from '~/lib/lazy-toast';
import { Button } from '@ui/Button';
import { Modal } from '@ui/Modal';
import {
  carriedVersions,
  commitTitle,
  downloadProjectArchive,
  HISTORY_PAGE_SIZE,
  loadMainPublishes,
  loadProjectHistory,
  shortCommit,
  type MainPublishes,
  type ProjectCommit,
  type PublishState,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';

/**
 * A project's commits, newest first, with who published each and which is live where CloudChef knows, and a
 * download button for any version.
 */
export function ProjectHistoryDialog({
  projectId,
  name,
  onClose,
}: {
  projectId: string;
  /** The project's name, for the dialog and the ZIP's file name. */
  name: string;
  onClose: () => void;
}) {
  const [commits, setCommits] = useState<ProjectCommit[] | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyHash, setBusyHash] = useState<string | null>(null);
  const [publishes, setPublishes] = useState<MainPublishes | null>(null);
  const [shownId, setShownId] = useState(projectId);
  if (shownId !== projectId) {
    setShownId(projectId);
    setCommits(null);
    setLoadError(null);
    setPublishes(null);
  }
  const retry = () => {
    setCommits(null);
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    loadProjectHistory(projectId, 0, controller.signal)
      .then((page) => {
        setCommits(page);
        setHasOlder(page.length === HISTORY_PAGE_SIZE);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setLoadError(messageOf(error, 'History could not be loaded.'));
        }
      });
    return () => controller.abort();
  }, [projectId, attempt]);

  const historyLoaded = commits !== null;
  const carriedBy = useMemo(
    () =>
      commits && publishes
        ? carriedVersions(
            commits.map((commit) => commit.hash),
            publishes,
          )
        : null,
    [commits, publishes],
  );

  useEffect(() => {
    if (!historyLoaded) {
      return undefined;
    }
    const controller = new AbortController();
    loadMainPublishes(projectId, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setPublishes(loaded);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [projectId, historyLoaded]);

  const loadOlder = useCallback(async () => {
    if (!commits) {
      return;
    }
    setLoadingOlder(true);
    try {
      const page = await loadProjectHistory(projectId, commits.length);
      setCommits([...commits, ...page]);
      setHasOlder(page.length === HISTORY_PAGE_SIZE);
    } catch (error) {
      lazyToast.error(messageOf(error, 'Older versions could not be loaded.'));
    } finally {
      setLoadingOlder(false);
    }
  }, [commits, projectId]);

  const download = async (commit: ProjectCommit) => {
    setBusyHash(commit.hash);
    try {
      await downloadProjectArchive(projectId, archiveName(name), commit.hash);
    } catch (error) {
      lazyToast.error(messageOf(error, 'That did not work. Try again.'));
    } finally {
      setBusyHash(null);
    }
  };

  return (
    <Modal onClose={onClose} title="History" description={name}>
      {loadError !== null ? (
        <div role="alert" className="grid gap-2 text-sm text-content-secondary">
          <p>{loadError}</p>
          <Button className="justify-self-start" size="xs" variant="neutral" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : commits === null ? (
        <p className="text-sm text-content-tertiary" role="status">
          Loading history…
        </p>
      ) : commits.length === 0 ? (
        <p className="text-sm text-content-secondary">
          No saved versions yet. Push commits to <code className="font-mono">main</code> to publish.
        </p>
      ) : (
        <>
          <ol className="grid gap-2" aria-label="Versions">
            {commits.map((commit) => {
              const title = commitTitle(commit.message);
              const publisher = publishes?.by.get(commit.hash) ?? null;
              const state = publishes?.states.get(commit.hash) ?? null;
              const carried = publisher ? null : (carriedBy?.get(commit.hash) ?? null);
              return (
                <li
                  key={commit.hash}
                  className="grid min-w-0 gap-2 rounded-lg border border-bolt-elements-borderColor p-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <p className="min-w-0 font-medium text-content-primary wrap-anywhere">{title}</p>
                      {state ? <PublishBadge state={state} /> : null}
                    </div>
                    <p className="text-xs text-content-tertiary wrap-anywhere">
                      {commit.author.name || commit.author.email} ·{' '}
                      <time dateTime={new Date(commit.committedAt * 1_000).toISOString()}>
                        {formatDistanceToNowStrict(commit.committedAt * 1_000, { addSuffix: true })}
                      </time>{' '}
                      · <code className="font-mono">{shortCommit(commit.hash)}</code>
                    </p>
                    {publisher ? (
                      <p className="text-xs text-content-secondary wrap-anywhere">
                        Published by {publisher.name ?? 'someone no longer on GhostBuild'}{' '}
                        <time dateTime={new Date(publisher.at).toISOString()}>
                          {formatDistanceToNowStrict(publisher.at, { addSuffix: true })}
                        </time>
                      </p>
                    ) : carried ? (
                      <p className="text-xs text-content-tertiary">
                        {carried === 'live' ? 'Went live with a later version' : 'Published with a later version'}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="xs"
                      variant="subtle"
                      aria-label={`Download ZIP of ${shortCommit(commit.hash)}`}
                      disabled={busyHash !== null}
                      loading={busyHash === commit.hash}
                      onClick={() => void download(commit)}
                    >
                      Download ZIP
                    </Button>
                  </div>
                </li>
              );
            })}
          </ol>
          {hasOlder ? (
            <Button className="mt-3" size="xs" variant="subtle" loading={loadingOlder} onClick={() => void loadOlder()}>
              Show older versions
            </Button>
          ) : null}
        </>
      )}
    </Modal>
  );
}

const PUBLISH_BADGES = {
  live: { label: 'Live', className: 'border-accent-500 text-content-primary' },
  publishing: { label: 'Publishing…', className: 'border-bolt-elements-borderColor text-content-secondary' },
  failed: { label: "Didn't publish", className: 'border-bolt-elements-borderColor text-bolt-elements-icon-error' },
  published: null,
} satisfies Record<PublishState, { label: string; className: string } | null>;

function PublishBadge({ state }: { state: PublishState }) {
  const badge = PUBLISH_BADGES[state];
  return badge ? (
    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${badge.className}`}>
      {badge.label}
    </span>
  ) : null;
}

/** A file name from a project's name: lower case, with dashes for anything else. */
export function archiveName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'project'
  );
}
