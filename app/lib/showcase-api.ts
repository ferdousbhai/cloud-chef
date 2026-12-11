import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { getJson, postJson } from '~/lib/json-request';
import type {
  CloseReason,
  NotificationView,
  PostComment,
  PostThread,
  PostView,
  ReportReason,
  ShowcaseCursor,
} from '~/lib/showcase';

/** The browser's side of the showcase routes (app/server-handlers/showcase.ts). */

/**
 * A record from CloudChef's own showcase routes, told apart by its `key` field. The routes make these records
 * themselves (app/lib/cloudflare/data/posts.server.ts), so their other fields are taken as they come.
 */
function recordWith(key: string) {
  return z.looseObject({ [key]: z.string() });
}

const viewerSchema = z.union([
  z.object({ signedIn: z.literal(false) }),
  z.object({
    signedIn: z.literal(true),
    me: z.object({
      username: z.nullable(z.string()),
      name: z.string(),
      image: z.nullable(z.string()),
      hasSpace: z.boolean(),
    }),
    liked: z.array(z.string()),
    managed: z.array(z.string()),
    editable: z.optional(z.array(z.string())),
    following: z.nullable(z.boolean()),
    followsAnyone: z.boolean(),
    unread: z.number(),
  }),
]);

export type Viewer = z.infer<typeof viewerSchema>;

/**
 * What the person looking sees differently on a public page: null while it loads (the page shows as a visitor sees
 * it meanwhile), then whether they're signed in, which posts they liked and manage, whether they follow the
 * page's person, and whether they follow anyone. `refresh` reads it again, after signing in elsewhere or a change.
 */
export function useViewer(postIds: readonly string[], person?: string) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${postIds.join(',')}|${person ?? ''}`;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ posts: key.split('|')[0]! });
    if (person) {
      query.set('person', person);
    }
    getJson(`/api/showcase/viewer?${query}`, viewerSchema, undefined, controller.signal)
      .then(setViewer)
      .catch(() => {
        if (!controller.signal.aborted) {
          setViewer({ signedIn: false });
        }
      });
    return () => controller.abort();
  }, [key, person, attempt]);
  return { viewer, refresh: () => setAttempt((count) => count + 1) };
}

const postsPageSchema = z.object({
  posts: z.array(z.custom<PostView>((value) => recordWith('id').safeParse(value).success)),
  next: z.nullable(z.object({ shownAt: z.number(), id: z.string() })),
});

function cursorQuery(cursor: ShowcaseCursor | null): string {
  return cursor ? `before=${cursor.shownAt}&beforeId=${encodeURIComponent(cursor.id)}` : '';
}

/** A page of Explore: everyone's posts or followed people's posts, with optional text query and `#hashtag` filter. */
export function loadExplorePage(
  cursor: ShowcaseCursor | null,
  following = false,
  signal?: AbortSignal,
  filter?: { query?: string; tag?: string | null },
) {
  const params = new URLSearchParams();
  if (following) {
    params.set('following', '1');
  }
  if (cursor) {
    params.set('before', String(cursor.shownAt));
    params.set('beforeId', cursor.id);
  }
  if (filter?.query?.trim()) {
    params.set('q', filter.query.trim());
  }
  if (filter?.tag) {
    params.set('tag', filter.tag);
  }
  return getJson(`/api/showcase/explore?${params.toString()}`, postsPageSchema, undefined, signal);
}

export function loadPersonPage(username: string, cursor: ShowcaseCursor | null) {
  return getJson(
    `/api/showcase/person?username=${encodeURIComponent(username)}&${cursorQuery(cursor)}`,
    postsPageSchema,
  );
}

export async function setFollowing(username: string, follow: boolean) {
  return postJson(
    '/api/showcase/follow',
    { username, follow },
    z.object({ following: z.boolean(), followers: z.number() }),
  );
}

export async function setLiked(postId: string, like: boolean) {
  return postJson('/api/showcase/like', { postId, like }, z.object({ liked: z.boolean(), likeCount: z.number() }));
}

const commentSchema = z.custom<PostComment>((value) => recordWith('id').safeParse(value).success);

