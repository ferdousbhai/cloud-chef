import { useEffect, useMemo, useState } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CodeIcon,
  CopyIcon,
  CounterClockwiseClockIcon,
  DesktopIcon,
  DownloadIcon,
  FileTextIcon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import {
  carriedVersions,
  commitTitle,
  downloadProjectArchive,
  HISTORY_PAGE_SIZE,
  loadMainPublishes,
  loadProjectBlob,
  loadProjectHistory,
  loadProjectTree,
  shortCommit,
  type MainPublishes,
  type ProjectBlob,
  type ProjectCommit,
  type ProjectTree,
  type ProjectTreeEntry,
} from '~/lib/cloudflare/projects.client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { timeAgo } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';

type TreeNode = {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  children: TreeNode[];
};

/**
 * Code tab for a project page: browse the file tree and read files at `main`, switch to commit history,
 * download a ZIP archive, or open Clone instructions.
 */
export function ProjectCodeTab({
  projectId,
  projectName,
  fullName,
  onClone,
}: {
  projectId: string;
  projectName: string;
  fullName: string | null;
  onClone: () => void;
}) {
  const [view, setView] = useState<'files' | 'commits'>('files');
  const [treeState, setTreeState] = useState<{ key: string; tree: ProjectTree | null; error: string | null } | null>(
    null,
  );
  const [selected, setSelected] = useState<{ key: string; path: string } | null>(null);
  const [blobState, setBlobState] = useState<{ key: string; blob: ProjectBlob | null; error: string | null } | null>(
    null,
  );
  const [downloading, setDownloading] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const tree = treeState?.key === projectId ? treeState.tree : null;
  const treeError = treeState?.key === projectId ? treeState.error : null;
  const selectedPath = selected?.key === projectId ? selected.path : null;
  const blobKey = selectedPath ? `${projectId}:${selectedPath}` : null;
  const blob = blobKey && blobState?.key === blobKey ? blobState.blob : null;
  const blobError = blobKey && blobState?.key === blobKey ? blobState.error : null;
  const blobLoading = blobKey !== null && blobState?.key !== blobKey;

  useEffect(() => {
    const controller = new AbortController();
    loadProjectTree(projectId, 'main', controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) {
          return;
        }
        setTreeState({ key: projectId, tree: loaded, error: null });
        const initial = pickInitialFile(loaded.files);
        if (initial) {
          setSelected({ key: projectId, path: initial });
          setExpanded(ancestorDirs(initial));
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setTreeState({ key: projectId, tree: null, error: messageOf(error, 'Files could not be loaded.') });
        }
      });
    return () => controller.abort();
  }, [projectId]);

  useEffect(() => {
    if (!selectedPath || !blobKey) {
      return undefined;
    }
    const controller = new AbortController();
    loadProjectBlob(projectId, selectedPath, 'main', controller.signal)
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
  }, [projectId, selectedPath, blobKey]);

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
      await downloadProjectArchive(projectId, projectName, commit);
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
          {tree?.commit ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-content-secondary">
              <code className="rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 font-mono text-content-primary">
                main
              </code>
              <span className="font-mono">{shortCommit(tree.commit.hash)}</span>
              <span className="hidden truncate max-w-xs sm:inline">{commitTitle(tree.commit.message)}</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button size="xs" variant="neutral" icon={<DesktopIcon />} onClick={onClone}>
            Open in Antigravity
          </Button>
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
        <ProjectCommitsList projectId={projectId} projectName={projectName} />
      ) : treeError ? (
        <div role="alert" className="showcase-card p-6 text-sm text-content-secondary">
          {treeError}
        </div>
      ) : tree === null ? (
        <div className="showcase-card flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
          <Spinner /> Loading files…
        </div>
      ) : tree.files.length === 0 ? (
        <div className="showcase-card grid gap-3 p-6 text-sm text-content-secondary">
          <p className="font-medium text-content-primary">No files yet.</p>
          <p>
            Open this project in Antigravity or clone with{' '}
            <code className="font-mono text-xs">cloudchef repo clone {fullName ?? projectId}</code>, add your code, and
            push to <code className="font-mono text-xs">main</code>.
          </p>
          <div>
            <Button size="xs" variant="primary" icon={<DesktopIcon />} onClick={onClone}>
              Open in Antigravity
            </Button>
          </div>
        </div>
      ) : (
        <div className="showcase-card grid overflow-hidden md:grid-cols-[260px_minmax(0,1fr)]">
          <nav
            aria-label="Files"
            className="max-h-[65dvh] overflow-y-auto border-b border-bolt-elements-borderColor p-2 md:border-r md:border-b-0"
          >
            <TreeBranch
              nodes={nodes}
              depth={0}
              expanded={expanded}
              selectedPath={selectedPath}
              onToggleDir={toggleDir}
              onSelectFile={(path) => {
                setCopiedFile(false);
                setSelected({ key: projectId, path });
              }}
            />
          </nav>
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-4 py-2 text-xs">
              <span className="truncate font-mono text-content-primary">{selectedPath ?? ''}</span>
              <div className="flex shrink-0 items-center gap-2 text-content-tertiary">
                {blob ? <span>{formatBytes(blob.size)}</span> : null}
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
            <div className="max-h-[65dvh] flex-1 overflow-auto">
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
                      Showing the first {formatBytes(blob.content?.length ?? 0)} of {formatBytes(blob.size)}. Clone or
                      download the ZIP for the full file.
                    </p>
                  ) : null}
                  <CodeLines content={blob.content ?? ''} />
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

