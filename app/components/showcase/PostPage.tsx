import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  ChatBubbleIcon,
  CheckIcon,
  CodeIcon,
  CopyIcon,
  DesktopIcon,
  DotsHorizontalIcon,
  ExternalLinkIcon,
  GearIcon,
  LockClosedIcon,
  RocketIcon,
  Share2Icon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Menu, MenuItem } from '@ui/Menu';
import { Spinner } from '@ui/Spinner';
import { lazyToast } from '~/lib/lazy-toast';
import { loadProjectAtAddress } from '~/lib/showcase-api';
import type { PublicProjectView } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { CommentForm, ThreadList, useThreads } from './Comments';
import { useCopyFromPost } from './CopyFromPost';
import { PersonLink, PostLink } from './ShowcaseLinks';
import { ShowcaseNotice } from './ShowcaseShell';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const CopiesDialog = lazy(() => import('./CopiesDialog').then((module) => ({ default: module.CopiesDialog })));
const ReportDialog = lazy(() => import('./PostDialogs').then((module) => ({ default: module.ReportDialog })));
const LazyCloneDialog = lazy(() =>
  import('~/components/projects/CloneDialog.client').then((module) => ({ default: module.CloneDialog })),
);
const LazyProjectCodeTab = lazy(() =>
  import('./ProjectCodeTab.client').then((module) => ({ default: module.ProjectCodeTab })),
);
const LazyProjectDeploysTab = lazy(() =>
  import('./ProjectDeploysTab.client').then((module) => ({ default: module.ProjectDeploysTab })),
);
const LazyProjectSettingsTab = lazy(() =>
  import('./ProjectSettingsTab.client').then((module) => ({ default: module.ProjectSettingsTab })),
);
const getCloneDialog = createClientOnlyFn(() => LazyCloneDialog);
const getProjectCodeTab = createClientOnlyFn(() => LazyProjectCodeTab);
const getProjectDeploysTab = createClientOnlyFn(() => LazyProjectDeploysTab);
const getProjectSettingsTab = createClientOnlyFn(() => LazyProjectSettingsTab);

type ProjectTab = 'code' | 'shipping' | 'comments' | 'settings';

type ProjectPagePermissions = {
  canManage?: boolean;
  canEdit?: boolean;
};

/**
 * Unified code-first project page at `/<owner>/<slug>`:
 * - Code (default): file tree, rendered README/Markdown, branch switcher, save history with diffs, ZIP download.
 * - Shipping: live & preview Cloudflare ships, Safety & Health, logs, 1-click rollback, or calm code-only notice.
 * - Comments: numbered threads of comments, replies, and 1-click AI fix prompts (works on every project).
 * - Settings (owner/admin only): description, rename, public/private toggle, secrets, custom domains, sharing, delete.
 */
export function PostPage({
  project,
  permissions,
}: {
  project: PublicProjectView;
  permissions?: ProjectPagePermissions;
}) {
  return (
    <ShowcaseViewerProvider projectIds={[project.id]}>
      <ProjectPageContent initialProject={project} initialPermissions={permissions} />
    </ShowcaseViewerProvider>
  );
}

function readInitialTab(): ProjectTab {
  if (!('window' in globalThis)) {
    return 'code';
  }
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'shipping' || param === 'versions' || param === 'deploys') {
    return 'shipping';
  }
  if (param === 'comments' || param === 'threads' || window.location.hash === '#comments') {
    return 'comments';
  }
  if (param === 'settings') {
    return 'settings';
  }
  return 'code';
}

