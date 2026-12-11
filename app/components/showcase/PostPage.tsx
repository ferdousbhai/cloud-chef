import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChatBubbleIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeOpenIcon,
  GearIcon,
  LockClosedIcon,
  RocketIcon,
} from '@radix-ui/react-icons';
import { Button } from '@ui/Button';
import { Spinner } from '@ui/Spinner';
import { loadPostAtAddress } from '~/lib/showcase-api';
import { classNames } from '~/utils/classNames';
import type { PostView } from '~/lib/showcase';
import { timeAgo } from '~/lib/showcase';
import { Avatar } from './Avatar';
import { Caption } from './Caption';
import { CommentForm, ThreadList, useThreads } from './Comments';
import { FollowButton } from './FollowButton';
import { useCopyFromPost } from './CopyFromPost';
import { PostActions } from './PostActions';
import { PostMedia } from './PostMedia';
import { PostMenu } from './PostMenu';
import { PersonLink } from './ShowcaseLinks';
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
const getCloneDialog = createClientOnlyFn(() => LazyCloneDialog);
const getProjectCodeTab = createClientOnlyFn(() => LazyProjectCodeTab);
const getProjectDeploysTab = createClientOnlyFn(() => LazyProjectDeploysTab);
const getProjectSettingsTab = createClientOnlyFn(() => LazyProjectSettingsTab);

type ProjectTab = 'overview' | 'code' | 'deploys' | 'threads' | 'settings';

type ProjectPageMeta = {
  id: string;
  name: string;
  slug: string;
  owner: string;
  isPublic: boolean;
  siteUrl?: string | null;
  canManage?: boolean;
};

