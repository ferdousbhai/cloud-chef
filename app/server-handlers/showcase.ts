import * as z from 'zod/mini';
import { findAccessibleProject, requireManagedProject } from '~/lib/cloudflare/data/org-projects.server';
import { getAuthSession, type CloudflareAuthSession } from '~/lib/.server/auth';
import { readOnlyDb } from '~/lib/.server/d1-read';
import { readJsonRequest } from '~/lib/.server/request-guards';
import { publicOrigin } from '~/lib/.server/public-origin';
import { sha256Hex } from '~/lib/hex-digest';
import {
  addPendingCopy,
  decideReports,
  ensureProjectThreadAnchor,
  fileReport,
  findProjectByAddress,
  listExploreProjects,
  listNotifications,
  listOpenReports,
  listPendingCopies,
  listPersonProjects,
  markNotificationsRead,
  readShowcaseViewer,
  removePendingCopy,
  setBio,
  ShowcaseError,
  toggleFollowUser,
  toggleProjectLike,
  unpausePerson,
} from '~/lib/cloudflare/data/posts.server';
import {
  addReply,
  closeThread,
  deleteComment,
  listCopies,
  listOwnSuggestableCopies,
  listReplies,
  listThreads,
  listThreadsByProject,
  reopenThread,
  setThreadFollowing,
  setThreadLocked,
  setThreadPinned,
  startThread,
  startThreadOnProject,
} from '~/lib/cloudflare/data/post-threads.server';
import { BIO_MAX, COMMENT_MAX, parseThreadCursorParams, REPORT_REASONS, type ShowcaseCursor } from '~/lib/showcase';
import { SENDER } from '~/lib/.server/email-sender';
import { copyProjectFor } from './command-line';
import { answeringOrganizationErrors } from './signed-in';

/**
 * Profile, project-page, comment-thread, notification, pending-remix, and moderation routes.
 */

type Handler = (args: { request: Request; env: Env }) => Promise<Response>;

const ID = z.uuid();
const USERNAME = z.string().check(z.regex(/^[a-z0-9-]{1,39}$/));

function json<Answer>(body: Answer, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function answering(run: () => Promise<Response>): Promise<Response> {
  try {
    return await answeringOrganizationErrors(run);
  } catch (error) {
    if (error instanceof ShowcaseError) {
      return json({ error: error.message }, error.status);
    }
    throw error;
  }
}

function sameOrigin(request: Request): boolean {
  return request.headers.get('origin') === new URL(request.url).origin;
}

function signedInShowcase(
  request: Request,
  env: Env,
  handler: (args: { session: CloudflareAuthSession }) => Promise<Response>,
): Promise<Response> {
  return answering(async () => {
    if (request.method !== 'GET' && !sameOrigin(request)) {
      return json({ error: 'Invalid request origin.' }, 403);
    }
    const session = await getAuthSession(env, request);
    if (!session) {
      return json({ error: 'Sign in first.' }, 401);
    }
    if (request.method !== 'GET') {
      const { success } = await env.SHOWCASE_ACTION_RATE_LIMITER.limit({ key: `showcase:${session.user.id}` });
      if (!success) {
        return json({ error: 'That’s a lot at once. Wait a minute and try again.' }, 429);
      }
    }
    return handler({ session });
  });
}

function cursorFrom(url: URL): ShowcaseCursor | null {
  const updatedAt = Number(url.searchParams.get('before'));
  const id = url.searchParams.get('beforeId');
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0 || !id || !ID.safeParse(id).success) {
    return null;
  }
  const cursor: ShowcaseCursor = { updatedAt, id };
  const rawScore = url.searchParams.get('beforeScore');
  if (rawScore !== null && rawScore !== '') {
    const score = Number(rawScore);
    if (Number.isSafeInteger(score) && score >= 0) {
      cursor.score = score;
    }
  }
  return cursor;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------

/** `GET /api/showcase/viewer?projects=<ids>&profiles=<usernames>`: signed-in viewer identity, permissions, likes, follows, and unread count. */
export const viewerAction: Handler = ({ request, env }) =>
  answering(async () => {
    const session = await getAuthSession(env, request);
    if (!session) {
      return json({ signedIn: false });
    }
    const url = new URL(request.url);
    const projectIds = (url.searchParams.get('projects') ?? '')
      .split(',')
      .filter((id) => ID.safeParse(id).success)
      .slice(0, 100);
    const profileUsernames = (url.searchParams.get('profiles') ?? '')
      .split(',')
      .filter((name) => USERNAME.safeParse(name).success)
      .slice(0, 20);
    const viewerState = await readShowcaseViewer(env.DB, {
      userId: session.user.id,
      projectIds,
      profileUsernames,
    });
    return json({
      signedIn: true,
      me: {
        username: session.user.username,
        name: session.user.name,
        image: session.user.image,
        hasSpace: session.contexts.some((option) => option.role === 'admin'),
      },
      managed: viewerState.managed,
      editable: viewerState.editable,
      liked: viewerState.liked,
      following: viewerState.following,
      unread: viewerState.unread,
    });
  });

const EXPLORE_SORT = z.enum(['latest', 'popular', 'following']);

/** `GET /api/showcase/explore?sort=latest|popular|following&q=&before=&beforeId=&beforeScore=`: live gallery feed. */
export const exploreProjectsAction: Handler = ({ request, env }) =>
  answering(async () => {
    const url = new URL(request.url);
    const parsedSort = EXPLORE_SORT.safeParse(url.searchParams.get('sort') ?? 'latest');
    const sort = parsedSort.success ? parsedSort.data : 'latest';
    const query = url.searchParams.get('q')?.trim().slice(0, 80) || null;
    const session = sort === 'following' ? await getAuthSession(env, request) : null;
    return json(
      await listExploreProjects(readOnlyDb(env.DB), {
        sort,
        viewerId: session?.user.id ?? null,
        query,
        cursor: cursorFrom(url),
      }),
    );
  });

const likeSchema = z.strictObject({ projectId: ID });

/** `POST /api/showcase/like`: toggles a heart on a public project. */
export const toggleLikeAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, likeSchema, 'Choose a project to like.');
    if ('response' in body) {
      return body.response;
    }
    return json(await toggleProjectLike(env.DB, { projectId: body.data.projectId, userId: session.user.id }));
  });