function ProjectPageContent({
  initialProject,
  initialPermissions,
}: {
  initialProject: PublicProjectView;
  initialPermissions?: ProjectPagePermissions;
}) {
  const { viewer, manages, edits } = useShowcaseViewer();
  const [project, setProject] = useState<PublicProjectView>(initialProject);
  const [canManageFromAddress, setCanManageFromAddress] = useState(initialPermissions?.canManage === true);
  const [canEditFromAddress, setCanEditFromAddress] = useState(initialPermissions?.canEdit === true);
  const [tab, setTab] = useState<ProjectTab>(() => readInitialTab());
  const [showOpenAi, setShowOpenAi] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [sharedLink, setSharedLink] = useState(false);

  const owner = project.owner.username;
  const fullName = `${owner}/${project.slug}`;

  useEffect(() => {
    if (initialPermissions?.canManage !== undefined || !viewer?.signedIn) {
      return undefined;
    }
    const controller = new AbortController();
    void loadProjectAtAddress(owner, project.slug, controller.signal).then((answer) => {
      if (!controller.signal.aborted && answer) {
        if (answer.canManage) {
          setCanManageFromAddress(true);
        }
        if (answer.canEdit) {
          setCanEditFromAddress(true);
        }
      }
    });
    return () => controller.abort();
  }, [initialPermissions?.canManage, owner, project.slug, viewer?.signedIn]);

  const canManage = manages(project.id) || canManageFromAddress;
  const canEdit = canManage || edits(project.id) || canEditFromAddress;
  const effectiveTab: ProjectTab = tab === 'settings' && !canManage ? 'code' : tab;

  const selectTab = (next: ProjectTab) => {
    setTab(next);
    if ('window' in globalThis) {
      const url = new URL(window.location.href);
      if (next === 'code') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', next);
      }
      url.hash = '';
      window.history.replaceState(null, '', url.toString());
    }
  };

  const sharePage = async () => {
    const shareUrl = `${window.location.origin}${project.path}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setSharedLink(true);
      lazyToast.success('Link copied.');
      window.setTimeout(() => setSharedLink(false), 2_000);
    } catch {
      lazyToast.error('Could not copy link.');
    }
  };

  const copy = useCopyFromPost({ id: project.id, name: project.name, path: project.path });
  const CloneDialog = showOpenAi ? getCloneDialog() : undefined;
  const ProjectCodeTab = effectiveTab === 'code' ? getProjectCodeTab() : undefined;
  const ProjectDeploysTab = effectiveTab === 'shipping' ? getProjectDeploysTab() : undefined;
  const ProjectSettingsTab = effectiveTab === 'settings' && canManage ? getProjectSettingsTab() : undefined;

  return (
    <main className="mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-6 sm:pt-6">
      <header className="mb-4 grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <PersonLink username={owner} className="shrink-0" label={`${project.owner.name}’s profile`}>
              <Avatar name={project.owner.name} image={project.owner.image} size={34} />
            </PersonLink>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-base leading-tight">
                <PersonLink username={owner} className="font-medium text-content-secondary hover:underline">
                  {owner}
                </PersonLink>
                <span className="text-content-tertiary">/</span>
                <h1 className="truncate font-semibold text-content-primary">{project.name}</h1>
                {!project.isPublic ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2 py-0.5 text-[11px] font-medium text-content-secondary">
                    <LockClosedIcon className="size-3" aria-hidden />
                    Private
                  </span>
                ) : null}
              </div>
              {project.remixedFrom ? (
                <p className="mt-0.5 text-xs text-content-tertiary">
                  Remixed from{' '}
                  <PostLink path={project.remixedFrom.path} className="text-content-link hover:underline">
                    {project.remixedFrom.username}/{project.remixedFrom.title}
                  </PostLink>
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="primary" icon={<DesktopIcon />} onClick={() => setShowOpenAi(true)}>
              Open with AI
            </Button>
            {project.isPublic || canManage ? (
              <Button size="xs" variant="neutral" icon={<CopyIcon />} onClick={copy.start}>
                Remix
              </Button>
            ) : null}
            {project.siteUrl ? (
              <a
                href={project.siteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 text-xs font-medium text-content-primary no-underline hover:bg-bolt-elements-background-depth-2"
              >
                Open live site
                <ExternalLinkIcon className="size-3.5" aria-hidden />
              </a>
            ) : null}
            <Button
              size="xs"
              variant="subtle"
              icon={sharedLink ? <CheckIcon /> : <Share2Icon />}
              onClick={() => void sharePage()}
            >
              {sharedLink ? 'Copied' : 'Share'}
            </Button>
            {project.isPublic ? (
              <Menu
                buttonProps={{
                  variant: 'subtle',
                  size: 'xs',
                  inline: true,
                  title: 'More actions',
                  icon: <DotsHorizontalIcon />,
                }}
              >
                <MenuItem action={() => setShowCopies(true)}>
                  Remixes{project.copyCount > 0 ? ` (${project.copyCount})` : ''}
                </MenuItem>
                {!canManage ? <MenuItem action={() => setReporting(true)}>Report project</MenuItem> : null}
              </Menu>
            ) : null}
          </div>
        </div>
        {project.description ? (
          <p className="max-w-3xl text-sm text-content-secondary wrap-anywhere">{project.description}</p>
        ) : null}
      </header>

      <nav
        role="tablist"
        aria-label="Project sections"
        className="mb-5 flex items-center gap-1 overflow-x-auto border-b border-bolt-elements-borderColor"
      >
        <TabButton
          active={effectiveTab === 'code'}
          icon={<CodeIcon className="size-3.5" aria-hidden />}
          label="Code"
          onClick={() => selectTab('code')}
        />
        <TabButton
          active={effectiveTab === 'shipping'}
          icon={<RocketIcon className="size-3.5" aria-hidden />}
          label="Shipping"
          onClick={() => selectTab('shipping')}
        />
        <TabButton
          active={effectiveTab === 'comments'}
          icon={<ChatBubbleIcon className="size-3.5" aria-hidden />}
          label="Comments"
          count={project.commentCount > 0 ? project.commentCount : undefined}
          onClick={() => selectTab('comments')}
        />
        {canManage ? (
          <TabButton
            active={effectiveTab === 'settings'}
            icon={<GearIcon className="size-3.5" aria-hidden />}
            label="Settings"
            onClick={() => selectTab('settings')}
          />
        ) : null}
      </nav>

      {effectiveTab === 'code' ? (
        ProjectCodeTab ? (
          <Suspense fallback={<TabLoading label="Loading code…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectCodeTab
              projectId={project.id}
              projectName={project.name}
              fullName={fullName}
              onClone={() => setShowOpenAi(true)}
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading code…" />
        )
      ) : null}

      {effectiveTab === 'shipping' ? (
        ProjectDeploysTab ? (
          <Suspense fallback={<TabLoading label="Loading shipping status…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectDeploysTab
              projectId={project.id}
              projectName={project.name}
              fullName={fullName}
              canEdit={canEdit}
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading shipping status…" />
        )
      ) : null}

      {effectiveTab === 'comments' ? (
        <ProjectCommentsTab
          projectId={project.id}
          fullName={fullName}
          onCommentCountChange={(change) =>
            setProject((current) => ({ ...current, commentCount: Math.max(0, current.commentCount + change) }))
          }
        />
      ) : null}

      {effectiveTab === 'settings' && canManage ? (
        ProjectSettingsTab ? (
          <Suspense fallback={<TabLoading label="Loading settings…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectSettingsTab
              projectId={project.id}
              projectName={project.name}
              description={project.description}
              owner={owner}
              slug={project.slug}
              isPublic={project.isPublic}
              onDescriptionChanged={(description) => setProject((current) => ({ ...current, description }))}
              onVisibilityChanged={(visibility) =>
                setProject((current) => ({ ...current, isPublic: visibility === 'public' }))
              }
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading settings…" />
        )
      ) : null}

      {copy.dialog}
      {showCopies ? (
        <Suspense fallback={null}>
          <CopiesDialog
            projectId={project.id}
            title={project.name}
            onSuggested={() => {
              setShowCopies(false);
              selectTab('comments');
            }}
            onClose={() => setShowCopies(false)}
          />
        </Suspense>
      ) : null}
      {reporting ? (
        <Suspense fallback={null}>
          <ReportDialog projectId={project.id} onClose={() => setReporting(false)} />
        </Suspense>
      ) : null}
      {CloneDialog ? (
        <Suspense fallback={null}>
          {/* oxlint-disable-next-line react/static-components */}
          <CloneDialog
            projectId={project.id}
            name={project.name}
            fullName={fullName}
            canEdit={canEdit}
            onClose={() => setShowOpenAi(false)}
          />
        </Suspense>
      ) : null}
    </main>
  );
}

function ProjectCommentsTab({
  projectId,
  fullName,
  onCommentCountChange,
}: {
  projectId: string;
  fullName: string;
  onCommentCountChange: (change: number) => void;
}) {
  const commentBox = useRef<HTMLTextAreaElement>(null);
  const threads = useThreads(projectId, onCommentCountChange);
  return (
    <div id="comments" className="mx-auto grid max-w-3xl gap-4">
      <div className="showcase-card overflow-hidden">
        <div className="p-4">
          <ThreadList state={threads} onReply={() => commentBox.current?.focus()} projectRef={fullName} />
        </div>
        <CommentForm state={threads} inputRef={commentBox} />
      </div>
    </div>
  );
}

function TabButton({
  active,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={classNames(
        '-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
        active
          ? 'border-content-primary text-content-primary'
          : 'border-transparent text-content-secondary hover:border-bolt-elements-borderColor hover:text-content-primary',
      )}
    >
      {icon}
      <span>{label}</span>
      {count !== undefined ? (
        <span className="rounded-full bg-bolt-elements-background-depth-2 px-1.5 py-0.5 text-[11px] tabular-nums text-content-secondary">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function TabLoading({ label }: { label: string }) {
  return (
    <div className="showcase-card flex items-center gap-2 p-6 text-sm text-content-secondary" role="status">
      <Spinner /> {label}
    </div>
  );
}

/**
 * `/<owner>/<slug>` when SSR saw no public project: checks in the browser whether the signed-in viewer has access to
 * a private project at that address.
 */
export function MemberPost({ owner, slug }: { owner: string; slug: string }) {
  const [found, setFound] = useState<{ project: PublicProjectView; canManage: boolean; canEdit: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadProjectAtAddress(owner, slug, controller.signal).then((answer) => {
      if (!controller.signal.aborted) {
        setFound(answer);
      }
    });
    return () => controller.abort();
  }, [owner, slug]);

  if (!found) {
    return (
      <ShowcaseNotice title="This page does not exist.">
        <p>
          <a href="/">Back to CloudChef</a>
        </p>
      </ShowcaseNotice>
    );
  }
  return <PostPage project={found.project} permissions={{ canManage: found.canManage, canEdit: found.canEdit }} />;
}