/**
 * A project's unified page at `/<owner>/<slug>`: Overview (live app / showcase), Code (file tree, viewer, commits,
 * ZIP), Deploys (production & preview builds, logs, retry), Threads (comment threads & offered changes), and
 * Settings (rename, visibility, sharing, delete).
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
    return 'overview';
  }
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'code' || param === 'deploys' || param === 'settings') {
    return param;
  }
  if ((param === 'threads' || window.location.hash === '#comments') && hasPost) {
    return 'threads';
  }
  return 'overview';
}

function ProjectPageContent({
  initialPost,
  initialProject,
}: {
  initialPost: PostView | null;
  initialProject: ProjectPageMeta;
}) {
  const { viewer, manages } = useShowcaseViewer();
  const [post, setPost] = useState<PostView | null>(initialPost);
  const [isPublic, setIsPublic] = useState(initialProject.isPublic);
  const [canManageFromAddress, setCanManageFromAddress] = useState(initialProject.canManage === true);
  const [gone, setGone] = useState(false);
  const [tab, setTab] = useState<ProjectTab>(() => readInitialTab(initialPost !== null));
  const [showClone, setShowClone] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const commentBox = useRef<HTMLTextAreaElement>(null);

  const owner = post?.author.username ?? initialProject.owner;
  const projectName = post?.title ?? initialProject.name;
  const fullName = owner && initialProject.slug ? `${owner}/${initialProject.slug}` : null;
  const path = post?.path ?? (fullName ? `/${fullName}` : '/');
  const siteUrl = post?.siteUrl ?? initialProject.siteUrl ?? null;

  // When a public project has no post yet, ask /api/showcase/post once signed in to learn if the viewer manages it.
  useEffect(() => {
    if (post !== null || initialProject.canManage !== undefined || !viewer?.signedIn) {
      return undefined;
    }
    const controller = new AbortController();
    void loadPostAtAddress(owner, initialProject.slug, controller.signal).then((answer) => {
      if (!controller.signal.aborted && answer?.project.canManage) {
        setCanManageFromAddress(true);
      }
    });
    return () => controller.abort();
  }, [post, initialProject.canManage, initialProject.slug, owner, viewer?.signedIn]);

  const canManage = (post ? manages(post.id) : false) || canManageFromAddress;
  const effectiveTab: ProjectTab =
    tab === 'settings' && !canManage ? 'overview' : tab === 'threads' && !post ? 'overview' : tab;

  const selectTab = (next: ProjectTab) => {
    setTab(next);
    if ('window' in globalThis) {
      const url = new URL(window.location.href);
      if (next === 'overview') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', next);
      }
      url.hash = '';
      window.history.replaceState(null, '', url.toString());
    }
  };

  const copy = useCopyFromPost({ id: initialProject.id, name: projectName, path });
  const CloneDialog = showClone ? getCloneDialog() : undefined;
  const ProjectCodeTab = effectiveTab === 'code' ? getProjectCodeTab() : undefined;
  const ProjectDeploysTab = effectiveTab === 'deploys' ? getProjectDeploysTab() : undefined;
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
                <span className="inline-flex items-center gap-1 rounded-full border border-bolt-elements-borderColor px-2 py-0.5 text-[11px] font-medium text-content-secondary">
                  <LockClosedIcon className="size-3" aria-hidden />
                  Private
                </span>
              ) : null}
            </div>
            {post ? (
              <div className="mt-0.5 flex items-center gap-2 text-xs text-content-secondary">
                <span>{post.author.name}</span>
                <FollowAuthor post={post} />
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
          <Button size="xs" variant="neutral" onClick={() => setShowClone(true)}>
            Clone
          </Button>
          {isPublic || canManage ? (
            <Button size="xs" variant="neutral" icon={<CopyIcon />} onClick={copy.start}>
              Make a copy
            </Button>
          ) : null}
          {post ? (
            <PostMenu
              post={post}
              onCaption={(caption) => setPost((current) => (current ? { ...current, caption } : current))}
              onGone={() => setGone(true)}
              onReelRemoved={() => setPost((current) => (current ? { ...current, reel: null } : current))}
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
          active={effectiveTab === 'overview'}
          icon={<EyeOpenIcon className="size-3.5" aria-hidden />}
          label="Overview"
          onClick={() => selectTab('overview')}
        />
        <TabButton
          active={effectiveTab === 'code'}
          icon={<CodeIcon className="size-3.5" aria-hidden />}
          label="Code"
          onClick={() => selectTab('code')}
        />
        <TabButton
          active={effectiveTab === 'deploys'}
          icon={<RocketIcon className="size-3.5" aria-hidden />}
          label="Deploys"
          onClick={() => selectTab('deploys')}
        />
        {post ? (
          <TabButton
            active={effectiveTab === 'threads'}
            icon={<ChatBubbleIcon className="size-3.5" aria-hidden />}
            label="Threads"
            count={post.commentCount > 0 ? post.commentCount : undefined}
            onClick={() => selectTab('threads')}
          />
        ) : null}
        {canManage ? (
          <TabButton
            active={effectiveTab === 'settings'}
            icon={<GearIcon className="size-3.5" aria-hidden />}
            label="Settings"
            onClick={() => selectTab('settings')}
          />
        ) : null}
      </nav>

      {effectiveTab === 'overview' ? (
        post ? (
          <PostOverviewSection
            post={post}
            isPrivate={!isPublic}
            onOpenThreads={() => {
              selectTab('threads');
              window.setTimeout(() => commentBox.current?.focus(), 0);
            }}
            onCopy={copy.start}
            onCopies={() => setShowCopies(true)}
          />
        ) : (
          <UnpublishedOverview
            projectName={projectName}
            fullName={fullName}
            projectId={initialProject.id}
            siteUrl={siteUrl}
            onOpenCode={() => selectTab('code')}
            onOpenDeploys={() => selectTab('deploys')}
            onClone={() => setShowClone(true)}
          />
        )
      ) : null}

      {effectiveTab === 'code' ? (
        ProjectCodeTab ? (
          <Suspense fallback={<TabLoading label="Loading code…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectCodeTab
              projectId={initialProject.id}
              projectName={projectName}
              fullName={fullName}
              onClone={() => setShowClone(true)}
            />
          </Suspense>
        ) : (
          <TabLoading label="Loading code…" />
        )
      ) : null}

      {effectiveTab === 'deploys' ? (
        ProjectDeploysTab ? (
          <Suspense fallback={<TabLoading label="Loading deployments…" />}>
            {/* oxlint-disable-next-line react/static-components */}
            <ProjectDeploysTab projectId={initialProject.id} projectName={projectName} />
          </Suspense>
        ) : (
          <TabLoading label="Loading deployments…" />
        )
      ) : null}

      {effectiveTab === 'threads' && post ? (
        <ProjectThreadsSection
          post={post}
          commentBox={commentBox}
          showCopies={showCopies}
          onCloseCopies={() => setShowCopies(false)}
          onOpenCopies={() => setShowCopies(true)}
          onCommentCountChange={(change) =>
            setPost((current) => (current ? { ...current, commentCount: current.commentCount + change } : current))
          }
        />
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
            onClose={() => setShowClone(false)}
          />
        </Suspense>
      ) : null}
      {showCopies && post && effectiveTab !== 'threads' ? (
        <Suspense fallback={null}>
          <CopiesDialog
            postId={post.id}
            title={post.title}
            onSuggested={() => {
              setShowCopies(false);
              selectTab('threads');
            }}
            onClose={() => setShowCopies(false)}
          />
        </Suspense>
      ) : null}
    </main>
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
  isPrivate,
  onOpenThreads,
  onCopy,
  onCopies,
}: {
  post: PostView;
  isPrivate: boolean;
  onOpenThreads: () => void;
  onCopy: () => void;
  onCopies: () => void;
}) {
  const when = timeAgo(post.shownAt);
  return (
    <article className="showcase-card overflow-hidden" aria-label={`${post.title}, by ${post.author.name}`}>
      <div className="flex items-center justify-center bg-[#0c0d12]">
        <PostApp post={post} />
      </div>
      <div className="grid gap-2 border-t border-bolt-elements-borderColor px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <PostActions post={post} onComment={onOpenThreads} onCopy={onCopy} onCopies={onCopies} />
          <p className="text-xs text-content-tertiary">
            {post.updated ? 'Updated' : 'Posted'} {/^\d/.test(when) ? `${when} ago` : when}
          </p>
        </div>
        {isPrivate ? (
          <p className="flex items-center gap-1.5 text-xs text-content-secondary">
            <LockClosedIcon aria-hidden />
            Private: only people with access to this project see this page.
          </p>
        ) : null}
        {post.caption ? <Caption username={post.author.username} text={post.caption} folded={false} /> : null}
      </div>
    </article>
  );
}

