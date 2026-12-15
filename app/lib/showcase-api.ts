import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { getJson, postJson } from '~/lib/json-request';
import {
  appendThreadCursorParams,
  type CloseReason,
  type ExploreSort,
  type NotificationView,
  type PostComment,
  type PostThread,
  type PublicProjectView,
  type ReportReason,
  type ShowcaseCursor,
  type ThreadCursor,
} from '~/lib/showcase';

/** The browser's side of the profile, project-page, comment-thread, notification, and report routes. */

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
    managed: z.array(z.string()),
    editable: z.array(z.string()),
    liked: z.catch(z.optional(z.array(z.string())), []),
    following: z.catch(z.optional(z.array(z.string())), []),
    unread: z.number(),
  }),
]);

export type Viewer = z.infer<typeof viewerSchema>;

/** What the signed-in viewer can manage/edit/liked/followed on the current page, plus unread notifications. */
export function useViewer(projectIds: readonly string[], profileUsernames: readonly string[] = []) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const projectKey = projectIds.join(',');
  const profileKey = profileUsernames.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ projects: projectKey });
    if (profileKey) {
      query.set('profiles', profileKey);
    }
    getJson(`/api/showcase/viewer?${query}`, viewerSchema, undefined, controller.signal)
      .then(setViewer)
      .catch(() => {
        if (!controller.signal.aborted) {
          setViewer({ signedIn: false });
        }
      });
    return () => controller.abort();
  }, [projectKey, profileKey, attempt]);
  return { viewer, refresh: () => setAttempt((count) => count + 1) };
}

const projectsPageSchema = z.object({
  projects: z.array(z.custom<PublicProjectView>((value) => recordWith('id').safeParse(value).success)),
  next: z.nullable(z.object({ updatedAt: z.number(), id: z.string(), score: z.optional(z.number()) })),
});

function cursorQuery(cursor: ShowcaseCursor | null): string {
  if (!cursor) {
    return '';
  }
  const params = new URLSearchParams({ before: String(cursor.updatedAt), beforeId: cursor.id });
  if (cursor.score !== undefined) {
    params.set('beforeScore', String(cursor.score));
  }
  return params.toString();
}

export function loadPersonProjects(
  username: string,
  cursor: ShowcaseCursor | null,
  options?: { includePrivate?: boolean; signal?: AbortSignal },
) {
  const tail = cursorQuery(cursor);
  const extra = options?.includePrivate ? '&includePrivate=1' : '';
  return getJson(
    `/api/showcase/person?username=${encodeURIComponent(username)}${extra}${tail ? `&${tail}` : ''}`,
    projectsPageSchema,
    undefined,
    options?.signal,
  );
}

export function loadExploreProjects(
  sort: ExploreSort,
  cursor: ShowcaseCursor | null,
  signal?: AbortSignal,
  query?: string,
) {
  const tail = cursorQuery(cursor);
  const trimmed = query?.trim();
  const qPart = trimmed ? `&q=${encodeURIComponent(trimmed)}` : '';
  return getJson(
    `/api/showcase/explore?sort=${encodeURIComponent(sort)}${qPart}${tail ? `&${tail}` : ''}`,
    projectsPageSchema,
    undefined,
    signal,
  );
}

export function toggleProjectLike(projectId: string): Promise<{ liked: boolean; likeCount: number }> {
  return postJson(
    '/api/showcase/like',
    { projectId },
    z.object({ liked: z.boolean(), likeCount: z.number() }),
    'Could not update like.',
  );
}

export function toggleFollowUser(username: string): Promise<{ following: boolean; followers: number }> {
  return postJson(
    '/api/showcase/follow',
    { username },
    z.object({ following: z.boolean(), followers: z.number() }),
    'Could not update follow.',
  );
}

const commentSchema = z.custom<PostComment>((value) => recordWith('id').safeParse(value).success);
const threadSchema = z.custom<PostThread>((value) => recordWith('id').safeParse(value).success);
const threadCursorSchema = z.object({
  pinnedAt: z.nullable(z.number()),
  state: z.enum(['open', 'on_its_way', 'closed']),
  activeAt: z.number(),
  number: z.number(),
});

export function loadProjectThreads(projectId: string, signal?: AbortSignal, cursor?: ThreadCursor | null) {
  const params = new URLSearchParams({ projectId });
  if (cursor) {
    appendThreadCursorParams(params, cursor);
  }
  return getJson(
    `/api/showcase/threads?${params}`,
    z.object({
      postId: z.nullable(z.string()),
      threads: z.array(threadSchema),
      open: z.number(),
      next: z.optional(z.nullable(threadCursorSchema)),
    }),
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

/** Starts a comment thread on any accessible project. */
export async function startProjectThread(
  projectId: string,
  body: string,
  suggestFrom?: string,
): Promise<{ postId: string; thread: PostThread }> {
  return postJson(
    '/api/showcase/comments/add',
    suggestFrom ? { projectId, body, suggestFrom } : { projectId, body },
    z.object({ postId: z.string(), thread: threadSchema }),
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

export async function setThreadFollowing(threadId: string, follow: boolean): Promise<void> {
  await postJson('/api/showcase/threads/state', { threadId, action: 'follow', follow }, z.unknown());
}

const copySchema = z.object({
  name: z.string(),
  path: z.string(),
  author: z.object({ username: z.string(), name: z.string(), image: z.nullable(z.string()) }),
});
export type CopyOfPost = z.infer<typeof copySchema>;

/** A project's public remixes, and the viewer's own remixes. */
export function loadCopies(projectId: string) {
  return getJson(
    `/api/showcase/post-copies?projectId=${encodeURIComponent(projectId)}`,
    z.object({ copies: z.array(copySchema), own: z.array(z.object({ id: z.string(), name: z.string() })) }),
  );
}

export async function deleteComment(commentId: string): Promise<void> {
  await postJson('/api/showcase/comments/delete', { commentId }, z.unknown());
}

export async function reportProject(args: {
  projectId: string;
  commentId: string | null;
  reason: ReportReason;
  note: string;
}): Promise<void> {
  await postJson('/api/showcase/report', args, z.unknown(), 'The report could not be sent. Try again.');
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
    getJson('/api/showcase/viewer?projects=', viewerSchema, undefined, controller.signal)
      .then((viewer) => setUnread(viewer.signedIn ? viewer.unread : 0))
      .catch(() => undefined);
    return () => controller.abort();
  }, [signedIn]);
  return unread;
}

const projectAtAddressSchema = z.object({
  project: z.custom<PublicProjectView>((value) => recordWith('id').safeParse(value).success),
  canManage: z.boolean(),
  canEdit: z.boolean(),
});

/** The project at `/<owner>/<slug>` as the signed-in person sees it (including private projects they have access to). */
export async function loadProjectAtAddress(owner: string, slug: string, signal?: AbortSignal) {
  try {
    return await getJson(
      `/api/showcase/post?owner=${encodeURIComponent(owner)}&slug=${encodeURIComponent(slug)}`,
      projectAtAddressSchema,
      undefined,
      signal,
    );
  } catch {
    return null;
  }
}