const followSchema = z.strictObject({ username: USERNAME });

/** `POST /api/showcase/follow`: toggles following a public creator by username. */
export const toggleFollowAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, followSchema, 'Choose a creator to follow.');
    if ('response' in body) {
      return body.response;
    }
    return json(await toggleFollowUser(env.DB, { followerId: session.user.id, targetUsername: body.data.username }));
  });

/** `GET /api/showcase/person?username=&before=&beforeId=`: a person's projects (includes private only for the owner). */
export const personPageAction: Handler = async ({ request, env }) => {
  const url = new URL(request.url);
  const username = USERNAME.safeParse(url.searchParams.get('username'));
  if (!username.success) {
    return json({ error: 'Name a person.' }, 400);
  }
  const includePrivate = url.searchParams.get('includePrivate') === '1';
  const session = includePrivate ? await getAuthSession(env, request) : null;
  const readDb = includePrivate ? env.DB : readOnlyDb(env.DB);
  return json(await listPersonProjects(readDb, username.data, cursorFrom(url), session?.user.id ?? null));
};

/** `GET /api/showcase/threads?projectId=<id>` (or legacy `postId=<id>`): a project's paginated comment threads. */
export const threadsAction: Handler = ({ request, env }) =>
  answering(async () => {
    const url = new URL(request.url);
    const session = await getAuthSession(env, request);
    const cursor = parseThreadCursorParams(url.searchParams);
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number.parseInt(limitRaw, 10) : undefined;
    const options = { cursor, limit };
    const projectId = ID.safeParse(url.searchParams.get('projectId'));
    if (projectId.success) {
      return json(await listThreadsByProject(env.DB, projectId.data, session?.user.id ?? null, options));
    }
    const postId = ID.safeParse(url.searchParams.get('postId'));
    if (postId.success) {
      return json({
        postId: postId.data,
        ...(await listThreads(env.DB, postId.data, session?.user.id ?? null, options)),
      });
    }
    return json({ error: 'Name a project.' }, 400);
  });

/**
 * `GET /api/showcase/post?owner=&slug=`: the project at `/<owner>/<slug>` as the signed-in person sees it (including
 * private projects they may view/edit), along with `canManage` and `canEdit`.
 */
