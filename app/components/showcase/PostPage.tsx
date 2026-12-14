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
  EyeOpenIcon,
  GearIcon,
  HeartFilledIcon,
  HeartIcon,
  LockClosedIcon,
  RocketIcon,
  Share2Icon,
} from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { Menu, MenuItem } from '@ui/Menu';
import { Spinner } from '@ui/Spinner';
import { openProjectInAiPrompt } from '~/lib/ai-prompts';
import { lazyToast } from '~/lib/lazy-toast';
import { loadProjectAtAddress } from '~/lib/showcase-api';
import type { PublicProjectView } from '~/lib/showcase';
import { classNames } from '~/utils/classNames';
import { Avatar } from './Avatar';
import { CommentForm, ThreadList, useThreads } from './Comments';
import { useCopyFromPost } from './CopyFromPost';
import { InteractiveLivePreview } from './ProjectPreview';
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

type ProjectTab = 'preview' | 'code' | 'shipping' | 'comments' | 'settings';

type ProjectPagePermissions = {
  canManage?: boolean;
  canEdit?: boolean;
};

/**
 * Visual-first project page at `/<owner>/<slug>`:
 * - Preview (default when live): interactive live app stage with Desktop/Mobile switcher + Open button.
 * - Code (default when code-only): file tree, rendered README, branch switcher, commit diffs, ZIP download.
 * - Live / Shipping: deployment history, health & safety checks, logs, 1-click version rollback.
 * - Comments: numbered comment threads & 1-click AI fix prompts.
 * - Settings (owner only): description, rename, public/private toggle, environment secrets, domains, sharing, delete.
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

function readInitialTab(hasLiveSite: boolean): ProjectTab {
  if (!('window' in globalThis)) {
    return hasLiveSite ? 'preview' : 'code';
  }
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'preview' && hasLiveSite) {
    return 'preview';
  }
  if (param === 'code') {
    return 'code';
  }
  if (param === 'shipping' || param === 'versions' || param === 'deploys') {
    return 'shipping';
  }
  if (param === 'comments' || param === 'threads' || window.location.hash === '#comments') {
    return 'comments';
  }
  if (param === 'settings') {
    return 'settings';
  }
  return hasLiveSite ? 'preview' : 'code';
}

function ProjectPageContent({
  initialProject,
  initialPermissions,
}: {
  initialProject: PublicProjectView;
  initialPermissions?: ProjectPagePermissions;
}) {
  const { viewer, manages, edits, hasLiked, likeCountFor, toggleLike } = useShowcaseViewer();
  const [project, setProject] = useState<PublicProjectView>(initialProject);
  const [canManageFromAddress, setCanManageFromAddress] = useState(initialPermissions?.canManage === true);
  const [canEditFromAddress, setCanEditFromAddress] = useState(initialPermissions?.canEdit === true);
  const hasLiveSite = Boolean(project.siteUrl);
  const [tab, setTab] = useState<ProjectTab>(() => readInitialTab(hasLiveSite));
  const [showOpenAi, setShowOpenAi] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [sharedLink, setSharedLink] = useState(false);
  const [copiedRemixPrompt, setCopiedRemixPrompt] = useState(false);
  const [showRemixBanner, setShowRemixBanner] = useState(
    () => 'window' in globalThis && new URLSearchParams(window.location.search).get('remixed') === '1',
  );

  const owner = project.owner.username;
  const fullName = `${owner}/${project.slug}`;
  const liked = hasLiked(project.id);
  const likeCount = likeCountFor(project.id, project.likeCount ?? 0);

  useEffect(() => {
    if (!showRemixBanner || !('window' in globalThis)) {
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('remixed')) {
      url.searchParams.delete('remixed');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [showRemixBanner]);

  useEffect(() => {
    if (!showRemixBanner || project.siteUrl || !('window' in globalThis)) {
      return undefined;
    }
    const controller = new AbortController();
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 25) {
        window.clearInterval(timer);
        return;
      }
      void loadProjectAtAddress(owner, project.slug, controller.signal).then((answer) => {
        if (!controller.signal.aborted && answer?.project.siteUrl) {
          setProject(answer.project);
          setTab('preview');
          window.clearInterval(timer);
        }
      });
    }, 4_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [owner, project.siteUrl, project.slug, showRemixBanner]);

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
  const defaultTab: ProjectTab = hasLiveSite ? 'preview' : 'code';
  const effectiveTab: ProjectTab =
    tab === 'settings' && !canManage ? defaultTab : tab === 'preview' && !hasLiveSite ? 'code' : tab;

  const selectTab = (next: ProjectTab) => {
    setTab(next);
    if ('window' in globalThis) {
      const url = new URL(window.location.href);
      if (next === defaultTab) {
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
      <header className="mb-5 grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <PersonLink username={owner} className="shrink-0" label={`${project.owner.name}’s profile`}>
              <Avatar name={project.owner.name} image={project.owner.image} size={40} />
            </PersonLink>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-sm leading-tight sm:text-base">
                <PersonLink username={owner} className="font-mono font-medium text-content-secondary hover:underline">
                  @{owner}
                </PersonLink>
                <span className="text-content-tertiary">/</span>
                <h1 className="truncate font-display text-lg font-bold tracking-tight text-content-primary sm:text-xl">
                  {project.name}
                </h1>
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
                    @{project.remixedFrom.username}/{project.remixedFrom.title}
                  </PostLink>
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {project.siteUrl ? (
              <a
                href={project.siteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 text-xs font-semibold text-white no-underline shadow-xs transition-colors hover:bg-emerald-500"
              >
                <span className="size-1.5 rounded-full bg-emerald-200" aria-hidden />
                Open live
                <ExternalLinkIcon className="size-3.5" aria-hidden />
              </a>
            ) : null}
            <Button
              size="xs"
              variant={project.siteUrl ? 'neutral' : 'primary'}
              className="min-h-8 rounded-full! px-3!"
              icon={<DesktopIcon />}
              onClick={() => setShowOpenAi(true)}
            >
              Open with AI
            </Button>
            {project.isPublic || canManage ? (
              <Button
                size="xs"
                variant="neutral"
                className="min-h-8 rounded-full! px-3!"
                icon={<CopyIcon />}
                onClick={copy.start}
              >
                Remix
              </Button>
            ) : null}
            {project.isPublic ? (
              <button
                type="button"
                aria-pressed={liked}
                aria-label={liked ? `Unlike ${project.name}` : `Like ${project.name}`}
                onClick={() => toggleLike(project.id, project.likeCount ?? 0)}
                className={classNames(
                  'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium tabular-nums transition-colors',
                  liked
                    ? 'border-rose-500/40 bg-rose-500/12 text-rose-500'
                    : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-content-secondary hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
                )}
              >
                {liked ? (
                  <HeartFilledIcon className="size-3.5" aria-hidden />
                ) : (
                  <HeartIcon className="size-3.5" aria-hidden />
                )}
                <span>{likeCount > 0 ? likeCount : 'Like'}</span>
              </button>
            ) : null}
            <Button
              size="xs"
              variant="subtle"
              className="min-h-8 rounded-full! px-2.5!"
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
                  className: 'min-h-8 rounded-full!',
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
          <p className="max-w-3xl text-sm leading-relaxed text-content-secondary wrap-anywhere">
            {project.description}
          </p>
        ) : null}
      </header>

      {showRemixBanner ? (
        <div className="showcase-card mb-5 flex flex-wrap items-center justify-between gap-3 border-emerald-500/30 bg-emerald-500/8 px-4 py-3 text-xs">
          <div className="grid gap-0.5">
            <p className="font-semibold text-content-primary">
              {project.siteUrl ? 'Your remix is live.' : 'Your remix is building…'}
            </p>
            <p className="text-content-secondary">
              {project.siteUrl
                ? 'Copy this prompt into your local AI agent to personalize it and push live.'
                : 'Your live preview is deploying now. Copy this prompt into your local AI agent to personalize it.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="primary"
              icon={copiedRemixPrompt ? <CheckIcon /> : <CopyIcon />}
              onClick={() => {
                void navigator.clipboard
                  .writeText(openProjectInAiPrompt(fullName, window.location.origin))
                  .then(() => {
                    setCopiedRemixPrompt(true);
                    lazyToast.success('AI prompt copied.');
                    window.setTimeout(() => setCopiedRemixPrompt(false), 2_000);
                  })
                  .catch(() => lazyToast.error('Could not copy prompt.'));
              }}
            >
              {copiedRemixPrompt ? 'Copied' : 'Copy AI prompt'}
            </Button>
            <Button size="xs" variant="subtle" onClick={() => setShowRemixBanner(false)}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      <nav
        role="tablist"
        aria-label="Project sections"
        className="no-scrollbar mb-5 flex items-center gap-1 overflow-x-auto pb-1 sm:gap-1.5"
      >
        {hasLiveSite ? (
          <TabPill
            active={effectiveTab === 'preview'}
            icon={<EyeOpenIcon className="size-3.5" aria-hidden />}
            label="Preview"
            onClick={() => selectTab('preview')}
          />
        ) : null}
        <TabPill
          active={effectiveTab === 'code'}
          icon={<CodeIcon className="size-3.5" aria-hidden />}
          label="Code"
          onClick={() => selectTab('code')}
        />
        <TabPill
          active={effectiveTab === 'shipping'}
          icon={<RocketIcon className="size-3.5" aria-hidden />}
          label="Shipping"
          onClick={() => selectTab('shipping')}
        />
        <TabPill
          active={effectiveTab === 'comments'}
          icon={<ChatBubbleIcon className="size-3.5" aria-hidden />}
          label="Comments"
          count={project.commentCount > 0 ? project.commentCount : undefined}
          onClick={() => selectTab('comments')}
        />
        {canManage ? (
          <TabPill
            active={effectiveTab === 'settings'}
            icon={<GearIcon className="size-3.5" aria-hidden />}
            label="Settings"
            onClick={() => selectTab('settings')}
          />
        ) : null}
      </nav>

      {effectiveTab === 'preview' && project.siteUrl ? (
        <InteractiveLivePreview
          name={project.name}
          seed={fullName}
          siteUrl={project.siteUrl}
          siteFrameable={project.siteFrameable}
          coverUrl={project.coverUrl}
        />
      ) : null}

      {effectiveTab === 'code' ? (
        ProjectCodeTab ? (
          <Suspense fallback={<TabLoading label="Loading code…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectCodeTab projectId={project.id} projectName={project.name} fullName={fullName} />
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
              siteUrl={project.siteUrl}
              siteFrameable={project.siteFrameable}
              coverUrl={project.coverUrl}
              pinned={Boolean(project.pinned)}
              isPublic={project.isPublic}
              onDescriptionChanged={(description) => setProject((current) => ({ ...current, description }))}
              onCoverChanged={(coverUrl) => setProject((current) => ({ ...current, coverUrl }))}
              onPinnedChanged={(pinned) => setProject((current) => ({ ...current, pinned }))}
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

function TabPill({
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
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-medium transition-colors sm:gap-1.5 sm:px-3.5 sm:text-sm',
        active
          ? 'bg-content-primary text-bolt-elements-background-depth-1'
          : 'bg-bolt-elements-background-depth-1 text-content-secondary hover:bg-bolt-elements-background-depth-3 hover:text-content-primary',
      )}
    >
      {icon}
      <span>{label}</span>
      {count !== undefined ? (
        <span
          className={classNames(
            'rounded-full px-1.5 py-0.5 text-[11px] tabular-nums',
            active
              ? 'bg-bolt-elements-background-depth-1/20 text-bolt-elements-background-depth-1'
              : 'bg-bolt-elements-background-depth-1 text-content-secondary',
          )}
        >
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
          <a href="/">Back to GhostBuild</a>
        </p>
      </ShowcaseNotice>
    );
  }
  return <PostPage project={found.project} permissions={{ canManage: found.canManage, canEdit: found.canEdit }} />;
}