const threadSchema = z.custom<PostThread>((value) => recordWith('id').safeParse(value).success);

export function loadThreads(postId: string, signal?: AbortSignal) {
  return getJson(
    `/api/showcase/threads?postId=${encodeURIComponent(postId)}`,
    z.object({ threads: z.array(threadSchema), open: z.number() }),
    undefined,
    signal,
  );
}

export async function loadReplies(threadId: string): Promise<PostComment[]> {
  return (
    await getJson(
      `/api/showcase/threads/replies?threadId=${encodeURIComponent(threadId)}`,
      z.object({ replies: z.array(commentSchema) }),
    )
  ).replies;
}

/** Starts a thread on a post, or a suggestion from the viewer's copy `suggestFrom`. */
export async function startThread(postId: string, body: string, suggestFrom?: string): Promise<{ thread: PostThread }> {
  return postJson(
    '/api/showcase/comments/add',
    suggestFrom ? { postId, body, suggestFrom } : { postId, body },
    z.object({ thread: threadSchema }),
  );
}

export async function addReply(threadId: string, body: string): Promise<{ comment: PostComment }> {
  return postJson('/api/showcase/comments/add', { threadId, body }, z.object({ comment: commentSchema }));
}

export type ThreadChange =
  | { action: 'close'; reason: CloseReason; sameAs?: number | null }
  | { action: 'reopen' }
  | { action: 'lock'; locked: boolean }
  | { action: 'pin'; pinned: boolean };

export async function changeThread(threadId: string, change: ThreadChange): Promise<PostThread> {
  return (await postJson('/api/showcase/threads/state', { threadId, ...change }, z.object({ thread: threadSchema })))
    .thread;
}

const offeredChangeSchema = z.object({
  /** Whether Accept can bring it in as it is. */
  acceptable: z.boolean(),
  changed: z.array(z.object({ path: z.string(), change: z.enum(['added', 'changed', 'removed']) })),
  /** What accepting does, or why it can't be accepted now. */
  note: z.string(),
});
export type OfferedChange = z.infer<typeof offeredChangeSchema>;

/** Looks at the change a thread offers, as someone who can edit the project: this also has its preview built. */
export async function loadOfferedChange(threadId: string): Promise<OfferedChange> {
  return postJson('/api/showcase/threads/change', { threadId }, offeredChangeSchema);
}

/** Accepts the change a thread offers: it goes into the project and is published. */
export async function acceptOfferedChange(threadId: string): Promise<PostThread> {
  return (await postJson('/api/showcase/threads/accept', { threadId }, z.object({ thread: threadSchema }))).thread;
}

export async function setThreadFollowing(threadId: string, follow: boolean): Promise<void> {
  await postJson('/api/showcase/threads/state', { threadId, action: 'follow', follow }, z.unknown());
}

const copySchema = z.object({
  name: z.string(),
  path: z.string(),
  author: z.object({ username: z.string(), name: z.string(), image: z.nullable(z.string()) }),
});
export type CopyOfPost = z.infer<typeof copySchema>;

/** A post's public copies, and the viewer's own they could suggest a change from. */
export function loadCopies(postId: string) {
  return getJson(
    `/api/showcase/post-copies?postId=${encodeURIComponent(postId)}`,
    z.object({ copies: z.array(copySchema), own: z.array(z.object({ id: z.string(), name: z.string() })) }),
  );
}

export async function deleteComment(commentId: string): Promise<void> {
  await postJson('/api/showcase/comments/delete', { commentId }, z.unknown());
}

export async function reportPost(args: {
  postId: string;
  commentId: string | null;
  reason: ReportReason;
  note: string;
}): Promise<void> {
  await postJson('/api/showcase/report', args, z.unknown(), 'The report could not be sent. Try again.');
}

export async function setCaption(postId: string, caption: string): Promise<string | null> {
  return (
    await postJson('/api/showcase/posts/caption', { postId, caption }, z.object({ caption: z.nullable(z.string()) }))
  ).caption;
}