export const postByAddressAction: Handler = ({ request, env }) =>
  answering(async () => {
    const url = new URL(request.url);
    const owner = USERNAME.safeParse(url.searchParams.get('owner'));
    const slug = z
      .string()
      .check(z.regex(/^[a-z0-9-]{1,64}$/))
      .safeParse(url.searchParams.get('slug'));
    if (!owner.success || !slug.success) {
      return json({ error: 'Name a project.' }, 400);
    }
    const session = await getAuthSession(env, request);
    const project = await findProjectByAddress(env.DB, owner.data, slug.data, session?.user.id ?? null);
    if (!project) {
      return json({ error: 'Not found.' }, 404);
    }
    const [canManage, accessible] = session
      ? await Promise.all([
          requireManagedProject(env.DB, session.user.id, project.id).then(
            () => true,
            () => false,
          ),
          findAccessibleProject(env.DB, project.id, session.user.id),
        ])
      : [false, null];
    const canEdit = canManage || accessible?.role === 'edit';
    return json({ project, canManage, canEdit });
  });

/** `GET /api/showcase/threads/replies?threadId=`: every reply in a thread. */
export const repliesAction: Handler = ({ request, env }) =>
  answering(async () => {
    const threadId = ID.safeParse(new URL(request.url).searchParams.get('threadId'));
    if (!threadId.success) {
      return json({ error: 'Name a thread.' }, 400);
    }
    return json({ replies: await listReplies(env.DB, threadId.data) });
  });

/** `GET /api/showcase/post-copies?projectId=`: a project's public remixes, and the signed-in person's own remixes. */
export const copiesAction: Handler = ({ request, env }) =>
  answering(async () => {
    const url = new URL(request.url);
    const projectId = ID.safeParse(url.searchParams.get('projectId'));
    if (!projectId.success) {
      return json({ error: 'Name a project.' }, 400);
    }
    const session = await getAuthSession(env, request);
    const [copies, own] = await Promise.all([
      listCopies(env.DB, projectId.data, session?.user.id ?? null),
      session ? listOwnSuggestableCopies(env.DB, { userId: session.user.id, projectId: projectId.data }) : [],
    ]);
    return json({ copies, own });
  });

// ---------------------------------------------------------------------------------------------------------------
// Comment threads
// ---------------------------------------------------------------------------------------------------------------

const commentSchema = z.union([
  z.strictObject({ projectId: ID, body: z.string().check(z.maxLength(COMMENT_MAX * 2)), suggestFrom: z.optional(ID) }),
  z.strictObject({ postId: ID, body: z.string().check(z.maxLength(COMMENT_MAX * 2)), suggestFrom: z.optional(ID) }),
  z.strictObject({ threadId: ID, body: z.string().check(z.maxLength(COMMENT_MAX * 2)) }),
]);

/** `POST /api/showcase/comments/add`: starts a thread on a project or replies in an existing thread. */
export const addCommentAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, commentSchema, 'Write a comment.', 8_192);
    if ('response' in body) {
      return body.response;
    }
    const userId = session.user.id;
    if ('threadId' in body.data) {
      const comment = await addReply(env.DB, { userId, threadId: body.data.threadId, body: body.data.body });
      return json({ comment }, 201);
    }
    if ('projectId' in body.data) {
      const created = await startThreadOnProject(env.DB, {
        userId,
        projectId: body.data.projectId,
        body: body.data.body,
        suggestFrom: body.data.suggestFrom,
      });
      return json(created, 201);
    }
    const thread = await startThread(env.DB, {
      userId,
      postId: body.data.postId,
      body: body.data.body,
      suggestFrom: body.data.suggestFrom,
    });
    return json({ postId: body.data.postId, thread }, 201);
  });

const threadStateSchema = z.discriminatedUnion('action', [
  z.strictObject({
    threadId: ID,
    action: z.literal('close'),
    reason: z.enum(['changed', 'not_planned', 'duplicate']),
    sameAs: z._default(z.nullable(z.int().check(z.positive())), null),
  }),
  z.strictObject({ threadId: ID, action: z.literal('reopen') }),
  z.strictObject({ threadId: ID, action: z.literal('lock'), locked: z.boolean() }),
  z.strictObject({ threadId: ID, action: z.literal('pin'), pinned: z.boolean() }),
  z.strictObject({ threadId: ID, action: z.literal('follow'), follow: z.boolean() }),
]);