function UnpublishedOverview({
  projectName,
  fullName,
  projectId,
  siteUrl,
  onOpenCode,
  onOpenDeploys,
  onClone,
}: {
  projectName: string;
  fullName: string | null;
  projectId: string;
  siteUrl: string | null;
  onOpenCode: () => void;
  onOpenDeploys: () => void;
  onClone: () => void;
}) {
  return (
    <div className="showcase-card grid gap-4 p-6 text-sm">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold text-content-primary">{projectName}</h2>
        <p className="text-content-secondary">
          {siteUrl
            ? 'This project is live, though it is not posted on Showcase yet.'
            : 'Push a commit with cloudflare.config.ts to main to build and deploy it to your Cloudflare account.'}
        </p>
      </div>
      <div className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 font-mono text-xs text-content-primary">
        cloudchef repo clone {fullName ?? projectId}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="neutral" onClick={onClone}>
          Clone instructions
        </Button>
        <Button size="xs" variant="neutral" onClick={onOpenCode}>
          Browse code
        </Button>
        <Button size="xs" variant="neutral" onClick={onOpenDeploys}>
          View deploys
        </Button>
      </div>
    </div>
  );
}

function ProjectThreadsSection({
  post,
  commentBox,
  showCopies,
  onCloseCopies,
  onOpenCopies,
  onCommentCountChange,
}: {
  post: PostView;
  commentBox: React.RefObject<HTMLTextAreaElement | null>;
  showCopies: boolean;
  onCloseCopies: () => void;
  onOpenCopies: () => void;
  onCommentCountChange: (change: number) => void;
}) {
  const comments = useThreads(post.id, onCommentCountChange);
  return (
    <div id="comments" className="showcase-card grid gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bolt-elements-borderColor pb-3">
        <p className="text-sm font-semibold text-content-primary">
          {comments.open > 0 ? `${comments.open} open` : 'Threads'}
        </p>
        <Button size="xs" variant="neutral" onClick={onOpenCopies}>
          Copies & suggestions
        </Button>
      </div>
      <ThreadList state={comments} onReply={() => commentBox.current?.focus()} />
      <div className="border-t border-bolt-elements-borderColor pt-3">
        <CommentForm state={comments} inputRef={commentBox} />
      </div>
      {showCopies ? (
        <Suspense fallback={null}>
          <CopiesDialog
            postId={post.id}
            title={post.title}
            onSuggested={(thread) => {
              onCloseCopies();
              comments.prepend(thread);
            }}
            onClose={onCloseCopies}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

/** Whether the page runs in the browser: false while it is drawn on the server and hydrated, true from then on. */
const noChanges = () => () => undefined;

/**
 * The app itself, running, where the post's picture would be: anyone can use it right here. The picture shows until
 * it has loaded, and stays when the app doesn't let other sites show it (then its maker is told how to allow it). A
 * post with a clip can switch to it.
 */
function PostApp({ post }: { post: PostView }) {
  const { manages } = useShowcaseViewer();
  const [clip, setClip] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const mounted = useSyncExternalStore(
    noChanges,
    () => true,
    () => false,
  );
  const live = post.siteFrameable && !clip;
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
        <p className="absolute inset-x-3 bottom-3 rounded-md bg-black/70 px-3 py-2 text-xs text-white backdrop-blur-sm">
          Your app doesn’t let other sites show it in a frame, so people see this picture. Allow{' '}
          <code className="font-mono">cloudchef.build</code> in its <code className="font-mono">frame-ancestors</code>{' '}
          header and push an update to embed the live app here.
        </p>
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
      }}
      isPrivate={!found.project.isPublic}
    />
  );
}