export async function setPostShown(postId: string, shown: boolean): Promise<void> {
  await postJson('/api/showcase/posts/shown', { postId, shown }, z.unknown());
}

export async function deletePost(postId: string): Promise<void> {
  await postJson('/api/showcase/posts/delete', { postId }, z.unknown());
}

/** "Remove clip": the post keeps its screenshot. */
export async function removeReel(postId: string): Promise<void> {
  await postJson('/api/showcase/posts/clip/remove', { postId }, z.unknown());
}

export async function setBio(bio: string): Promise<string | null> {
  return (await postJson('/api/showcase/profile', { bio }, z.object({ bio: z.nullable(z.string()) }))).bio;
}

const notificationSchema = z.custom<NotificationView>((value) => recordWith('kind').safeParse(value).success);

export async function loadNotifications(signal?: AbortSignal): Promise<NotificationView[]> {
  return (
    await getJson(
      '/api/showcase/notifications',
      z.object({ notifications: z.array(notificationSchema) }),
      undefined,
      signal,
    )
  ).notifications;
}

export async function markNotificationsRead(): Promise<void> {
  await postJson('/api/showcase/notifications/read', {}, z.unknown());
}

/** The unread count for the avatar's dot, read when the header mounts. */
export function useUnreadNotifications(signedIn: boolean): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    const controller = new AbortController();
    getJson('/api/showcase/viewer?posts=', viewerSchema, undefined, controller.signal)
      .then((viewer) => setUnread(viewer.signedIn ? viewer.unread : 0))
      .catch(() => undefined);
    return () => controller.abort();
  }, [signedIn]);
  return unread;
}

const managedPostSchema = z.custom<PostView & { status: string; hiddenReason: string | null; projectPublic: boolean }>(
  (value) => recordWith('status').safeParse(value).success,
);

export async function loadHiddenPosts(signal?: AbortSignal) {
  return (
    await getJson('/api/showcase/posts/hidden', z.object({ posts: z.array(managedPostSchema) }), undefined, signal)
  ).posts;
}

export async function waitForCopy(projectId: string, name: string): Promise<void> {
  await postJson('/api/showcase/copies/wait', { projectId, name }, z.unknown());
}

export async function loadWaitingCopies(signal?: AbortSignal) {
  return (
    await getJson(
      '/api/showcase/copies',
      z.object({ copies: z.array(z.object({ projectId: z.string(), name: z.string(), sourceName: z.string() })) }),
      undefined,
      signal,
    )
  ).copies;
}

export async function makeWaitingCopy(projectId: string) {
  return postJson(
    '/api/showcase/copies/make',
    { projectId },
    z.object({ projectId: z.string(), fullName: z.nullable(z.string()) }),
  );
}

export async function forgetWaitingCopy(projectId: string): Promise<void> {
  await postJson('/api/showcase/copies/forget', { projectId }, z.unknown());
}

/** How many open comment threads each project's post has, by project id. */
export async function loadOpenThreads(projectIds: readonly string[], signal?: AbortSignal) {
  if (projectIds.length === 0) {
    return {};
  }
  return (
    await getJson(
      `/api/showcase/open-threads?projectIds=${encodeURIComponent(projectIds.join(','))}`,
      z.object({ open: z.record(z.string(), z.number()) }),
      undefined,
      signal,
    )
  ).open;
}

const postAtAddressSchema = z.object({
  post: z.nullable(z.custom<PostView>((value) => recordWith('id').safeParse(value).success)),
  project: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    isPublic: z.boolean(),
    siteUrl: z.optional(z.nullable(z.string())),
    canManage: z.optional(z.boolean()),
    canEdit: z.optional(z.boolean()),
  }),
});

/** The post at `/<owner>/<slug>` as the signed-in person sees it (a private project's when they may view it), or null. */
export async function loadPostAtAddress(owner: string, slug: string, signal?: AbortSignal) {
  try {
    return await getJson(
      `/api/showcase/post?owner=${encodeURIComponent(owner)}&slug=${encodeURIComponent(slug)}`,
      postAtAddressSchema,
      undefined,
      signal,
    );
  } catch {
    return null;
  }
}