/** `POST /api/showcase/threads/state`: close, open again, lock, pin, or follow a thread. */
export const threadStateAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, threadStateSchema, 'Name the thread and what to do.');
    if ('response' in body) {
      return body.response;
    }
    const userId = session.user.id;
    const change = body.data;
    switch (change.action) {
      case 'close':
        return json({ thread: await closeThread(env.DB, { userId, ...change }) });
      case 'reopen':
        return json({ thread: await reopenThread(env.DB, { userId, threadId: change.threadId }) });
      case 'lock':
        return json({ thread: await setThreadLocked(env.DB, { userId, ...change }) });
      case 'pin':
        return json({ thread: await setThreadPinned(env.DB, { userId, ...change }) });
      case 'follow':
        return json(await setThreadFollowing(env.DB, { userId, ...change }));
    }
  });

const commentIdSchema = z.strictObject({ commentId: ID });

/** `POST /api/showcase/comments/delete`: deletes a comment by its author or a project editor. */
export const deleteCommentAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, commentIdSchema, 'Name the comment.');
    if ('response' in body) {
      return body.response;
    }
    await deleteComment(env.DB, { userId: session.user.id, commentId: body.data.commentId });
    return json({ deleted: true });
  });

// ---------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------

const reportSchema = z.strictObject({
  projectId: z.optional(ID),
  postId: z.optional(ID),
  commentId: z._default(z.nullable(ID), null),
  reason: z.enum(REPORT_REASONS),
  note: z._default(z.string().check(z.trim(), z.maxLength(1000)), ''),
});

/** `POST /api/showcase/report`: files an abuse report on a public project or comment. */
export const reportAction: Handler = ({ request, env }) =>
  answering(async () => {
    if (!sameOrigin(request)) {
      return json({ error: 'Invalid request origin.' }, 403);
    }
    const ipHash = await sha256Hex(`showcase-report:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`);
    const { success } = await env.SHOWCASE_REPORT_RATE_LIMITER.limit({ key: ipHash.slice(0, 32) });
    if (!success) {
      return json({ error: 'That’s a lot of reports at once. Wait a minute and try again.' }, 429);
    }
    const body = await readJsonRequest(request, reportSchema, 'Choose what is wrong.');
    if ('response' in body) {
      return body.response;
    }
    const session = await getAuthSession(env, request);
    const postId =
      body.data.postId ??
      (body.data.projectId ? await ensureProjectThreadAnchor(env.DB, body.data.projectId, session?.user.id) : null);
    if (!postId) {
      return json({ error: 'That project isn’t on GhostBuild any more.' }, 404);
    }
    await fileReport(env.DB, {
      postId,
      commentId: body.data.commentId,
      reporterId: session?.user.id ?? null,
      reporterIpHash: ipHash,
      reason: body.data.reason,
      note: body.data.note || null,
    });
    return json({ reported: true }, 201);
  });

// ---------------------------------------------------------------------------------------------------------------
// Profile bio
// ---------------------------------------------------------------------------------------------------------------

const bioSchema = z.strictObject({ bio: z.string().check(z.maxLength(BIO_MAX)) });

/** `POST /api/showcase/profile`: updates the signed-in person's profile bio. */
export const profileAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, bioSchema, 'Write up to 300 characters.');
    if ('response' in body) {
      return body.response;
    }
    await setBio(env.DB, session.user.id, body.data.bio);
    return json({ bio: body.data.bio.trim() || null });
  });

// ---------------------------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------------------------

/** `GET /api/showcase/notifications`: the signed-in person's project notifications, newest first. */
export const notificationsAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) =>
    json({ notifications: await listNotifications(env.DB, session.user.id) }),
  );

/** `POST /api/showcase/notifications/read`: marks all notifications read. */
export const readNotificationsAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    await markNotificationsRead(env.DB, session.user.id);
    return json({ read: true });
  });

// ---------------------------------------------------------------------------------------------------------------
// Pending remixes waiting for a Cloudflare account
// ---------------------------------------------------------------------------------------------------------------

const copyLaterSchema = z.strictObject({
  projectId: ID,
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(80)),
});

export const waitingCopyAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, copyLaterSchema, 'Choose the project to remix.');
    if ('response' in body) {
      return body.response;
    }
    await addPendingCopy(env.DB, { userId: session.user.id, ...body.data });
    return json({ waiting: true }, 201);
  });

export const waitingCopiesAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) =>
    json({ copies: await listPendingCopies(env.DB, session.user.id) }),
  );

