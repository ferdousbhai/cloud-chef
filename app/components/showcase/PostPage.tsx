import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChatBubbleIcon,
  CheckIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeOpenIcon,
  GearIcon,
  LockClosedIcon,
  MagicWandIcon,
  RocketIcon,
  Share2Icon,
} from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import { allowEmbedPrompt, openProjectInAiPrompt } from '~/lib/ai-prompts';
import { lazyToast } from '~/lib/lazy-toast';
import { loadPostAtAddress } from '~/lib/showcase-api';
import { classNames } from '~/utils/classNames';
import type { PostView } from '~/lib/showcase';
import { timeAgo } from '~/lib/showcase';
import { Avatar } from './Avatar';
import { Caption } from './Caption';
import { CommentForm, ThreadList, useThreads, type ThreadsState } from './Comments';
import { FollowButton } from './FollowButton';
import { useCopyFromPost } from './CopyFromPost';
import { PostActions } from './PostActions';
import { PostMedia } from './PostMedia';
import { PostMenu } from './PostMenu';
import { PersonLink, PostLink } from './ShowcaseLinks';
import { ShowcaseNotice } from './ShowcaseShell';
import { ShowcaseViewerProvider, useShowcaseViewer } from './ViewerContext';

const CopiesDialog = lazy(() => import('./CopiesDialog').then((module) => ({ default: module.CopiesDialog })));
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
const LazyAskGeminiPanel = lazy(() =>
  import('./AskGeminiPanel.client').then((module) => ({ default: module.AskGeminiPanel })),
);
const getCloneDialog = createClientOnlyFn(() => LazyCloneDialog);
const getProjectCodeTab = createClientOnlyFn(() => LazyProjectCodeTab);
const getProjectDeploysTab = createClientOnlyFn(() => LazyProjectDeploysTab);
const getProjectSettingsTab = createClientOnlyFn(() => LazyProjectSettingsTab);
const getAskGeminiPanel = createClientOnlyFn(() => LazyAskGeminiPanel);

type ProjectTab = 'app' | 'code' | 'versions' | 'comments' | 'settings';

type ProjectPageMeta = {
  id: string;
  name: string;
  slug: string;
  owner: string;
  isPublic: boolean;
  siteUrl?: string | null;
  canManage?: boolean;
  canEdit?: boolean;
};

/**
 * A project's unified page at `/<owner>/<slug>`:
 * - App: live interactive app, Instagram-style Like / Comment / Remix / Share actions, caption, remix lineage, and inline comments preview.
 * - Comments: full comment threads, replies, suggested improvements from remixes, and AI fix prompts.
 * - Versions: Safety & Health summary (secrets scan, 24h runtime errors, domains), deploys, logs, and 1-click version rollback.
 * - Code: file tree, viewer, commits, ZIP download.
 * - Settings: rename, public/private toggle (with secret guard), Worker secrets, custom domains, sharing, delete.
 */
export function PostPage({
  post,
  project,
  isPrivate = false,
}: {
  post: PostView | null;
  project?: ProjectPageMeta;
  isPrivate?: boolean;
}) {
  const resolvedProject: ProjectPageMeta = project ?? {
    id: post?.projectId ?? '',
    name: post?.title ?? '',
    slug: post?.path.split('/').filter(Boolean)[1] ?? '',
    owner: post?.author.username ?? '',
    isPublic: !isPrivate,
    siteUrl: post?.siteUrl ?? null,
  };
  return (
    <ShowcaseViewerProvider postIds={post ? [post.id] : []} person={post?.author.username ?? resolvedProject.owner}>
      <ProjectPageContent initialPost={post} initialProject={resolvedProject} />
    </ShowcaseViewerProvider>
  );
}

function readInitialTab(hasPost: boolean): ProjectTab {
  if (!('window' in globalThis)) {
    return 'app';
  }
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'code' || param === 'settings') {
    return param;
  }
  if (param === 'versions' || param === 'deploys') {
    return 'versions';
  }
  if ((param === 'comments' || param === 'threads' || window.location.hash === '#comments') && hasPost) {
    return 'comments';
  }
  return 'app';
}