function ProjectCommitsList({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [state, setState] = useState<{
    key: string;
    commits: ProjectCommit[] | null;
    publishes: MainPublishes;
    error: string | null;
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [downloadingCommit, setDownloadingCommit] = useState<string | null>(null);

  const commits = state?.key === projectId ? state.commits : null;
  const publishes = state?.key === projectId ? state.publishes : { by: new Map(), states: new Map() };
  const error = state?.key === projectId ? state.error : null;
  const hasMore = state?.key === projectId ? state.hasMore : false;

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([loadProjectHistory(projectId, 0, controller.signal), loadMainPublishes(projectId, controller.signal)])
      .then(([loaded, main]) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          key: projectId,
          commits: loaded,
          publishes: main,
          error: null,
          hasMore: loaded.length >= HISTORY_PAGE_SIZE,
        });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setState({
            key: projectId,
            commits: null,
            publishes: { by: new Map(), states: new Map() },
            error: messageOf(cause, 'History could not be loaded.'),
            hasMore: false,
          });
        }
      });
    return () => controller.abort();
  }, [projectId]);

  const loadMore = async () => {
    if (!commits || loadingMore) {
      return;
    }
    setLoadingMore(true);
    try {
      const next = await loadProjectHistory(projectId, commits.length);
      setState((current) =>
        current && current.key === projectId && current.commits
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
    return <div className="showcase-card p-6 text-sm text-content-secondary">No history yet.</div>;
  }

  const carried = carriedVersions(
    commits.map((commit) => commit.hash),
    publishes,
  );

  return (
    <div className="showcase-card divide-y divide-bolt-elements-borderColor overflow-hidden">
      {commits.map((commit) => {
        const directState = publishes.states.get(commit.hash);
        const state = directState ?? carried.get(commit.hash);
        const pushedBy = publishes.by.get(commit.hash);
        const when = timeAgo(commit.committedAt);
        return (
          <div key={commit.hash} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1 grid gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-medium text-content-primary">{commitTitle(commit.message)}</span>
                {state === 'live' ? (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    Live
                  </span>
                ) : state === 'publishing' ? (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    Publishing
                  </span>
                ) : state === 'failed' ? (
                  <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300">
                    Failed
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-content-secondary">
                {commit.author.name}
                {pushedBy?.name && pushedBy.name !== commit.author.name ? ` · pushed by ${pushedBy.name}` : ''} ·{' '}
                {/^\d/.test(when) ? `${when} ago` : when}
              </p>
            </div>
            <div className="flex items-center gap-2">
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
  const preferred = ['README.md', 'readme.md', 'cloudflare.config.ts', 'package.json'];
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