const makeCopySchema = z.strictObject({ projectId: ID });

export const makeWaitingCopyAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, makeCopySchema, 'Choose the remix to create.');
    if ('response' in body) {
      return body.response;
    }
    if (!session.context) {
      return json({ error: 'GhostBuild hosting is warming up. Try again in a moment.' }, 503);
    }
    const waiting = (await listPendingCopies(env.DB, session.user.id)).find(
      (copy) => copy.projectId === body.data.projectId,
    );
    if (!waiting) {
      return json({ error: 'That remix isn’t waiting any more.' }, 404);
    }
    const copied = await copyProjectFor(request, env, {
      userId: session.user.id,
      projectId: waiting.projectId,
      connectionId: session.context.connectionId,
      name: waiting.name,
    });
    if ('refusal' in copied) {
      if (copied.status === 404 || copied.status === 403) {
        await removePendingCopy(env.DB, session.user.id, waiting.projectId);
      }
      return json({ error: copied.refusal }, copied.status);
    }
    await removePendingCopy(env.DB, session.user.id, waiting.projectId);
    return json(copied, 201);
  });

export const forgetWaitingCopyAction: Handler = ({ request, env }) =>
  signedInShowcase(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, makeCopySchema, 'Choose the remix.');
    if ('response' in body) {
      return body.response;
    }
    await removePendingCopy(env.DB, session.user.id, body.data.projectId);
    return json({ forgotten: true });
  });

// ---------------------------------------------------------------------------------------------------------------
// Operators: reports and takedown
// ---------------------------------------------------------------------------------------------------------------

function isOperator(env: Env, userId: string): boolean {
  return (env.OPERATOR_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);
}

function operatorOnly(
  request: Request,
  env: Env,
  handler: (session: CloudflareAuthSession) => Promise<Response>,
): Promise<Response> {
  return answering(async () => {
    if (request.method !== 'GET' && !sameOrigin(request)) {
      return json({ error: 'Invalid request origin.' }, 403);
    }
    const session = await getAuthSession(env, request);
    if (!session || !isOperator(env, session.user.id)) {
      return json({ error: 'This page is for GhostBuild’s operators.' }, 403);
    }
    return handler(session);
  });
}

export const listReportsAction: Handler = ({ request, env }) =>
  operatorOnly(request, env, async () => json({ items: await listOpenReports(env.DB) }));

const decideSchema = z.strictObject({
  postId: ID,
  commentId: z._default(z.nullable(ID), null),
  decision: z.enum(['dismiss', 'remove', 'pause_author']),
});

export const decideReportAction: Handler = ({ request, env }) =>
  operatorOnly(request, env, async (session) => {
    const body = await readJsonRequest(request, decideSchema, 'Choose what to do.');
    if ('response' in body) {
      return body.response;
    }
    const { removedPostAuthor } = await decideReports(env.DB, { ...body.data, operatorId: session.user.id });
    if (removedPostAuthor && env.SIGN_IN_EMAIL) {
      const support = new URL('/support', publicOrigin(request)).toString();
      const text =
        `Hi ${removedPostAuthor.name},\n\n${removedPostAuthor.title} was taken off your public GhostBuild profile because it was ` +
        `reported as ${removedPostAuthor.reason}. The project itself is unchanged.\n\n` +
        `If you think that's wrong, tell us at ${support}.\n\nGhostBuild`;
      await env.SIGN_IN_EMAIL.send({
        from: SENDER,
        to: removedPostAuthor.email,
        subject: `${removedPostAuthor.title} was taken off your GhostBuild profile`,
        text,
        html: text
          .split('\n\n')
          .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`)
          .join(''),
      }).catch(() => console.error('[Showcase] Unable to email a removal notice'));
    }
    return json({ decided: true });
  });

const unpauseSchema = z.strictObject({ userId: z.string().check(z.minLength(1), z.maxLength(200)) });

export const unpauseAction: Handler = ({ request, env }) =>
  operatorOnly(request, env, async () => {
    const body = await readJsonRequest(request, unpauseSchema, 'Name the person.');
    if ('response' in body) {
      return body.response;
    }
    await unpausePerson(env.DB, body.data.userId);
    return json({ unpaused: true });
  });

export const operatorAction: Handler = async ({ request, env }) => {
  const session = await getAuthSession(env, request);
  return json({ operator: session ? isOperator(env, session.user.id) : false });
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
