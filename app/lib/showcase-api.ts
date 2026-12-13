import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { getJson, postJson } from '~/lib/json-request';
import type {
  CloseReason,
  NotificationView,
  PostComment,
  PostThread,
  PublicProjectView,
  ReportReason,
  ShowcaseCursor,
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
    unread: z.number(),
  }),
]);

export type Viewer = z.infer<typeof viewerSchema>;

/** What the signed-in viewer can manage/edit on the current page, plus unread notifications. */
export function useViewer(projectIds: readonly string[]) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = projectIds.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ projects: key });
    getJson(`/api/showcase/viewer?${query}`, viewerSchema, undefined, controller.signal)
      .then(setViewer)
      .catch(() => {
        if (!controller.signal.aborted) {
          setViewer({ signedIn: false });
        }
      });
    return () => controller.abort();
  }, [key, attempt]);
  return { viewer, refresh: () => setAttempt((count) => count + 1) };
}

const projectsPageSchema = z.object({
  projects: z.array(z.custom<PublicProjectView>((value) => recordWith('id').safeParse(value).success)),
  next: z.nullable(z.object({ updatedAt: z.number(), id: z.string() })),
});

function cursorQuery(cursor: ShowcaseCursor | null): string {
  return cursor ? `before=${cursor.updatedAt}&beforeId=${encodeURIComponent(cursor.id)}` : '';
}

export function loadPersonProjects(username: string, cursor: ShowcaseCursor | null) {
  return getJson(
    `/api/showcase/person?username=${encodeURIComponent(username)}&${cursorQuery(cursor)}`,
    projectsPageSchema,
  );
}

const commentSchema = z.custom<PostComment>((value) => recordWith('id').safeParse(value).success);
const threadSchema = z.custom<PostThread>((value) => recordWith('id').safeParse(value).success);

export function loadProjectThreads(projectId: string, signal?: AbortSignal) {
  return getJson(
    `/api/showcase/threads?projectId=${encodeURIComponent(projectId)}`,
    z.object({ postId: z.nullable(z.string()), threads: z.array(threadSchema), open: z.number() }),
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
