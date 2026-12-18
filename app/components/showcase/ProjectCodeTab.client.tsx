import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useState } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CodeIcon,
  CopyIcon,
  CounterClockwiseClockIcon,
  DownloadIcon,
  FileTextIcon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import { AntigravityWalkthrough } from '~/components/projects/AntigravityWalkthrough';
import { populateNewProjectPrompt } from '~/lib/ai-prompts';
import {
  carriedVersions,
  commitTitle,
  downloadProjectArchive,
  HISTORY_PAGE_SIZE,
  loadMainPublishes,
  loadProjectBlob,
  loadProjectBranches,
  loadProjectCommitDiff,
  loadProjectHistory,
  loadProjectTree,
  shortCommit,
  type MainPublishes,
  type ProjectBlob,
  type ProjectBranch,
  type ProjectCommit,
  type ProjectCommitDiff,
  type ProjectCommitDiffFile,
  type ProjectTree,
  type ProjectTreeEntry,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { timeAgo } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';

const ReadmeMarkdown = lazy(() =>
  import('./ReadmeMarkdown.client').then((module) => ({ default: module.ReadmeMarkdown })),
);

type TreeNode = {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  children: TreeNode[];
};

/**
 * Code tab for a project page: browse files and rendered Markdown docs across branches, view save history with
 * per-save diffs, download a ZIP, or open the project with Antigravity / another coding agent.
 */
export function ProjectCodeTab({
  projectId,
  projectName,
  fullName,
  publishes,
}: {
  projectId: string;
  projectName: string;
  fullName: string | null;
  /** Counts the publishes the page saw: each brings new files and a new save. */
  publishes: number;
}) {
  const [view, setView] = useState<'files' | 'commits'>('files');
  const [branches, setBranches] = useState<ProjectBranch[]>([]);
  const [selectedRef, setSelectedRef] = useState('main');
  const [treeState, setTreeState] = useState<{ key: string; tree: ProjectTree | null; error: string | null } | null>(
    null,
  );
  const [selected, setSelected] = useState<{ key: string; path: string } | null>(null);
  const [blobState, setBlobState] = useState<{ key: string; blob: ProjectBlob | null; error: string | null } | null>(
    null,
  );
  const [markdownMode, setMarkdownMode] = useState<'rendered' | 'raw'>('rendered');
  const [downloading, setDownloading] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const treeKey = `${projectId}:${selectedRef}`;
  const tree = treeState?.key === treeKey ? treeState.tree : null;
  const treeError = treeState?.key === treeKey ? treeState.error : null;
  const selectedPath = selected?.key === treeKey ? selected.path : null;
  const selectedOid = tree?.files.find((file) => file.path === selectedPath)?.oid;
  const blobKey = selectedPath ? `${treeKey}:${selectedPath}:${selectedOid}` : null;
  const blob = blobKey && blobState?.key === blobKey ? blobState.blob : null;
  const blobError = blobKey && blobState?.key === blobKey ? blobState.error : null;
  const blobLoading = blobKey !== null && blobState?.key !== blobKey;
  const isMarkdownFile = Boolean(selectedPath && /\.mdx?$/i.test(selectedPath));

  useEffect(() => {
    const controller = new AbortController();
    loadProjectBranches(projectId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) {
          return;
        }
        setBranches(loaded.branches);
        if (loaded.branches.length > 0 && !loaded.branches.some((branch) => branch.name === 'main')) {
          setSelectedRef(loaded.branches[0]!.name);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [projectId, publishes]);

  const showTree = useEffectEvent((loaded: ProjectTree) => {
    setTreeState({ key: treeKey, tree: loaded, error: null });
    if (loaded.files.some((file) => file.path === selectedPath)) {
      return;
    }
    const initial = pickInitialFile(loaded.files);
    setSelected(initial ? { key: treeKey, path: initial } : null);
    if (initial) {
      setExpanded(ancestorDirs(initial));
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    loadProjectTree(projectId, selectedRef, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          showTree(loaded);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setTreeState({ key: treeKey, tree: null, error: messageOf(error, 'Files could not be loaded.') });
        }
      });
    return () => controller.abort();
  }, [projectId, publishes, selectedRef, treeKey]);

  useEffect(() => {
    if (!selectedPath || !blobKey) {
      return undefined;
    }
    const controller = new AbortController();
    loadProjectBlob(projectId, selectedPath, selectedRef, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setBlobState({ key: blobKey, blob: loaded, error: null });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setBlobState({ key: blobKey, blob: null, error: messageOf(error, 'That file could not be loaded.') });
        }
      });
    return () => controller.abort();
  }, [projectId, selectedPath, selectedRef, blobKey]);

  const nodes = useMemo(() => buildTree(tree?.files ?? []), [tree?.files]);

  const toggleDir = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const downloadZip = async (commit?: string) => {
    setDownloading(true);
    try {
      await downloadProjectArchive(projectId, projectName, commit ?? selectedRef);
    } catch (error) {
      lazyToast.error(messageOf(error, 'The ZIP could not be downloaded. Try again.'));
    } finally {
      setDownloading(false);
    }
  };

  const copyBlob = async () => {
    if (!blob?.content) {
      return;
    }
    try {
      await navigator.clipboard.writeText(blob.content);
      setCopiedFile(true);
      window.setTimeout(() => setCopiedFile(false), 2_000);
    } catch {
      lazyToast.error('Could not copy file contents.');
    }
  };

  const projectRef = fullName ?? projectId;
  const quickstartPrompt = populateNewProjectPrompt(projectRef, window.location.origin);
  const gitUrl = fullName
    ? `${window.location.origin}/${fullName}.git`
    : `${window.location.origin}/git/${projectId}.git`;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setView('files')}
              className={classNames(
                'inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition-colors',
                view === 'files'
                  ? 'bg-bolt-elements-background-depth-2 text-content-primary'
                  : 'text-content-secondary hover:text-content-primary',
              )}
            >
              <CodeIcon className="size-3.5" aria-hidden />
              Files
              {tree ? <span className="text-content-tertiary">({tree.files.length})</span> : null}
            </button>
            <button
              type="button"
              onClick={() => setView('commits')}
              className={classNames(
                'inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition-colors',
                view === 'commits'
                  ? 'bg-bolt-elements-background-depth-2 text-content-primary'
                  : 'text-content-secondary hover:text-content-primary',
              )}
            >
              <CounterClockwiseClockIcon className="size-3.5" aria-hidden />
              History
            </button>
          </div>
          {branches.length > 1 ? (
            <label className="inline-flex items-center gap-1.5 text-xs text-content-secondary">
              <span className="sr-only">Version line</span>
              <select
                aria-label="Version line"
                value={selectedRef}
                onChange={(event) => setSelectedRef(event.target.value)}
                className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 py-1 font-mono text-xs text-content-primary"
              >
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          ) : tree?.commit ? (
            <code className="rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 font-mono text-xs text-content-primary">
              {selectedRef}
            </code>
          ) : null}
          {tree?.commit ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-content-secondary">
              <span className="font-mono">{shortCommit(tree.commit.hash)}</span>
              <span className="hidden max-w-xs truncate sm:inline">{commitTitle(tree.commit.message)}</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {tree?.commit ? (
            <Button
              size="xs"
              variant="neutral"
              icon={<DownloadIcon />}
              loading={downloading}
              onClick={() => void downloadZip()}
            >
              Download ZIP
            </Button>
          ) : null}
        </div>
      </div>

      {view === 'commits' ? (
        <ProjectCommitsList key={publishes} projectId={projectId} projectName={projectName} refName={selectedRef} />
      ) : treeError ? (
        <div role="alert" className="showcase-card p-6 text-sm text-content-secondary">
          {treeError}
        </div>
      ) : tree === null ? (
        <div
          className="showcase-card grid overflow-hidden md:grid-cols-[260px_minmax(0,1fr)]"
          role="status"
          aria-label="Loading files"
        >
          <div className="grid gap-2.5 border-b border-bolt-elements-borderColor p-4 md:border-r md:border-b-0">
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-bolt-elements-background-depth-3" />
            <div className="h-3.5 w-4/5 animate-pulse rounded bg-bolt-elements-background-depth-3" />
            <div className="h-3.5 w-1/2 animate-pulse rounded bg-bolt-elements-background-depth-3" />
            <div className="h-3.5 w-3/4 animate-pulse rounded bg-bolt-elements-background-depth-3" />
          </div>
          <div className="grid gap-3 p-5">
            <div className="flex items-center gap-2 text-xs text-content-tertiary">
              <Spinner className="size-3.5" /> Loading files…
            </div>
            <div className="h-4 w-1/3 animate-pulse rounded bg-bolt-elements-background-depth-3" />
            <div className="h-3 w-5/6 animate-pulse rounded bg-bolt-elements-background-depth-3" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-bolt-elements-background-depth-3" />
          </div>
        </div>
      ) : tree.files.length === 0 ? (
        <div className="showcase-card grid max-w-2xl gap-4 p-6 text-sm text-content-secondary">
          <h2 className="text-base font-semibold text-content-primary">Ready for code</h2>
          <AntigravityWalkthrough
            prompt={quickstartPrompt}
            promptStepTitle="Open your folder in Antigravity, Claude Code, Codex, or Gemini and paste"
          />
          <details className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 py-2 text-xs">
            <summary className="cursor-pointer font-medium text-content-secondary">Push directly with git</summary>
            <pre className="mt-2 overflow-x-auto rounded bg-bolt-elements-background-depth-2 p-2 font-mono text-[11px] leading-relaxed text-content-primary select-all">
              <code>{`git remote add origin ${gitUrl}\ngit push -u origin main`}</code>
            </pre>
          </details>
        </div>
      ) : (
        <div className="showcase-card grid overflow-hidden md:grid-cols-[260px_minmax(0,1fr)]">
          <nav
            aria-label="Files"
            className="max-h-[68dvh] overflow-y-auto border-b border-bolt-elements-borderColor p-2 md:border-r md:border-b-0"
          >
            <TreeBranch
              nodes={nodes}
              depth={0}
              expanded={expanded}
              selectedPath={selectedPath}
              onToggleDir={toggleDir}
              onSelectFile={(path) => {
                setCopiedFile(false);
                setSelected({ key: treeKey, path });
              }}
            />
          </nav>
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-4 py-2 text-xs">
              <span className="truncate font-mono text-content-primary">{selectedPath ?? ''}</span>
              <div className="flex shrink-0 items-center gap-2 text-content-tertiary">
                {blob ? <span>{formatBytes(blob.size)}</span> : null}
                {isMarkdownFile && blob && !blob.binary ? (
                  <div className="inline-flex rounded border border-bolt-elements-borderColor p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setMarkdownMode('rendered')}
                      className={classNames(
                        'rounded px-1.5 py-0.5 font-medium',
                        markdownMode === 'rendered'
                          ? 'bg-bolt-elements-background-depth-2 text-content-primary'
                          : 'text-content-secondary hover:text-content-primary',
                      )}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => setMarkdownMode('raw')}
                      className={classNames(
                        'rounded px-1.5 py-0.5 font-medium',
                        markdownMode === 'raw'
                          ? 'bg-bolt-elements-background-depth-2 text-content-primary'
                          : 'text-content-secondary hover:text-content-primary',
                      )}
                    >
                      Source
                    </button>
                  </div>
                ) : null}
                {blob && !blob.binary && blob.content !== null ? (
                  <Button
                    size="xs"
                    variant="subtle"
                    icon={copiedFile ? <CheckIcon /> : <CopyIcon />}
                    onClick={() => void copyBlob()}
                  >
                    {copiedFile ? 'Copied' : 'Copy'}
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="max-h-[68dvh] flex-1 overflow-auto">
              {blobLoading ? (
                <div className="flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
                  <Spinner /> Loading file…
                </div>
              ) : blobError ? (
                <p role="alert" className="p-6 text-sm text-content-secondary">
                  {blobError}
                </p>
              ) : blob?.binary ? (
                <p className="p-6 text-sm text-content-secondary">Binary file ({formatBytes(blob.size)}).</p>
              ) : blob ? (
                <div className="grid">
                  {blob.truncated ? (
                    <p className="border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-2 text-xs text-content-secondary">
                      Showing the first {formatBytes(blob.content?.length ?? 0)} of {formatBytes(blob.size)}. Open with
                      your AI agent or download the ZIP for the full file.
                    </p>
                  ) : null}
                  {isMarkdownFile && markdownMode === 'rendered' ? (
                    <Suspense
                      fallback={
                        <div className="flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
                          <Spinner /> Rendering document…
                        </div>
                      }
                    >
                      <ReadmeMarkdown content={blob.content ?? ''} />
                    </Suspense>
                  ) : (
                    <CodeLines content={blob.content ?? ''} />
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CodeLines({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <pre className="m-0 p-3 font-mono text-xs leading-5 text-content-primary">
      <code>
        {lines.map((line, index) => (
          <div key={index} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-3">
            <span className="select-none text-right text-content-tertiary">{index + 1}</span>
            <span className="whitespace-pre">{line}</span>
          </div>
        ))}
      </code>
    </pre>
  );
}

function TreeBranch({
  nodes,
  depth,
  expanded,
  selectedPath,
  onToggleDir,
  onSelectFile,
}: {
  nodes: readonly TreeNode[];
  depth: number;
  expanded: ReadonlySet<string>;
  selectedPath: string | null;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}) {
  return (
    <ul className="grid gap-0.5 text-xs">
      {nodes.map((node) => {
        const isDir = node.kind === 'dir';
        const isOpen = isDir && expanded.has(node.path);
        const isSelected = !isDir && selectedPath === node.path;
        return (
          <li key={node.path}>
            <button
              type="button"
              onClick={() => (isDir ? onToggleDir(node.path) : onSelectFile(node.path))}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className={classNames(
                'flex w-full items-center gap-1.5 rounded px-2 py-1 text-left transition-colors',
                isSelected
                  ? 'bg-bolt-elements-background-depth-2 font-medium text-content-primary'
                  : 'text-content-secondary hover:bg-bolt-elements-background-depth-2/60 hover:text-content-primary',
              )}
            >
              {isDir ? (
                isOpen ? (
                  <ChevronDownIcon className="size-3.5 shrink-0 text-content-tertiary" aria-hidden />
                ) : (
                  <ChevronRightIcon className="size-3.5 shrink-0 text-content-tertiary" aria-hidden />
                )
              ) : (
                <FileTextIcon className="size-3.5 shrink-0 text-content-tertiary" aria-hidden />
              )}
              <span className="truncate font-mono">{node.name}</span>
            </button>
            {isOpen ? (
              <TreeBranch
                nodes={node.children}
                depth={depth + 1}
                expanded={expanded}
                selectedPath={selectedPath}
                onToggleDir={onToggleDir}
                onSelectFile={onSelectFile}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function ProjectCommitsList({
  projectId,
  projectName,
  refName,
}: {
  projectId: string;
  projectName: string;
  refName: string;
}) {
  const key = `${projectId}:${refName}`;
  const [state, setState] = useState<{
    key: string;
    commits: ProjectCommit[] | null;
    publishes: MainPublishes;
    error: string | null;
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [downloadingCommit, setDownloadingCommit] = useState<string | null>(null);
  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);
  const [diffState, setDiffState] = useState<{
    commit: string;
    diff: ProjectCommitDiff | null;
    error: string | null;
  } | null>(null);

  const commits = state?.key === key ? state.commits : null;
  const publishes = state?.key === key ? state.publishes : { by: new Map(), states: new Map() };
  const error = state?.key === key ? state.error : null;
  const hasMore = state?.key === key ? state.hasMore : false;

  useEffect(() => {
    const controller = new AbortController();
    const emptyPublishes: MainPublishes = { by: new Map(), states: new Map() };
    Promise.all([
      loadProjectHistory(projectId, 0, controller.signal, refName),
      refName === 'main' ? loadMainPublishes(projectId, controller.signal) : Promise.resolve(emptyPublishes),
    ])
      .then(([loaded, main]) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          key,
          commits: loaded,
          publishes: main,
          error: null,
          hasMore: loaded.length >= HISTORY_PAGE_SIZE,
        });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setState({
            key,
            commits: null,
            publishes: { by: new Map(), states: new Map() },
            error: messageOf(cause, 'History could not be loaded.'),
            hasMore: false,
          });
        }
      });
    return () => controller.abort();
  }, [key, projectId, refName]);

  useEffect(() => {
    if (!expandedCommit) {
      return undefined;
    }
    const controller = new AbortController();
    loadProjectCommitDiff(projectId, expandedCommit, controller.signal)
      .then((diff) => {
        if (!controller.signal.aborted) {
          setDiffState({ commit: expandedCommit, diff, error: null });
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setDiffState({
            commit: expandedCommit,
            diff: null,
            error: messageOf(cause, 'Changes for that version could not be loaded.'),
          });
        }
      });
    return () => controller.abort();
  }, [projectId, expandedCommit]);

  const loadMore = async () => {
    if (!commits || loadingMore) {
      return;
    }
    setLoadingMore(true);
    try {
      const next = await loadProjectHistory(projectId, commits.length, undefined, refName);
      setState((current) =>
        current && current.key === key && current.commits
          ? {
              ...current,
              commits: [...current.commits, ...next],
              hasMore: next.length >= HISTORY_PAGE_SIZE,
            }
          : current,
      );
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'Could not load older history.'));
    } finally {
      setLoadingMore(false);
    }
  };

  const downloadCommit = async (hash: string) => {
    setDownloadingCommit(hash);
    try {
      await downloadProjectArchive(projectId, projectName, hash);
    } catch (cause) {
      lazyToast.error(messageOf(cause, 'The ZIP could not be downloaded.'));
    } finally {
      setDownloadingCommit(null);
    }
  };

  if (error) {
    return (
      <div role="alert" className="showcase-card p-6 text-sm text-content-secondary">
        {error}
      </div>
    );
  }
  if (commits === null) {
    return (
      <div className="showcase-card flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
        <Spinner /> Loading history…
      </div>
    );
  }
  if (commits.length === 0) {
    return <div className="showcase-card p-6 text-sm text-content-secondary">No saved versions yet.</div>;
  }

  const carried = carriedVersions(
    commits.map((commit) => commit.hash),
    publishes,
  );

  return (
    <div className="showcase-card divide-y divide-bolt-elements-borderColor overflow-hidden">
      {commits.map((commit) => {
        const directState = publishes.states.get(commit.hash);
        const stateBadge = directState ?? carried.get(commit.hash);
        const pushedBy = publishes.by.get(commit.hash);
        const when = timeAgo(commit.committedAt);
        const isOpen = expandedCommit === commit.hash;
        const activeDiff = diffState?.commit === commit.hash ? diffState : null;
        return (
          <div key={commit.hash} className="grid">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium text-content-primary">{commitTitle(commit.message)}</span>
                  {stateBadge === 'live' ? (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      Live
                    </span>
                  ) : stateBadge === 'publishing' ? (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      Shipping
                    </span>
                  ) : stateBadge === 'failed' ? (
                    <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300">
                      Failed
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-content-secondary">
                  {commit.author.name}
                  {pushedBy?.name && pushedBy.name !== commit.author.name ? ` · saved by ${pushedBy.name}` : ''} ·{' '}
                  {/^\d/.test(when) ? `${when} ago` : when}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="xs" variant="subtle" onClick={() => setExpandedCommit(isOpen ? null : commit.hash)}>
                  {isOpen ? 'Hide changes' : 'Changes'}
                </Button>
                <code className="rounded bg-bolt-elements-background-depth-2 px-2 py-0.5 font-mono text-xs text-content-secondary">
                  {shortCommit(commit.hash)}
                </code>
                <Button
                  size="xs"
                  variant="subtle"
                  icon={<DownloadIcon />}
                  loading={downloadingCommit === commit.hash}
                  aria-label={`Download ZIP at ${shortCommit(commit.hash)}`}
                  onClick={() => void downloadCommit(commit.hash)}
                />
              </div>
            </div>
            {isOpen ? (
              <div className="border-t border-bolt-elements-borderColor bg-bolt-elements-background-depth-2/40 px-4 py-3">
                {activeDiff === null ? (
                  <div className="flex items-center gap-2 text-xs text-content-secondary" role="status">
                    <Spinner className="size-3.5" /> Loading changes…
                  </div>
                ) : activeDiff.error ? (
                  <p role="alert" className="text-xs text-content-error">
                    {activeDiff.error}
                  </p>
                ) : activeDiff.diff ? (
                  <CommitDiffView diff={activeDiff.diff} />
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {hasMore ? (
        <div className="p-3 text-center">
          <Button size="xs" variant="neutral" loading={loadingMore} onClick={() => void loadMore()}>
            Load older history
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CommitDiffView({ diff }: { diff: ProjectCommitDiff }) {
  if (diff.files.length === 0) {
    return <p className="text-xs text-content-secondary">No file changes in this save.</p>;
  }
  return (
    <div className="grid gap-3">
      <p className="text-xs text-content-secondary">
        {diff.totalChanged} {diff.totalChanged === 1 ? 'file' : 'files'} changed
        {diff.totalChanged > diff.files.length ? ` (showing first ${diff.files.length})` : ''}
      </p>
      {diff.files.map((file) => (
        <DiffFileCard key={file.path} file={file} />
      ))}
    </div>
  );
}

/** Number of diff lines shown before the user expands the rest of the file diff. */
const INITIAL_DIFF_LINES = 200;

function DiffFileCard({ file }: { file: ProjectCommitDiffFile }) {
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(() => computeSimpleLineDiff(file.before, file.after), [file.before, file.after]);
  const hiddenLineCount = expanded ? 0 : Math.max(0, rows.length - INITIAL_DIFF_LINES);
  const visibleRows = hiddenLineCount > 0 ? rows.slice(0, INITIAL_DIFF_LINES) : rows;
  const badge =
    file.status === 'added'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
      : file.status === 'removed'
        ? 'bg-red-500/15 text-red-700 dark:text-red-300'
        : 'bg-bolt-elements-background-depth-2 text-content-secondary';
  return (
    <div className="overflow-hidden rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1">
      <div className="flex items-center justify-between gap-2 border-b border-bolt-elements-borderColor px-3 py-1.5 text-xs">
        <span className="truncate font-mono text-content-primary">{file.path}</span>
        <span className={classNames('rounded-full px-2 py-0.5 text-[11px] font-medium capitalize', badge)}>
          {file.status}
        </span>
      </div>
      {file.binary ? (
        <p className="px-3 py-2 text-xs text-content-secondary">Binary file changed.</p>
      ) : file.truncated && file.before === null && file.after === null ? (
        <p className="px-3 py-2 text-xs text-content-secondary">Diff omitted because this save is very large.</p>
      ) : (
        <>
          {file.truncated ? (
            <p className="border-b border-bolt-elements-borderColor bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200">
              Preview truncated because this file exceeds the inline diff size budget. Download or clone the project to
              view the full file.
            </p>
          ) : null}
          <pre
            className={classNames('m-0 overflow-auto p-2 font-mono text-[11px] leading-5', expanded ? '' : 'max-h-72')}
          >
            {visibleRows.map((row, index) => (
              <div
                key={index}
                className={classNames(
                  'whitespace-pre px-2',
                  row.kind === 'add'
                    ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                    : row.kind === 'del'
                      ? 'bg-red-500/10 text-red-800 dark:text-red-300'
                      : 'text-content-secondary',
                )}
              >
                {row.kind === 'add' ? '+ ' : row.kind === 'del' ? '- ' : '  '}
                {row.text}
              </div>
            ))}
          </pre>
          {rows.length > INITIAL_DIFF_LINES ? (
            <div className="flex items-center justify-between gap-2 border-t border-bolt-elements-borderColor px-3 py-1.5 text-xs text-content-secondary">
              <span>
                {hiddenLineCount > 0
                  ? `Showing ${visibleRows.length} of ${rows.length} lines (+${hiddenLineCount} hidden)`
                  : `Showing all ${rows.length} lines`}
              </span>
              <button
                type="button"
                className="font-medium text-content-primary underline-offset-2 hover:underline"
                onClick={() => setExpanded((current) => !current)}
              >
                {hiddenLineCount > 0 ? `Show all ${rows.length} lines` : 'Show fewer lines'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Line diff showing all added/removed lines plus 2 lines of surrounding context. */
function computeSimpleLineDiff(
  before: string | null,
  after: string | null,
): { kind: 'ctx' | 'add' | 'del'; text: string }[] {
  const a = before === null ? [] : before.split('\n');
  const b = after === null ? [] : after.split('\n');
  if (a.length === 0) {
    return b.map((text) => ({ kind: 'add', text }));
  }
  if (b.length === 0) {
    return a.map((text) => ({ kind: 'del', text }));
  }
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const out: { kind: 'ctx' | 'add' | 'del'; text: string }[] = [];
  for (let i = Math.max(0, prefix - 2); i < prefix; i += 1) {
    out.push({ kind: 'ctx', text: a[i]! });
  }
  for (let i = prefix; i < a.length - suffix; i += 1) {
    out.push({ kind: 'del', text: a[i]! });
  }
  for (let i = prefix; i < b.length - suffix; i += 1) {
    out.push({ kind: 'add', text: b[i]! });
  }
  for (let i = a.length - suffix; i < Math.min(a.length, a.length - suffix + 2); i += 1) {
    out.push({ kind: 'ctx', text: a[i]! });
  }
  return out;
}

function buildTree(files: readonly ProjectTreeEntry[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', kind: 'dir', children: [] };
  const dirs = new Map<string, TreeNode>([['', root]]);
  for (const file of files) {
    const parts = file.path.split('/');
    let parent = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const dirPath = parts.slice(0, index + 1).join('/');
      let existing = dirs.get(dirPath);
      if (!existing) {
        existing = { name: parts[index]!, path: dirPath, kind: 'dir', children: [] };
        dirs.set(dirPath, existing);
        parent.children.push(existing);
      }
      parent = existing;
    }
    parent.children.push({ name: parts.at(-1) ?? file.path, path: file.path, kind: 'file', children: [] });
  }
  const sortNodes = (list: TreeNode[]) => {
    list.sort((left, right) => {
      if (left.kind !== right.kind) {
        return left.kind === 'dir' ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });
    for (const node of list) {
      if (node.kind === 'dir') {
        sortNodes(node.children);
      }
    }
  };
  sortNodes(root.children);
  return root.children;
}

function pickInitialFile(files: readonly ProjectTreeEntry[]): string | null {
  const preferred = ['README.md', 'readme.md', 'ghostbuild.json', 'package.json', 'index.html'];
  for (const candidate of preferred) {
    const found = files.find((file) => file.path === candidate);
    if (found) {
      return found.path;
    }
  }
  return files[0]?.path ?? null;
}

function ancestorDirs(path: string): Set<string> {
  const dirs = new Set<string>();
  const parts = path.split('/');
  for (let index = 1; index < parts.length; index += 1) {
    dirs.add(parts.slice(0, index).join('/'));
  }
  return dirs;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