function ProjectPageContent({
  initialPost,
  initialProject,
}: {
  initialPost: PostView | null;
  initialProject: ProjectPageMeta;
}) {
  const { viewer, manages, edits } = useShowcaseViewer();
  const [post, setPost] = useState<PostView | null>(initialPost);
  const [isPublic, setIsPublic] = useState(initialProject.isPublic);
  const [canManageFromAddress, setCanManageFromAddress] = useState(initialProject.canManage === true);
  const [canEditFromAddress, setCanEditFromAddress] = useState(initialProject.canEdit === true);
  const [gone, setGone] = useState(false);
  const [tab, setTab] = useState<ProjectTab>(() => readInitialTab(initialPost !== null));
  const [showAskGemini, setShowAskGemini] = useState(() => {
    if (!('window' in globalThis)) {
      return false;
    }
    const params = new URLSearchParams(window.location.search);
    return params.get('ask') === '1' || params.get('ai_callback') === 'openrouter';
  });
  const [showOpenAi, setShowOpenAi] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const [sharedLink, setSharedLink] = useState(false);
  const commentBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!('window' in globalThis)) {
      return;
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('ask')) {
      url.searchParams.delete('ask');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  const owner = post?.author.username ?? initialProject.owner;
  const projectName = post?.title ?? initialProject.name;
  const fullName = owner && initialProject.slug ? `${owner}/${initialProject.slug}` : null;
  const path = post?.path ?? (fullName ? `/${fullName}` : '/');
  const siteUrl = post?.siteUrl ?? initialProject.siteUrl ?? null;

  // When a public project has no post yet, ask /api/showcase/post once signed in to learn if the viewer can manage/edit it.
  useEffect(() => {
    if (post !== null || initialProject.canManage !== undefined || !viewer?.signedIn) {
      return undefined;
    }
    const controller = new AbortController();
    void loadPostAtAddress(owner, initialProject.slug, controller.signal).then((answer) => {
      if (!controller.signal.aborted && answer?.project) {
        if (answer.project.canManage) {
          setCanManageFromAddress(true);
        }
        if (answer.project.canEdit) {
          setCanEditFromAddress(true);
        }
      }
    });
    return () => controller.abort();
  }, [post, initialProject.canManage, initialProject.slug, owner, viewer?.signedIn]);

  const canManage = (post ? manages(post.id) : false) || canManageFromAddress;
  const canEdit = canManage || (post ? edits(post.id) : false) || canEditFromAddress;
  const effectiveTab: ProjectTab = tab === 'settings' && !canManage ? 'app' : tab === 'comments' && !post ? 'app' : tab;

  const selectTab = (next: ProjectTab) => {
    setTab(next);
    if ('window' in globalThis) {
      const url = new URL(window.location.href);
      if (next === 'app') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', next);
      }
      url.hash = '';
      window.history.replaceState(null, '', url.toString());
    }
  };

  const sharePage = async () => {
    const shareUrl = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setSharedLink(true);
      lazyToast.success('Link copied.');
      window.setTimeout(() => setSharedLink(false), 2_000);
    } catch {
      lazyToast.error('Could not copy link.');
    }
  };

  const copy = useCopyFromPost({ id: initialProject.id, name: projectName, path });
  const CloneDialog = showOpenAi ? getCloneDialog() : undefined;
  const AskGeminiPanel = showAskGemini && canEdit ? getAskGeminiPanel() : undefined;
  const ProjectCodeTab = effectiveTab === 'code' ? getProjectCodeTab() : undefined;
  const ProjectDeploysTab = effectiveTab === 'versions' ? getProjectDeploysTab() : undefined;
  const ProjectSettingsTab = effectiveTab === 'settings' && canManage ? getProjectSettingsTab() : undefined;

  if (gone) {
    return (
      <ShowcaseNotice title="This post isn’t on your page any more.">
        <p>
          <PersonLink username={owner}>Back to your page</PersonLink>
        </p>
      </ShowcaseNotice>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-6 sm:pt-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {post ? (
            <PersonLink username={owner} className="shrink-0" label={`${post.author.name}’s page`}>
              <Avatar name={post.author.name} image={post.author.image} size={36} />
            </PersonLink>
          ) : null}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-base leading-tight">
              <PersonLink username={owner} className="font-medium text-content-secondary hover:underline">
                {owner}
              </PersonLink>
              <span className="text-content-tertiary">/</span>
              <h1 className="truncate font-semibold text-content-primary">{projectName}</h1>
              {!isPublic ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2 py-0.5 text-[11px] font-medium text-content-secondary"
                  title="Only people with access to this app can see it"
                >
                  <LockClosedIcon className="size-3" aria-hidden />
                  Private
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-content-secondary">
              {post ? (
                <>
                  <span>{post.author.name}</span>
                  <FollowAuthor post={post} />
                </>
              ) : null}
              {post?.remixedFrom ? (
                <span className="text-content-tertiary">
                  · Remixed from{' '}
                  <PostLink path={post.remixedFrom.path} className="text-content-link hover:underline">
                    @{post.remixedFrom.username}/{post.remixedFrom.title}
                  </PostLink>
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <Button
              size="xs"
              variant="primary"
              icon={<MagicWandIcon />}
              aria-expanded={showAskGemini}
              onClick={() => setShowAskGemini((open) => !open)}
            >
              Ask Gemini
            </Button>
          ) : isPublic || canManage ? (
            <Button size="xs" variant="primary" icon={<CopyIcon />} onClick={copy.start}>
              Remix
            </Button>
          ) : null}
          {siteUrl ? (
            <a
              href={siteUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2.5 text-xs font-medium text-content-primary no-underline hover:bg-bolt-elements-background-depth-2"
            >
              Open site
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
          {post ? (
            <PostMenu
              post={post}
              onCaption={(caption) => setPost((current) => (current ? { ...current, caption } : current))}
              onGone={() => setGone(true)}
              onReelRemoved={() => setPost((current) => (current ? { ...current, reel: null } : current))}
              onOpenInAi={() => setShowOpenAi(true)}
              onRemix={canEdit && (isPublic || canManage) ? copy.start : undefined}
              isPrivate={!isPublic}
            />
          ) : null}
        </div>
      </header>

      <nav
        role="tablist"
        aria-label="Project sections"
        className="mb-5 flex items-center gap-1 overflow-x-auto border-b border-bolt-elements-borderColor"
      >
        <TabButton
          active={effectiveTab === 'app'}
          icon={<EyeOpenIcon className="size-3.5" aria-hidden />}
          label="App"
          onClick={() => selectTab('app')}
        />
        {post ? (
          <TabButton
            active={effectiveTab === 'comments'}
            icon={<ChatBubbleIcon className="size-3.5" aria-hidden />}
            label="Comments"
            count={post.commentCount > 0 ? post.commentCount : undefined}
            onClick={() => selectTab('comments')}
          />
        ) : null}
        <TabButton
          active={effectiveTab === 'versions'}
          icon={<RocketIcon className="size-3.5" aria-hidden />}
          label="Versions"
          onClick={() => selectTab('versions')}
        />
        <TabButton
          active={effectiveTab === 'code'}
          icon={<CodeIcon className="size-3.5" aria-hidden />}
          label="Code"
          onClick={() => selectTab('code')}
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

      {AskGeminiPanel ? (
        <Suspense fallback={<TabLoading label="Loading Gemini…" />}>
          {/* oxlint-disable-next-line react/static-components */}
          <AskGeminiPanel
            projectId={initialProject.id}
            projectName={projectName}
            onClose={() => setShowAskGemini(false)}
            onPublished={() => selectTab('versions')}
          />
        </Suspense>
      ) : null}

      {post && (effectiveTab === 'app' || effectiveTab === 'comments') ? (
        <PostSocialTabs
          post={post}
          fullName={fullName}
          activeTab={effectiveTab}
          commentBox={commentBox}
          showCopies={showCopies}
          onSelectComments={() => {
            selectTab('comments');
            window.setTimeout(() => commentBox.current?.focus(), 0);
          }}
          onCopy={copy.start}
          onOpenCopies={() => setShowCopies(true)}
          onCloseCopies={() => setShowCopies(false)}
          onCommentCountChange={(change) =>
            setPost((current) => (current ? { ...current, commentCount: current.commentCount + change } : current))
          }
        />
      ) : effectiveTab === 'app' ? (
        <UnpublishedOverview
          projectName={projectName}
          fullName={fullName}
          projectId={initialProject.id}
          siteUrl={siteUrl}
          onOpenCode={() => selectTab('code')}
          onOpenVersions={() => selectTab('versions')}
          onOpenInAi={() => setShowOpenAi(true)}
        />
      ) : null}

      {effectiveTab === 'code' ? (
        ProjectCodeTab ? (
          <Suspense fallback={<TabLoading label="Loading code…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectCodeTab
              projectId={initialProject.id}
              projectName={projectName}
              fullName={fullName}
              onClone={() => setShowOpenAi(true)}
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading code…" />
        )
      ) : null}

      {effectiveTab === 'versions' ? (
        ProjectDeploysTab ? (
          <Suspense fallback={<TabLoading label="Loading versions…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectDeploysTab projectId={initialProject.id} projectName={projectName} fullName={fullName} />
          </Suspense>
        ) : (
          <TabLoading label="Loading versions…" />
        )
      ) : null}

      {effectiveTab === 'settings' && canManage ? (
        ProjectSettingsTab ? (
          <Suspense fallback={<TabLoading label="Loading settings…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectSettingsTab
              projectId={initialProject.id}
              projectName={projectName}
              owner={owner}
              slug={initialProject.slug}
              isPublic={isPublic}
              onVisibilityChanged={(visibility) => setIsPublic(visibility === 'public')}
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading settings…" />
        )
      ) : null}

      {copy.dialog}
      {CloneDialog ? (
        <Suspense fallback={null}>
          {/* oxlint-disable-next-line react/static-components */}
          <CloneDialog
            projectId={initialProject.id}
            name={projectName}
            fullName={fullName}
            onClose={() => setShowOpenAi(false)}
          />
        </Suspense>
      ) : null}
    </main>
  );
}

/** Shares one `useThreads` load between the Instagram-style `App` tab (inline comments preview) and full `Comments` tab. */
function PostSocialTabs({
  post,
  fullName,
  activeTab,
  commentBox,
  showCopies,
  onSelectComments,
  onCopy,
  onOpenCopies,
  onCloseCopies,
  onCommentCountChange,
}: {
  post: PostView;
  fullName: string | null;
  activeTab: 'app' | 'comments';
  commentBox: React.RefObject<HTMLTextAreaElement | null>;
  showCopies: boolean;
  onSelectComments: () => void;
  onCopy: () => void;
  onOpenCopies: () => void;
  onCloseCopies: () => void;
  onCommentCountChange: (change: number) => void;
}) {
  const comments = useThreads(post.id, onCommentCountChange);
  const inlineBox = useRef<HTMLTextAreaElement>(null);

  return (
    <>
      {activeTab === 'app' ? (
        <PostOverviewSection
          post={post}
          fullName={fullName}
          comments={comments}
          inlineCommentBox={inlineBox}
          onFocusInlineComment={() => inlineBox.current?.focus()}
          onOpenComments={onSelectComments}
          onCopy={onCopy}
          onCopies={onOpenCopies}
        />
      ) : (
        <div id="comments" className="showcase-card grid gap-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bolt-elements-borderColor pb-3">
            <p className="text-sm font-semibold text-content-primary">
              {comments.open > 0 ? `${comments.open} open` : 'Comments'}
            </p>
            <Button size="xs" variant="neutral" onClick={onOpenCopies}>
              Remixes & suggestions
            </Button>
          </div>
          <ThreadList state={comments} projectRef={fullName} onReply={() => commentBox.current?.focus()} />
          <div className="border-t border-bolt-elements-borderColor pt-3">
            <CommentForm state={comments} inputRef={commentBox} />
          </div>
        </div>
      )}
      {showCopies ? (
        <Suspense fallback={null}>
          <CopiesDialog
            postId={post.id}
            title={post.title}
            onSuggested={(thread) => {
              onCloseCopies();
              comments.prepend(thread);
              onSelectComments();
            }}
            onClose={onCloseCopies}
          />
        </Suspense>
      ) : null}
    </>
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
        <span className="rounded-full bg-bolt-elements-background-depth-2 px-1.5 py-0.5 text-[11px] font-medium text-content-secondary">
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

function PostOverviewSection({
  post,
  fullName,
  comments,
  inlineCommentBox,
  onFocusInlineComment,
  onOpenComments,
  onCopy,
  onCopies,
}: {
  post: PostView;
  fullName: string | null;
  comments: ThreadsState;
  inlineCommentBox: React.RefObject<HTMLTextAreaElement | null>;
  onFocusInlineComment: () => void;
  onOpenComments: () => void;
  onCopy: () => void;
  onCopies: () => void;
}) {
  const when = timeAgo(post.shownAt);
  const previewThreads = (comments.threads ?? []).filter((thread) => thread.state !== 'closed').slice(0, 3);
  const totalThreads = comments.threads?.length ?? post.commentCount;

  return (
    <div className="grid gap-4">
      <article className="showcase-card overflow-hidden" aria-label={`${post.title}, by ${post.author.name}`}>
        <div className="flex items-center justify-center bg-[#0c0d12]">
          <PostApp post={post} fullName={fullName} />
        </div>
        <div className="grid gap-2.5 border-t border-bolt-elements-borderColor px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PostActions
              post={post}
              showOpenSite={false}
              onComment={onFocusInlineComment}
              onCopy={onCopy}
              onCopies={onCopies}
            />
            <p className="text-xs text-content-tertiary">
              {post.updated ? 'Updated' : 'Posted'} {/^\d/.test(when) ? `${when} ago` : when}
            </p>
          </div>
          {post.caption ? <Caption username={post.author.username} text={post.caption} folded={false} /> : null}
        </div>

        <div className="grid gap-3 border-t border-bolt-elements-borderColor bg-bolt-elements-background-depth-1/60 px-4 py-3">
          {previewThreads.length > 0 ? (
            <ul className="grid gap-2 text-sm" aria-label="Recent comments">
              {previewThreads.map((thread) => (
                <li key={thread.id} className="flex items-baseline justify-between gap-2">
                  <p className="min-w-0 truncate text-content-primary">
                    <PersonLink
                      username={thread.first.author.username ?? ''}
                      className="mr-1.5 font-semibold text-content-primary no-underline hover:underline"
                    >
                      {thread.first.author.username ?? thread.first.author.name}
                    </PersonLink>
                    <span className="text-content-secondary">{thread.first.body}</span>
                  </p>
                  <button
                    type="button"
                    className="shrink-0 text-xs text-content-tertiary hover:underline"
                    onClick={onOpenComments}
                  >
                    #{thread.number}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {totalThreads > previewThreads.length ? (
            <button
              type="button"
              className="w-fit text-xs font-medium text-content-secondary hover:underline"
              onClick={onOpenComments}
            >
              View all {totalThreads} comments
            </button>
          ) : null}
          <CommentForm state={comments} inputRef={inlineCommentBox} />
        </div>
      </article>
    </div>
  );
}

function UnpublishedOverview({
  projectName,
  fullName,
  projectId,
  siteUrl,
  onOpenCode,
  onOpenVersions,
  onOpenInAi,
}: {
  projectName: string;
  fullName: string | null;
  projectId: string;
  siteUrl: string | null;
  onOpenCode: () => void;
  onOpenVersions: () => void;
  onOpenInAi: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const projectRef = fullName ?? projectId;
  const prompt = openProjectInAiPrompt(projectRef);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      lazyToast.success('Copied prompt for your AI.');
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      lazyToast.error('Could not copy to clipboard.');
    }
  };

  return (
    <div className="showcase-card grid gap-4 p-6 text-sm">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold text-content-primary">{projectName}</h2>
        <p className="text-content-secondary">
          {siteUrl
            ? 'This app is live, though it is not posted publicly yet.'
            : 'Paste this prompt into your AI to work on this app and publish it live to your Cloudflare account.'}
        </p>
      </div>
      <div className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 text-xs leading-relaxed text-content-primary select-all">
        {prompt}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="primary"
          icon={copied ? <CheckIcon /> : <CopyIcon />}
          onClick={() => void copyPrompt()}
        >
          {copied ? 'Copied prompt' : 'Copy prompt for AI'}
        </Button>
        <Button size="xs" variant="neutral" onClick={onOpenInAi}>
          Open in local AI / Git
        </Button>
        <Button size="xs" variant="neutral" onClick={onOpenCode}>
          Browse code
        </Button>
        <Button size="xs" variant="neutral" onClick={onOpenVersions}>
          View versions
        </Button>
      </div>
    </div>
  );
}

/** Whether the page runs in the browser: false while it is drawn on the server and hydrated, true from then on. */
const noChanges = () => () => undefined;

/**
 * The app itself, running, where the post's picture would be: anyone can use it right here. The picture shows until
 * it has loaded, and stays when the app doesn't let other sites show it (then its maker gets a 1-click AI fix prompt).
 * A post with a clip can switch to it.
 */
function PostApp({ post, fullName }: { post: PostView; fullName: string | null }) {
  const { manages } = useShowcaseViewer();
  const [clip, setClip] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const mounted = useSyncExternalStore(
    noChanges,
    () => true,
    () => false,
  );
  const live = post.siteFrameable && !clip;

  const copyEmbedFix = () => {
    const prompt = allowEmbedPrompt(fullName ?? post.projectId, window.location.origin);
    void navigator.clipboard
      .writeText(prompt)
      .then(() => lazyToast.success('Copied prompt for your AI.'))
      .catch(() => lazyToast.error('Could not copy to clipboard.'));
  };

  return (
    <div
      className={classNames(
        'relative w-full',
        post.siteFrameable ? 'h-[min(72dvh,680px)] min-h-[420px]' : 'aspect-[16/10] max-h-[680px]',
      )}
    >
      {live && mounted ? (
        <iframe
          src={post.siteUrl}
          title={`${post.title}, running`}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          allow="clipboard-write; fullscreen"
          onLoad={() => setLoaded(true)}
          className="size-full border-0 bg-white"
        />
      ) : null}
      {!live || !loaded ? (
        <div className={classNames('size-full', { 'pointer-events-none absolute inset-0': live })}>
          <PostMedia post={post} variant="page" priority />
        </div>
      ) : null}
      {post.siteFrameable && post.reel ? (
        <button
          type="button"
          onClick={() => setClip((current) => !current)}
          className="absolute bottom-3 right-3 rounded-full bg-black/65 px-3.5 py-1.5 text-sm font-semibold text-white shadow-lg ring-1 ring-white/25 backdrop-blur-sm hover:bg-black/75"
        >
          {clip ? 'Use the app' : 'Watch the clip'}
        </button>
      ) : null}
      {!post.siteFrameable && manages(post.id) ? (
        <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-black/75 px-3 py-2 text-xs text-white backdrop-blur-sm">
          <p className="min-w-0 flex-1">
            Visitors see a screenshot because this app blocks embedding. Allow{' '}
            <code className="font-mono">cloudchef.build</code> in <code className="font-mono">frame-ancestors</code> so
            people can try it live here.
          </p>
          <Button size="xs" variant="neutral" icon={<CopyIcon />} onClick={copyEmbedFix}>
            Copy AI prompt
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Follow beside the author's name, once the page knows who is looking: never on someone's own post. */
function FollowAuthor({ post }: { post: PostView }) {
  const { viewer } = useShowcaseViewer();
  return viewer ? <FollowButton person={post.author} size="xs" /> : null;
}

/**
 * An address with no public post: a private project's page, for someone signed in who may view it, else nothing here.
 * Asked once the browser knows who is looking.
 */
export function MemberPost({ owner, slug }: { owner: string; slug: string }) {
  const [found, setFound] = useState<Awaited<ReturnType<typeof loadPostAtAddress>> | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void loadPostAtAddress(owner, slug, controller.signal).then((answer) => {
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
          <a href="/explore">See what people made</a>
        </p>
      </ShowcaseNotice>
    );
  }
  return (
    <PostPage
      key={found.post?.id ?? found.project.id}
      post={found.post}
      project={{
        id: found.project.id,
        name: found.project.name,
        slug: found.project.slug,
        owner,
        isPublic: found.project.isPublic,
        siteUrl: found.project.siteUrl ?? null,
        canManage: found.project.canManage === true,
        canEdit: found.project.canEdit === true,
      }}
      isPrivate={!found.project.isPublic}
    />
  );
}
