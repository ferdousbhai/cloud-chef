import {
  type ExploreSort,
  type NotificationView,
  type PublicPerson,
  type PublicProjectView,
  type ReportReason,
  type ShowcaseCursor,
} from '~/lib/showcase';
import type { D1ReadClient } from '~/lib/.server/d1-read';
import { coverUrlFor } from '~/lib/.server/showcase/cover-media';
import { findAccessibleProject } from './org-projects.server';

/**
 * Public profiles (`/<username>`), project pages (`/<owner>/<slug>`), thread anchors (`posts`), pending remixes,
 * notifications, and abuse reports. Everything a visitor who isn't signed in may read is shaped here, so nothing
 * private leaves: no email, no private project, no team name.
 */

/** A post anchor's sort timestamp moves forward on a publish at most this often. */
export const POST_MOVE_INTERVAL_MS = 24 * 60 * 60_000;
/** Open reports from this many different people hold a project page or comment until an operator decides. */
export const REPORTS_TO_HOLD = 3;
/** Removals before a person's public profile is paused for review. */
const REMOVALS_TO_PAUSE = 2;
const PAGE_SIZE = 24;
const DAY_MS = 24 * 60 * 60_000;
/** What one person, or one visitor's address, may do in a day. */
const DAILY_LIMITS = { comments: 200, reports: 5, signedInReports: 20 } as const;
/** Comments, thread starts and replies alike, one person may write in a day. */
export const COMMENTS_PER_DAY = DAILY_LIMITS.comments;

/** Why a project-page or comment action was refused, in plain words, with the HTTP status that carries it. */
export class ShowcaseError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 429,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Reading profiles and projects
// ---------------------------------------------------------------------------------------------------------------

type ProjectViewRow = {
  id: string;
  post_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  visibility: 'public' | 'private';
  site_url: string | null;
  site_frameable: number | null;
  cover_key: string | null;
  pinned: number;
  like_count: number;
  owner_username: string;
  owner_name: string;
  owner_image: string | null;
  owner_paused_at: number | null;
  post_status: 'visible' | 'hidden' | 'removed' | null;
  post_hidden_reason: 'author' | 'project_private' | 'reported' | null;
  updated_at: number;
  comment_count: number;
  copy_count: number;
  remixed_from_name: string | null;
  remixed_from_slug: string | null;
  remixed_from_username: string | null;
};

const PROJECT_VIEW_COLUMNS = `projects.id, posts.id AS post_id, projects.name, projects.slug,
  COALESCE(projects.description, posts.caption) AS description,
  projects.visibility, projects.site_url, projects.site_frameable,
  projects.cover_key, projects.pinned, projects.like_count,
  owners.username AS owner_username, owners.name AS owner_name, owners.image AS owner_image,
  owners.showcase_paused_at AS owner_paused_at,
  posts.status AS post_status, posts.hidden_reason AS post_hidden_reason,
  MAX(projects.created_at, COALESCE(posts.updated_at, 0)) AS updated_at,
  COALESCE(posts.comment_count, 0) AS comment_count,
  COALESCE(posts.copy_count, 0) AS copy_count,
  source_projects.name AS remixed_from_name, source_projects.slug AS remixed_from_slug,
  source_owners.username AS remixed_from_username`;

const PROJECT_VIEW_FROM = `org_projects AS projects
  JOIN "user" AS owners ON owners.id = projects.created_by
  LEFT JOIN posts ON posts.project_id = projects.id
  LEFT JOIN org_projects AS source_projects
    ON source_projects.id = projects.copied_from AND source_projects.visibility = 'public'
  LEFT JOIN "user" AS source_owners ON source_owners.id = source_projects.created_by`;

/** What anyone not signed in may see: a public project whose owner isn't paused and isn't held/removed by reports. */
const PUBLIC_PROJECT = `projects.visibility = 'public' AND projects.slug IS NOT NULL
  AND owners.username IS NOT NULL AND owners.showcase_paused_at IS NULL
  AND (posts.status IS NULL OR posts.status = 'visible')`;

const UPDATED_EXPR = `MAX(projects.created_at, COALESCE(posts.updated_at, 0))`;
const POPULAR_SCORE_EXPR = `(projects.like_count + COALESCE(posts.copy_count, 0) * 2)`;

const beforeCursor = (updatedAt: string, id: string) =>
  `(${UPDATED_EXPR} < ${updatedAt} OR (${UPDATED_EXPR} = ${updatedAt} AND projects.id < ${id}))`;

const beforeScoredCursor = (scoreExpr: string, score: string, updatedAt: string, id: string) =>
  `(${scoreExpr} < ${score} OR (${scoreExpr} = ${score} AND ${beforeCursor(updatedAt, id)}))`;

function toProjectView(row: ProjectViewRow): PublicProjectView {
  return {
    id: row.id,
    postId: row.post_status === 'removed' ? null : row.post_id,
    name: row.name,
    slug: row.slug,
    path: `/${row.owner_username}/${row.slug}`,
    description: row.description,
    isPublic: row.visibility === 'public',
    siteUrl: row.site_url,
    siteFrameable: row.site_frameable === null ? null : row.site_frameable === 1,
    coverUrl: coverUrlFor(row.cover_key),
    pinned: row.pinned === 1,
    likeCount: row.like_count,
    owner: { username: row.owner_username, name: row.owner_name, image: row.owner_image },
    updatedAt: row.updated_at,
    commentCount: row.comment_count,
    copyCount: row.copy_count,
    remixedFrom:
      row.remixed_from_name && row.remixed_from_slug && row.remixed_from_username
        ? {
            title: row.remixed_from_name,
            path: `/${row.remixed_from_username}/${row.remixed_from_slug}`,
            username: row.remixed_from_username,
          }
        : null,
  };
}

function cursorOf(
  rows: ProjectViewRow[],
  limit: number,
  scoreOf?: (row: ProjectViewRow) => number,
): ShowcaseCursor | null {
  const last = rows.at(-1);
  if (rows.length !== limit || !last) {
    return null;
  }
  const cursor: ShowcaseCursor = { updatedAt: last.updated_at, id: last.id };
  if (scoreOf) {
    cursor.score = scoreOf(last);
  }
  return cursor;
}

function cursorValues(cursor: ShowcaseCursor | null | undefined): [number, string] {
  return cursor ? [cursor.updatedAt, cursor.id] : [Number.MAX_SAFE_INTEGER, '\ufffd'];
}

function scoredCursorValues(cursor: ShowcaseCursor | null | undefined, defaultScore: number): [number, number, string] {
  return cursor
    ? [cursor.score ?? defaultScore, cursor.updatedAt, cursor.id]
    : [defaultScore, Number.MAX_SAFE_INTEGER, '\ufffd'];
}

/**
 * Whether the person `alias` (a `"user"` row) has a public profile: at least one public project anyone may see.
 * Until then nobody else sees their name, picture, or bio.
 */
function hasPublicPage(alias: string): string {
  return `EXISTS (SELECT 1 FROM ${PROJECT_VIEW_FROM} WHERE projects.created_by = ${alias}.id AND ${PUBLIC_PROJECT})`;
}

type PersonRow = {
  id: string;
  username: string;
  name: string;
  image: string | null;
  bio: string | null;
  projects: number;
  followers: number;
  following: number;
};

function personStatement(db: D1ReadClient, username: string): D1PreparedStatement {
  return db
    .prepare(
      `SELECT people.id, people.username, people.name, people.image, people.bio,
         (SELECT COUNT(*) FROM ${PROJECT_VIEW_FROM} WHERE projects.created_by = people.id AND ${PUBLIC_PROJECT}) AS projects,
         (SELECT COUNT(*) FROM user_follows WHERE following_id = people.id) AS followers,
         (SELECT COUNT(*) FROM user_follows WHERE follower_id = people.id) AS following
       FROM "user" AS people WHERE people.username = ?1 AND ${hasPublicPage('people')}`,
    )
    .bind(username);
}

function toPublicPerson(row: PersonRow): PublicPerson {
  return {
    username: row.username,
    name: row.name,
    image: row.image,
    bio: row.bio,
    projects: row.projects,
    followers: row.followers,
    following: row.following,
  };
}

function personProjectsStatement(
  db: D1ReadClient,
  username: string,
  cursor?: ShowcaseCursor | null,
  viewerId?: string | null,
): D1PreparedStatement {
  const [pinned, updatedAt, id] = scoredCursorValues(cursor, 1);
  if (viewerId) {
    return db
      .prepare(
        `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
         WHERE owners.username = ?1
           AND (${PUBLIC_PROJECT} OR (projects.created_by = ?6 AND projects.slug IS NOT NULL AND owners.username IS NOT NULL))
           AND ${beforeScoredCursor('projects.pinned', '?2', '?3', '?4')}
         ORDER BY projects.pinned DESC, ${UPDATED_EXPR} DESC, projects.id DESC LIMIT ?5`,
      )
      .bind(username, pinned, updatedAt, id, PAGE_SIZE, viewerId);
  }
  return db
    .prepare(
      `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
       WHERE owners.username = ?1 AND ${PUBLIC_PROJECT} AND ${beforeScoredCursor('projects.pinned', '?2', '?3', '?4')}
       ORDER BY projects.pinned DESC, ${UPDATED_EXPR} DESC, projects.id DESC LIMIT ?5`,
    )
    .bind(username, pinned, updatedAt, id, PAGE_SIZE);
}

/** A person's public profile: who they are and their public project count, or null if none is public. */
export async function findPerson(db: D1Database, username: string): Promise<PublicPerson | null> {
  const row = await personStatement(db, username).first<PersonRow>();
  return row ? toPublicPerson(row) : null;
}

/** A person's projects, pinned first then newest activity first (includes private ones only for the owner). */
export async function listPersonProjects(
  db: D1ReadClient,
  username: string,
  cursor?: ShowcaseCursor | null,
  viewerId?: string | null,
): Promise<{ projects: PublicProjectView[]; next: ShowcaseCursor | null }> {
  const { results } = await personProjectsStatement(db, username, cursor, viewerId).all<ProjectViewRow>();
  return { projects: results.map(toProjectView), next: cursorOf(results, PAGE_SIZE, (row) => row.pinned) };
}

/** A person's public profile and first page of public projects in a single D1 batch round-trip. */
export async function findPersonPage(
  db: D1ReadClient,
  username: string,
): Promise<{ person: PublicPerson; projects: PublicProjectView[]; next: ShowcaseCursor | null } | null> {
  const [personResult, projectsResult] = await db.batch([
    personStatement(db, username),
    personProjectsStatement(db, username),
  ]);
  // SAFETY: batch[0] executes `personStatement` whose columns match `PersonRow`.
  const personRow = (personResult?.results[0] as PersonRow | undefined) ?? null;
  if (!personRow) {
    return null;
  }
  // SAFETY: batch[1] executes `personProjectsStatement` whose columns match `ProjectViewRow`.
  const projectRows = (projectsResult?.results as ProjectViewRow[] | undefined) ?? [];
  return {
    person: toPublicPerson(personRow),
    projects: projectRows.map(toProjectView),
    next: cursorOf(projectRows, PAGE_SIZE, (row) => row.pinned),
  };
}

function searchLikePattern(query: string | null | undefined): string | null {
  const cleaned = query?.trim().slice(0, 80);
  if (!cleaned) {
    return null;
  }
  const escaped = cleaned.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

/** Public live showcase gallery for `/explore`, sortable by latest, popular, or followed creators, with optional search. */
export async function listExploreProjects(
  db: D1ReadClient,
  args: {
    sort: ExploreSort;
    viewerId: string | null;
    query?: string | null;
    cursor?: ShowcaseCursor | null;
    limit?: number;
  },
): Promise<{ projects: PublicProjectView[]; next: ShowcaseCursor | null }> {
  const limit = Math.min(Math.max(args.limit ?? PAGE_SIZE, 1), 48);
  const pattern = searchLikePattern(args.query);
  const searchClause = (param: string) =>
    pattern
      ? ` AND (projects.name LIKE ${param} ESCAPE '\\' OR projects.slug LIKE ${param} ESCAPE '\\' OR (owners.username || '/' || projects.slug) LIKE ${param} ESCAPE '\\' OR COALESCE(projects.description, posts.caption, '') LIKE ${param} ESCAPE '\\' OR owners.username LIKE ${param} ESCAPE '\\')`
      : '';

  if (args.sort === 'following') {
    if (!args.viewerId) {
      return { projects: [], next: null };
    }
    const [updatedAt, id] = cursorValues(args.cursor);
    const bindings: (string | number)[] = [args.viewerId, updatedAt, id, limit];
    if (pattern) {
      bindings.push(pattern);
    }
    const { results } = await db
      .prepare(
        `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
         WHERE ${PUBLIC_PROJECT}
           AND EXISTS (
             SELECT 1 FROM user_follows
             WHERE follower_id = ?1 AND following_id = projects.created_by
           )
           ${searchClause('?5')}
           AND ${beforeCursor('?2', '?3')}
         ORDER BY ${UPDATED_EXPR} DESC, projects.id DESC LIMIT ?4`,
      )
      .bind(...bindings)
      .all<ProjectViewRow>();
    return { projects: results.map(toProjectView), next: cursorOf(results, limit) };
  }

  if (args.sort === 'popular') {
    const [score, updatedAt, id] = scoredCursorValues(args.cursor, Number.MAX_SAFE_INTEGER);
    const bindings: (string | number)[] = [score, updatedAt, id, limit];
    if (pattern) {
      bindings.push(pattern);
    }
    const { results } = await db
      .prepare(
        `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
         WHERE ${PUBLIC_PROJECT}
           ${searchClause('?5')}
           AND ${beforeScoredCursor(POPULAR_SCORE_EXPR, '?1', '?2', '?3')}
         ORDER BY ${POPULAR_SCORE_EXPR} DESC, ${UPDATED_EXPR} DESC, projects.id DESC LIMIT ?4`,
      )
      .bind(...bindings)
      .all<ProjectViewRow>();
    return {
      projects: results.map(toProjectView),
      next: cursorOf(results, limit, (row) => row.like_count + row.copy_count * 2),
    };
  }

  const [updatedAt, id] = cursorValues(args.cursor);
  const bindings: (string | number)[] = [updatedAt, id, limit];
  if (pattern) {
    bindings.push(pattern);
  }
  const { results } = await db
    .prepare(
      `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
       WHERE ${PUBLIC_PROJECT}${searchClause('?4')} AND ${beforeCursor('?1', '?2')}
       ORDER BY ${UPDATED_EXPR} DESC, projects.id DESC LIMIT ?3`,
    )
    .bind(...bindings)
    .all<ProjectViewRow>();
  return { projects: results.map(toProjectView), next: cursorOf(results, limit) };
}

/** Highlighted public live projects for the signed-out `/` showcase strip. */
export async function listFeaturedProjects(db: D1ReadClient, limit = 6): Promise<PublicProjectView[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 12);
  const { results } = await db
    .prepare(
      `SELECT ${PROJECT_VIEW_COLUMNS} FROM ${PROJECT_VIEW_FROM}
       WHERE ${PUBLIC_PROJECT}
       ORDER BY
         CASE WHEN projects.site_url IS NOT NULL THEN 1 ELSE 0 END DESC,
         CASE WHEN projects.cover_key IS NOT NULL THEN 1 ELSE 0 END DESC,
         projects.like_count DESC,
         ${UPDATED_EXPR} DESC,
         projects.id DESC
       LIMIT ?1`,
    )
    .bind(safeLimit)
    .all<ProjectViewRow>();
  return results.map(toProjectView);
}

/** Toggles a heart on a public project, keeping `org_projects.like_count` strictly in sync. */
export async function toggleProjectLike(
  db: D1Database,
  args: { projectId: string; userId: string },
): Promise<{ liked: boolean; likeCount: number }> {
  const target = await db
    .prepare(
      `SELECT projects.id FROM ${PROJECT_VIEW_FROM}
       WHERE projects.id = ?1 AND ${PUBLIC_PROJECT}`,
    )
    .bind(args.projectId)
    .first<{ id: string }>();
  if (!target) {
    throw new ShowcaseError('Only public projects can be liked.', 404);
  }
  const existing = await db
    .prepare('SELECT 1 AS hit FROM project_likes WHERE project_id = ?1 AND user_id = ?2')
    .bind(args.projectId, args.userId)
    .first<{ hit: number }>();
  const liked = !existing;
  const mutateStmt = existing
    ? db.prepare('DELETE FROM project_likes WHERE project_id = ?1 AND user_id = ?2').bind(args.projectId, args.userId)
    : db
        .prepare('INSERT OR IGNORE INTO project_likes (project_id, user_id, created_at) VALUES (?1, ?2, ?3)')
        .bind(args.projectId, args.userId, Date.now());
  const syncCountStmt = db
    .prepare(
      `UPDATE org_projects
       SET like_count = (SELECT COUNT(*) FROM project_likes WHERE project_id = ?1)
       WHERE id = ?1`,
    )
    .bind(args.projectId);
  const readCountStmt = db.prepare('SELECT like_count FROM org_projects WHERE id = ?1').bind(args.projectId);
  const [, , countResult] = await db.batch([mutateStmt, syncCountStmt, readCountStmt]);
  // SAFETY: batch[2] executes `readCountStmt` selecting `like_count`.
  const row = (countResult?.results[0] as { like_count: number } | undefined) ?? null;
  return { liked, likeCount: row?.like_count ?? 0 };
}

/** Toggles following a public creator by username. */
export async function toggleFollowUser(
  db: D1Database,
  args: { followerId: string; targetUsername: string },
): Promise<{ following: boolean; followers: number }> {
  const target = await db
    .prepare(`SELECT people.id FROM "user" AS people WHERE people.username = ?1 AND ${hasPublicPage('people')}`)
    .bind(args.targetUsername)
    .first<{ id: string }>();
  if (!target) {
    throw new ShowcaseError('Creator not found.', 404);
  }
  if (target.id === args.followerId) {
    throw new ShowcaseError('You can’t follow yourself.', 400);
  }
  const existing = await db
    .prepare('SELECT 1 AS hit FROM user_follows WHERE follower_id = ?1 AND following_id = ?2')
    .bind(args.followerId, target.id)
    .first<{ hit: number }>();
  const following = !existing;
  const mutateStmt = existing
    ? db
        .prepare('DELETE FROM user_follows WHERE follower_id = ?1 AND following_id = ?2')
        .bind(args.followerId, target.id)
    : db
        .prepare('INSERT OR IGNORE INTO user_follows (follower_id, following_id, created_at) VALUES (?1, ?2, ?3)')
        .bind(args.followerId, target.id, Date.now());
  const countStmt = db
    .prepare('SELECT COUNT(*) AS followers FROM user_follows WHERE following_id = ?1')
    .bind(target.id);
  const [, countResult] = await db.batch([mutateStmt, countStmt]);
  // SAFETY: batch[1] executes `countStmt` selecting `followers`.
  const row = (countResult?.results[0] as { followers: number } | undefined) ?? null;
  return { following, followers: row?.followers ?? 0 };
}

/**
 * The project at `/<owner>/<slug>`, as `viewerId` may see it: a public project for anyone, or a private project only
 * for someone who may view it (null `viewerId`: nobody signed in). Previous slugs redirect via
 * `project_slug_redirects` so old URLs keep working after a rename.
 */
export async function findProjectByAddress(
  db: D1ReadClient,
  owner: string,
  slug: string,
  viewerId: string | null = null,
): Promise<PublicProjectView | null> {
  const visibilityClause = viewerId === null ? `AND ${PUBLIC_PROJECT}` : '';
  const row = await db
    .prepare(
      `SELECT ${PROJECT_VIEW_COLUMNS}
       FROM ${PROJECT_VIEW_FROM}
       WHERE owners.username = ?1 ${visibilityClause} AND projects.slug IS NOT NULL
         AND (projects.slug = ?2 OR projects.id = (
           SELECT project_id FROM project_slug_redirects WHERE created_by = owners.id AND slug = ?2))
       ORDER BY projects.slug = ?2 DESC LIMIT 1`,
    )
    .bind(owner, slug)
    .first<ProjectViewRow>();
  if (!row) {
    return null;
  }
  const isPublic = row.visibility === 'public';
  if (isPublic) {
    // Public projects held/removed by moderation or owned by a paused account stay visible only to project members.
    const publiclyVisible = row.owner_paused_at === null && (row.post_status === null || row.post_status === 'visible');
    if (!publiclyVisible && !(await maySee(db, { id: row.id, isPublic: false }, viewerId))) {
      return null;
    }
    return toProjectView(row);
  }
  if (!(await maySee(db, { id: row.id, isPublic: false }, viewerId))) {
    return null;
  }
  return toProjectView(row);
}

/** May `userId` manage the project: its creator, or an active admin of its space. */
const MANAGES_PROJECT = `(projects.created_by = ?2
  OR EXISTS (
    SELECT 1 FROM organization_members AS members
    WHERE members.org_id = projects.org_id AND members.user_id = ?2 AND members.role = 'admin'
      AND members.paused_at IS NULL))`;

/** May `userId` edit the project (space admin or shared collaborator with `edit` role). */
const EDITS_PROJECT = `EXISTS (
  SELECT 1 FROM organization_members AS members
  LEFT JOIN org_project_access AS access
    ON access.project_id = projects.id AND access.user_id = ?2
  WHERE members.org_id = projects.org_id AND members.user_id = ?2 AND members.paused_at IS NULL
    AND (members.role = 'admin' OR access.role = 'edit'))`;

type ViewerProjectRow = { id: string; managed: number; editable: number; liked: number };
type ViewerFollowRow = { username: string };
type ViewerMetaRow = { unread: number };

/**
 * Everything a signed-in viewer needs for a project, profile, or explore page in a single D1 round-trip:
 * which listed projects they manage, can edit, or liked; which listed creators they follow; and unread notifications.
 */
export async function readShowcaseViewer(
  db: D1Database,
  args: { userId: string; projectIds: readonly string[]; profileUsernames?: readonly string[] },
): Promise<{ managed: string[]; editable: string[]; liked: string[]; following: string[]; unread: number }> {
  const profileUsernames = args.profileUsernames ?? [];
  const metaStmt = db
    .prepare(
      `SELECT COUNT(*) AS unread FROM notifications
       WHERE user_id = ?1 AND read_at IS NULL
         AND kind NOT IN ('new_follower', 'post_liked', 'followed_posted')`,
    )
    .bind(args.userId);

  const statements: D1PreparedStatement[] = [metaStmt];
  let projectsIndex = -1;
  let followingIndex = -1;

  if (args.projectIds.length > 0) {
    projectsIndex = statements.length;
    statements.push(
      db
        .prepare(
          `SELECT projects.id,
                  (${MANAGES_PROJECT}) AS managed,
                  (${EDITS_PROJECT}) AS editable,
                  EXISTS (
                    SELECT 1 FROM project_likes
                    WHERE project_id = projects.id AND user_id = ?2
                  ) AS liked
           FROM org_projects AS projects
           WHERE projects.id IN (SELECT value FROM json_each(?1))`,
        )
        .bind(JSON.stringify(args.projectIds), args.userId),
    );
  }

  if (profileUsernames.length > 0) {
    followingIndex = statements.length;
    statements.push(
      db
        .prepare(
          `SELECT people.username
           FROM user_follows
           JOIN "user" AS people ON people.id = user_follows.following_id
           WHERE user_follows.follower_id = ?1
             AND people.username IN (SELECT value FROM json_each(?2))`,
        )
        .bind(args.userId, JSON.stringify(profileUsernames)),
    );
  }

  const results = await db.batch(statements);
  // SAFETY: batch[0] executes `metaStmt` whose columns match `ViewerMetaRow`.
  const meta = (results[0]?.results[0] as ViewerMetaRow | undefined) ?? null;
  // SAFETY: batch[projectsIndex] executes the project permissions/likes query matching `ViewerProjectRow`.
  const projectRows =
    projectsIndex >= 0 ? ((results[projectsIndex]?.results as ViewerProjectRow[] | undefined) ?? []) : [];
  // SAFETY: batch[followingIndex] executes the followed-username query matching `ViewerFollowRow`.
  const followRows =
    followingIndex >= 0 ? ((results[followingIndex]?.results as ViewerFollowRow[] | undefined) ?? []) : [];

  const managed: string[] = [];
  const editable: string[] = [];
  const liked: string[] = [];
  for (const row of projectRows) {
    if (row.managed === 1) {
      managed.push(row.id);
    }
    if (row.editable === 1) {
      editable.push(row.id);
    }
    if (row.liked === 1) {
      liked.push(row.id);
    }
  }
  const following = followRows.map((row) => row.username);
  return { managed, editable, liked, following, unread: meta?.unread ?? 0 };
}

// ---------------------------------------------------------------------------------------------------------------
// Thread anchors and shipping records
// ---------------------------------------------------------------------------------------------------------------

/**
 * Ensures a `posts` anchor row exists for `projectId` so comment threads and abuse reports work on ANY project
 * (whether code-only or shipped live, public or private). Returns the anchor id, or null if the project doesn't exist
 * or was removed by moderation.
 */
export async function ensureProjectThreadAnchor(
  db: D1Database,
  projectId: string,
  fallbackAuthorId?: string | null,
): Promise<string | null> {
  const existing = await db
    .prepare('SELECT id, status FROM posts WHERE project_id = ?')
    .bind(projectId)
    .first<{ id: string; status: 'visible' | 'hidden' | 'removed' }>();
  if (existing) {
    return existing.status === 'removed' ? null : existing.id;
  }
  const project = await db
    .prepare('SELECT created_by, site_url FROM org_projects WHERE id = ?')
    .bind(projectId)
    .first<{ created_by: string | null; site_url: string | null }>();
  if (!project) {
    return null;
  }
  const authorId = project.created_by ?? fallbackAuthorId ?? null;
  if (!authorId) {
    return null;
  }
  const now = Date.now();
  const postId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO posts (id, project_id, author_id, commit_sha, site_url, status, shown_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, '', ?4, 'visible', ?5, ?5, ?5) ON CONFLICT (project_id) DO NOTHING`,
    )
    .bind(postId, projectId, authorId, project.site_url ?? '', now)
    .run();
  const created = await db
    .prepare('SELECT id, status FROM posts WHERE project_id = ?')
    .bind(projectId)
    .first<{ id: string; status: 'visible' | 'hidden' | 'removed' }>();
  return created && created.status !== 'removed' ? created.id : null;
}

/** What a ship did to a project's `posts` anchor row. */
export type PublicationOutcome =
  | { kind: 'created' | 'updated'; postId: string; siteUrl: string; visible: boolean; isPublic: boolean }
  | { kind: 'unchanged' | 'not_posted' };

/**
 * Records that `main`'s `commit` of a project went live at `siteUrl`. Updates (or creates) the project's `posts`
 * anchor row so commit/activity timestamps and comment version badges stay accurate.
 */
export async function recordPublication(
  db: D1Database,
  args: { projectId: string; commit: string; by: string | null; siteUrl: string | null; now?: number },
): Promise<PublicationOutcome> {
  const now = args.now ?? Date.now();
  const project = await db
    .prepare('SELECT visibility, created_by, site_url FROM org_projects WHERE id = ?')
    .bind(args.projectId)
    .first<{ visibility: 'public' | 'private'; created_by: string | null; site_url: string | null }>();
  const siteUrl = args.siteUrl ?? project?.site_url ?? null;
  if (!project || !siteUrl) {
    return { kind: 'not_posted' };
  }
  const isPublic = project.visibility === 'public';
  const existing = await db
    .prepare('SELECT id, commit_sha, status, hidden_reason FROM posts WHERE project_id = ?')
    .bind(args.projectId)
    .first<{
      id: string;
      commit_sha: string;
      status: 'visible' | 'hidden' | 'removed';
      hidden_reason: 'author' | 'project_private' | 'reported' | null;
    }>();
  if (!existing) {
    const pusher = await db
      .prepare(
        `SELECT pushed_by FROM project_main_pushes WHERE project_id = ? AND new_commit = ? AND pushed_by IS NOT NULL
         ORDER BY pushed_at DESC LIMIT 1`,
      )
      .bind(args.projectId, args.commit)
      .first<{ pushed_by: string }>();
    const authorId = pusher?.pushed_by ?? args.by ?? project.created_by;
    if (!authorId) {
      return { kind: 'not_posted' };
    }
    const postId = crypto.randomUUID();
    const inserted = await db
      .prepare(
        `INSERT INTO posts (id, project_id, author_id, commit_sha, site_url, status, shown_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'visible', ?6, ?6, ?6) ON CONFLICT (project_id) DO NOTHING`,
      )
      .bind(postId, args.projectId, authorId, args.commit, siteUrl, now)
      .run();
    return inserted.meta.changes === 1
      ? { kind: 'created', postId, siteUrl, visible: true, isPublic }
      : { kind: 'unchanged' };
  }
  if (existing.commit_sha === args.commit || existing.status === 'removed') {
    return { kind: 'unchanged' };
  }
  const showsAgain = existing.status === 'hidden' && existing.hidden_reason === 'project_private';
  const updated = await db
    .prepare(
      `UPDATE posts SET commit_sha = ?2, site_url = ?3, published_count = published_count + 1, updated_at = ?4,
         status = CASE WHEN ?5 THEN 'visible' ELSE status END,
         hidden_reason = CASE WHEN ?5 THEN NULL ELSE hidden_reason END,
         shown_at = CASE WHEN ?5 OR (status = 'visible' AND ?4 - shown_at > ?6) THEN ?4 ELSE shown_at END
       WHERE id = ?1 AND commit_sha <> ?2`,
    )
    .bind(existing.id, args.commit, siteUrl, now, showsAgain ? 1 : 0, POST_MOVE_INTERVAL_MS)
    .run();
  return updated.meta.changes === 1
    ? { kind: 'updated', postId: existing.id, siteUrl, visible: showsAgain || existing.status === 'visible', isPublic }
    : { kind: 'unchanged' };
}

// ---------------------------------------------------------------------------------------------------------------
// Bio and text guard
// ---------------------------------------------------------------------------------------------------------------

/** A few phrases that mark text as a scam rather than a real project note. */
const BLOCKED_TEXT_PHRASES = [
  'seed phrase',
  'recovery phrase',
  'private key',
  'wallet connect',
  'verify your account',
  'claim your airdrop',
  'free crypto',
  'send btc',
  'send eth',
];

/** Why a comment, bio, or project description can't be saved, or null when it can. */
export function captionProblem(text: string): string | null {
  const lowered = text.toLowerCase();
  return BLOCKED_TEXT_PHRASES.some((phrase) => lowered.includes(phrase))
    ? 'That text looks like it asks people for their accounts or money, so it can’t be saved.'
    : null;
}

/** The line under a person's name on their profile page. */
export async function setBio(db: D1Database, userId: string, bio: string): Promise<void> {
  const text = bio.trim();
  const problem = text ? captionProblem(text) : null;
  if (problem) {
    throw new ShowcaseError(problem, 400);
  }
  await db
    .prepare('UPDATE "user" SET bio = ? WHERE id = ?')
    .bind(text || null, userId)
    .run();
}

// ---------------------------------------------------------------------------------------------------------------
// Thread access, remixes, and notifications
// ---------------------------------------------------------------------------------------------------------------

/** Notifies `userId` of something `actorId` did, unless they did it to themselves. */
function notify(
  db: D1Database,
  args: {
    userId: string;
    kind: NotificationView['kind'];
    actorId: string | null;
    postId: string | null;
    detail?: string | null;
  },
): D1PreparedStatement | null {
  if (args.actorId !== null && args.actorId === args.userId) {
    return null;
  }
  return db
    .prepare(
      `INSERT INTO notifications (id, user_id, kind, actor_id, post_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), args.userId, args.kind, args.actorId, args.postId, args.detail ?? null, Date.now());
}

/** What a thread needs of its project anchor: project id, owner, current shipped commit, and visibility. */
export type PublicPostFacts = {
  id: string;
  projectId: string;
  authorId: string;
  commitSha: string;
  path: string;
  isPublic: boolean;
};

/** Who a project/thread is asked about for: a person (or null when signed out). */
export type PostViewer = string | null;

/** Whether `viewer` may see a project: anyone for public, only members for private. */
async function maySee(
  db: D1ReadClient,
  project: { id: string; isPublic: boolean },
  viewer: PostViewer,
): Promise<boolean> {
  if (project.isPublic) {
    return true;
  }
  return viewer !== null && (await findAccessibleProject(db, project.id, viewer)) !== null;
}

export async function findPostFacts(
  db: D1Database,
  postId: string,
  viewer: PostViewer,
): Promise<PublicPostFacts | null> {
  const row = await db
    .prepare(
      `SELECT posts.id, posts.project_id, posts.author_id, posts.commit_sha, owners.username AS owner_username,
         projects.slug AS project_slug, projects.visibility, owners.showcase_paused_at
       FROM posts
       JOIN org_projects AS projects ON projects.id = posts.project_id
       JOIN "user" AS owners ON owners.id = projects.created_by
       WHERE posts.id = ?1 AND posts.status = 'visible' AND owners.username IS NOT NULL AND projects.slug IS NOT NULL`,
    )
    .bind(postId)
    .first<{
      id: string;
      project_id: string;
      author_id: string;
      commit_sha: string;
      owner_username: string;
      project_slug: string;
      visibility: 'public' | 'private';
      showcase_paused_at: number | null;
    }>();
  if (!row) {
    return null;
  }
  const isPublic = row.visibility === 'public' && row.showcase_paused_at === null;
  if (!(await maySee(db, { id: row.project_id, isPublic }, viewer))) {
    return null;
  }
  return {
    id: row.id,
    projectId: row.project_id,
    authorId: row.author_id,
    commitSha: row.commit_sha,
    path: `/${row.owner_username}/${row.project_slug}`,
    isPublic: row.visibility === 'public',
  };
}

/** A remix of `sourceProjectId` was made by `copierId`: records the remix count and notifies the project owner. */
export async function recordCopy(db: D1Database, args: { sourceProjectId: string; copierId: string }): Promise<void> {
  const postId = await ensureProjectThreadAnchor(db, args.sourceProjectId);
  if (!postId) {
    return;
  }
  const post = await db
    .prepare(
      `SELECT posts.id, posts.author_id, projects.name FROM posts
       JOIN org_projects AS projects ON projects.id = posts.project_id WHERE posts.id = ?`,
    )
    .bind(postId)
    .first<{ id: string; author_id: string; name: string }>();
  if (!post) {
    return;
  }
  const tell = notify(db, {
    userId: post.author_id,
    kind: 'project_copied',
    actorId: args.copierId,
    postId: post.id,
    detail: post.name,
  });
  await db.batch([
    db.prepare('UPDATE posts SET copy_count = copy_count + 1 WHERE id = ?').bind(post.id),
    ...(tell ? [tell] : []),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// Remixes waiting for a Cloudflare connection
// ---------------------------------------------------------------------------------------------------------------

/** "Remix" chosen by someone with no Cloudflare account connected yet: kept until they connect one. */
export async function addPendingCopy(
  db: D1Database,
  args: { userId: string; projectId: string; name: string },
): Promise<void> {
  const project = await db
    .prepare(`SELECT 1 AS yes FROM org_projects WHERE id = ? AND visibility = 'public'`)
    .bind(args.projectId)
    .first();
  if (!project) {
    throw new ShowcaseError('That project isn’t public any more, so it can’t be remixed.', 404);
  }
  const count = await db
    .prepare('SELECT COUNT(*) AS count FROM pending_copies WHERE user_id = ?')
    .bind(args.userId)
    .first<{ count: number }>();
  if ((count?.count ?? 0) >= 10) {
    throw new ShowcaseError('You have 10 remixes waiting already. They’re created once your account is ready.', 429);
  }
  await db
    .prepare(
      `INSERT INTO pending_copies (user_id, project_id, name, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, project_id) DO UPDATE SET name = excluded.name`,
    )
    .bind(args.userId, args.projectId, args.name, Date.now())
    .run();
}

/** The remixes `userId` asked for before connecting Cloudflare, oldest first, while the source is still public. */
export async function listPendingCopies(
  db: D1Database,
  userId: string,
): Promise<{ projectId: string; name: string; sourceName: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT pending.project_id, pending.name, projects.name AS source_name FROM pending_copies AS pending
       JOIN org_projects AS projects ON projects.id = pending.project_id
       WHERE pending.user_id = ? AND projects.visibility = 'public' ORDER BY pending.created_at`,
    )
    .bind(userId)
    .all<{ project_id: string; name: string; source_name: string }>();
  return results.map((row) => ({ projectId: row.project_id, name: row.name, sourceName: row.source_name }));
}

export async function removePendingCopy(db: D1Database, userId: string, projectId: string): Promise<void> {
  await db.prepare('DELETE FROM pending_copies WHERE user_id = ? AND project_id = ?').bind(userId, projectId).run();
}

// ---------------------------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------------------------

function parseNotificationKind(value: string): NotificationView['kind'] | null {
  switch (value) {
    case 'project_copied':
    case 'post_commented':
    case 'post_removed':
    case 'comment_removed':
    case 'project_shared':
    case 'comment_replied':
    case 'comment_mentioned':
    case 'thread_closed':
    case 'change_suggested':
      return value;
    default:
      return null;
  }
}

/** The newest project notifications for `userId` (shares, remixes, comments, replies, mentions, moderation). */
export async function listNotifications(db: D1Database, userId: string): Promise<NotificationView[]> {
  const { results } = await db
    .prepare(
      `SELECT notifications.id, notifications.kind, notifications.detail, notifications.created_at,
         notifications.read_at, notifications.post_id,
         actors.username AS actor_username, actors.name AS actor_name, actors.image AS actor_image,
         projects.name AS project_name, owners.username AS owner_username, projects.slug AS project_slug,
         COALESCE(threads.number, comments.number) AS thread_number
       FROM notifications
       LEFT JOIN post_comments AS comments ON comments.id = notifications.comment_id
       LEFT JOIN post_comments AS threads ON threads.id = comments.parent_id
       LEFT JOIN "user" AS actors ON actors.id = notifications.actor_id
       LEFT JOIN posts ON posts.id = notifications.post_id
       LEFT JOIN org_projects AS projects ON projects.id = COALESCE(posts.project_id, notifications.project_id)
       LEFT JOIN "user" AS owners ON owners.id = projects.created_by
       WHERE notifications.user_id = ?
         AND notifications.kind NOT IN ('new_follower', 'post_liked', 'followed_posted')
       ORDER BY notifications.created_at DESC, notifications.rowid DESC LIMIT 100`,
    )
    .bind(userId)
    .all<{
      id: string;
      kind: string;
      detail: string | null;
      created_at: number;
      read_at: number | null;
      post_id: string | null;
      actor_username: string | null;
      actor_name: string | null;
      actor_image: string | null;
      project_name: string | null;
      owner_username: string | null;
      project_slug: string | null;
      thread_number: number | null;
    }>();
  const views: NotificationView[] = [];
  for (const row of results) {
    const kind = parseNotificationKind(row.kind);
    if (!kind) {
      continue;
    }
    const actor = row.actor_name
      ? { username: row.actor_username, name: row.actor_name, image: row.actor_image }
      : null;
    const postPath =
      row.owner_username && row.project_slug
        ? `/${row.owner_username}/${row.project_slug}`
        : kind === 'project_shared'
          ? '/'
          : null;
    views.push({
      id: row.id,
      kind,
      actor,
      projectName: row.project_name ?? (kind === 'project_copied' || kind === 'project_shared' ? row.detail : null),
      postPath,
      threadNumber: row.thread_number,
      detail: kind === 'project_copied' || kind === 'project_shared' ? null : row.detail,
      createdAt: row.created_at,
      unread: row.read_at === null,
    });
  }
  return views;
}

export async function markNotificationsRead(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
    .bind(Date.now(), userId)
    .run();
}

// ---------------------------------------------------------------------------------------------------------------
// Reports and takedown
// ---------------------------------------------------------------------------------------------------------------

/**
 * A report of a public project or one of its comments. Open reports from `REPORTS_TO_HOLD` different people hold the
 * project page or comment until an operator decides.
 */
export async function fileReport(
  db: D1Database,
  args: {
    postId: string;
    commentId: string | null;
    reporterId: string | null;
    reporterIpHash: string | null;
    reason: ReportReason;
    note: string | null;
    automatic?: boolean;
    now?: number;
  },
): Promise<{ held: boolean }> {
  const now = args.now ?? Date.now();
  const target = await db
    .prepare(
      args.commentId
        ? `SELECT 1 AS yes FROM post_comments WHERE id = ?2 AND post_id = ?1 AND status <> 'removed'`
        : `SELECT 1 AS yes FROM posts WHERE id = ?1 AND status <> 'removed'`,
    )
    .bind(...(args.commentId ? [args.postId, args.commentId] : [args.postId]))
    .first();
  if (!target) {
    throw new ShowcaseError('That isn’t on CloudChef any more.', 404);
  }
  if (!args.automatic && !(await findPostFacts(db, args.postId, args.reporterId))) {
    throw new ShowcaseError('That isn’t on CloudChef any more.', 404);
  }
  if (!args.automatic) {
    const filed = await db
      .prepare(
        args.reporterId
          ? 'SELECT COUNT(*) AS count FROM post_reports WHERE reporter_id = ? AND created_at > ?'
          : 'SELECT COUNT(*) AS count FROM post_reports WHERE reporter_ip_hash = ? AND created_at > ?',
      )
      .bind(args.reporterId ?? args.reporterIpHash, now - DAY_MS)
      .first<{ count: number }>();
    const limit = args.reporterId ? DAILY_LIMITS.signedInReports : DAILY_LIMITS.reports;
    if ((filed?.count ?? 0) >= limit) {
      throw new ShowcaseError('You’ve sent a lot of reports today. Thank you; try again tomorrow.', 429);
    }
  }
  await db
    .prepare(
      `INSERT INTO post_reports (id, post_id, comment_id, reporter_id, reporter_ip_hash, reason, note, automatic, state,
         created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
    .bind(
      crypto.randomUUID(),
      args.postId,
      args.commentId,
      args.reporterId,
      args.reporterId ? null : args.reporterIpHash,
      args.reason,
      args.note,
      args.automatic ? 1 : 0,
      now,
    )
    .run();
  const reporters = await db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(reporter_id, reporter_ip_hash)) AS people, MAX(automatic) AS automatic
       FROM post_reports WHERE post_id = ?1 AND comment_id IS ?2 AND state = 'open'`,
    )
    .bind(args.postId, args.commentId)
    .first<{ people: number; automatic: number | null }>();
  const hold = (reporters?.people ?? 0) >= REPORTS_TO_HOLD || reporters?.automatic === 1;
  if (!hold) {
    return { held: false };
  }
  await (
    args.commentId
      ? db.prepare(`UPDATE post_comments SET status = 'held' WHERE id = ? AND status = 'visible'`).bind(args.commentId)
      : db
          .prepare(
            `UPDATE posts SET status = 'hidden', hidden_reason = 'reported', updated_at = ?2
           WHERE id = ?1 AND status = 'visible'`,
          )
          .bind(args.postId, now)
  ).run();
  if (args.commentId) {
    await db
      .prepare(
        `UPDATE posts SET comment_count = (SELECT COUNT(*) FROM post_comments WHERE post_id = ?1 AND status = 'visible')
         WHERE id = ?1`,
      )
      .bind(args.postId)
      .run();
  }
  return { held: true };
}

/** One project or comment with open reports, as the operator's page lists it. */
export type ReportedItem = {
  postId: string;
  commentId: string | null;
  reports: { id: string; reason: ReportReason; note: string | null; automatic: boolean; createdAt: number }[];
  post: {
    title: string;
    path: string | null;
    siteUrl: string;
    status: string;
    hiddenReason: string | null;
    description: string | null;
    author: { id: string; username: string | null; name: string; email: string; paused: boolean };
  };
  comment: { body: string; status: string; author: { username: string | null; name: string } } | null;
};

/** Every project and comment with open reports, the most reported first: the operator's page. */
export async function listOpenReports(db: D1Database): Promise<ReportedItem[]> {
  const { results } = await db
    .prepare(
      `SELECT reports.id, reports.post_id, reports.comment_id, reports.reason, reports.note, reports.automatic,
         reports.created_at, projects.name AS project_name, owners.username AS owner_username,
         projects.slug AS project_slug, COALESCE(projects.site_url, posts.site_url) AS site_url,
         posts.status, posts.hidden_reason, COALESCE(projects.description, posts.caption) AS description,
         authors.id AS author_id, authors.username AS author_username, authors.name AS author_name,
         authors.email AS author_email, authors.showcase_paused_at,
         COALESCE(comments.long_body, comments.body) AS comment_body, comments.status AS comment_status,
         commenters.username AS commenter_username, commenters.name AS commenter_name
       FROM post_reports AS reports
       JOIN posts ON posts.id = reports.post_id
       JOIN org_projects AS projects ON projects.id = posts.project_id
       JOIN "user" AS authors ON authors.id = posts.author_id
       LEFT JOIN "user" AS owners ON owners.id = projects.created_by
       LEFT JOIN post_comments AS comments ON comments.id = reports.comment_id
       LEFT JOIN "user" AS commenters ON commenters.id = comments.author_id
       WHERE reports.state = 'open' ORDER BY reports.created_at LIMIT 500`,
    )
    .all<{
      id: string;
      post_id: string;
      comment_id: string | null;
      reason: ReportReason;
      note: string | null;
      automatic: number;
      created_at: number;
      project_name: string;
      owner_username: string | null;
      project_slug: string | null;
      site_url: string;
      status: string;
      hidden_reason: string | null;
      description: string | null;
      author_id: string;
      author_username: string | null;
      author_name: string;
      author_email: string;
      showcase_paused_at: number | null;
      comment_body: string | null;
      comment_status: string | null;
      commenter_username: string | null;
      commenter_name: string | null;
    }>();
  const items = new Map<string, ReportedItem>();
  for (const row of results) {
    const key = `${row.post_id}:${row.comment_id ?? ''}`;
    let item = items.get(key);
    if (!item) {
      item = {
        postId: row.post_id,
        commentId: row.comment_id,
        reports: [],
        post: {
          title: row.project_name,
          path: row.owner_username && row.project_slug ? `/${row.owner_username}/${row.project_slug}` : null,
          siteUrl: row.site_url,
          status: row.status,
          hiddenReason: row.hidden_reason,
          description: row.description,
          author: {
            id: row.author_id,
            username: row.author_username,
            name: row.author_name,
            email: row.author_email,
            paused: row.showcase_paused_at !== null,
          },
        },
        comment:
          row.comment_id && row.comment_body !== null
            ? {
                body: row.comment_body,
                status: row.comment_status ?? 'visible',
                author: { username: row.commenter_username, name: row.commenter_name ?? 'Someone' },
              }
            : null,
      };
      items.set(key, item);
    }
    item.reports.push({
      id: row.id,
      reason: row.reason,
      note: row.note,
      automatic: row.automatic === 1,
      createdAt: row.created_at,
    });
  }
  return [...items.values()].sort((first, second) => second.reports.length - first.reports.length);
}

const REASON_WORDS = {
  scam_or_phishing: 'a scam',
  sexual: 'sexual content',
  violent_or_hateful: 'violent or hateful',
  copied_without_permission: 'copied without permission',
  spam: 'spam',
  other: 'breaking CloudChef’s terms',
} satisfies Record<ReportReason, string>;

function reasonWords(reason: ReportReason): string {
  return REASON_WORDS[reason];
}

/** What an operator decided about a reported project or comment. */
export type ReportDecision = 'dismiss' | 'remove' | 'pause_author';

/**
 * Decides the open reports of one project or comment. Dismissing restores what reports held. Removing hides the public
 * listing or deletes a comment; `REMOVALS_TO_PAUSE` removals pause the owner's public profile.
 */
export async function decideReports(
  db: D1Database,
  args: { postId: string; commentId: string | null; operatorId: string; decision: ReportDecision; now?: number },
): Promise<{ removedPostAuthor: { email: string; name: string; title: string; reason: string } | null }> {
  const now = args.now ?? Date.now();
  const open = await db
    .prepare(
      `SELECT reason FROM post_reports WHERE post_id = ?1 AND comment_id IS ?2 AND state = 'open'
       ORDER BY automatic DESC, created_at LIMIT 1`,
    )
    .bind(args.postId, args.commentId)
    .first<{ reason: ReportReason }>();
  const closeReports = db
    .prepare(
      `UPDATE post_reports SET state = ?3, decided_by = ?4, decided_at = ?5
       WHERE post_id = ?1 AND comment_id IS ?2 AND state = 'open'`,
    )
    .bind(args.postId, args.commentId, args.decision === 'dismiss' ? 'dismissed' : 'actioned', args.operatorId, now);
  const recount = db
    .prepare(
      `UPDATE posts SET comment_count = (SELECT COUNT(*) FROM post_comments WHERE post_id = ?1 AND status = 'visible')
       WHERE id = ?1`,
    )
    .bind(args.postId);
  const post = await db
    .prepare(
      `SELECT posts.author_id, authors.email, authors.name, projects.name AS title FROM posts
       JOIN "user" AS authors ON authors.id = posts.author_id
       JOIN org_projects AS projects ON projects.id = posts.project_id WHERE posts.id = ?`,
    )
    .bind(args.postId)
    .first<{ author_id: string; email: string; name: string; title: string }>();
  if (!post) {
    throw new ShowcaseError('That project isn’t on CloudChef any more.', 404);
  }
  const reason = reasonWords(open?.reason ?? 'other');

  if (args.decision === 'dismiss') {
    await db.batch([
      closeReports,
      args.commentId
        ? db
            .prepare(`UPDATE post_comments SET status = 'visible' WHERE id = ? AND status = 'held'`)
            .bind(args.commentId)
        : db
            .prepare(
              `UPDATE posts SET status = 'visible', hidden_reason = NULL, updated_at = ?2
               WHERE id = ?1 AND status = 'hidden' AND hidden_reason = 'reported'`,
            )
            .bind(args.postId, now),
      recount,
    ]);
    return { removedPostAuthor: null };
  }

  if (args.decision === 'pause_author') {
    await db.batch([
      closeReports,
      db.prepare('UPDATE "user" SET showcase_paused_at = ? WHERE id = ?').bind(now, post.author_id),
    ]);
    return { removedPostAuthor: null };
  }

  if (args.commentId) {
    const comment = await db
      .prepare('SELECT author_id FROM post_comments WHERE id = ?')
      .bind(args.commentId)
      .first<{ author_id: string }>();
    const tell = comment
      ? notify(db, {
          userId: comment.author_id,
          kind: 'comment_removed',
          actorId: null,
          postId: args.postId,
          detail: reason,
        })
      : null;
    await db.batch([
      closeReports,
      db
        .prepare(`UPDATE post_comments SET status = 'removed', body = '-', long_body = NULL WHERE id = ?`)
        .bind(args.commentId),
      recount,
      ...(tell ? [tell] : []),
    ]);
    return { removedPostAuthor: null };
  }

  const tell = notify(db, {
    userId: post.author_id,
    kind: 'post_removed',
    actorId: null,
    postId: args.postId,
    detail: reason,
  });
  await db.batch([
    closeReports,
    db
      .prepare(`UPDATE posts SET status = 'removed', hidden_reason = NULL, updated_at = ?2 WHERE id = ?1`)
      .bind(args.postId, now),
    ...(tell ? [tell] : []),
  ]);
  const removals = await db
    .prepare(`SELECT COUNT(*) AS count FROM posts WHERE author_id = ? AND status = 'removed'`)
    .bind(post.author_id)
    .first<{ count: number }>();
  if ((removals?.count ?? 0) >= REMOVALS_TO_PAUSE) {
    await db
      .prepare('UPDATE "user" SET showcase_paused_at = ? WHERE id = ? AND showcase_paused_at IS NULL')
      .bind(now, post.author_id)
      .run();
  }
  return { removedPostAuthor: { email: post.email, name: post.name, title: post.title, reason } };
}

/** Lifts the pause on a person's profile page. */
export async function unpausePerson(db: D1Database, userId: string): Promise<void> {
  await db.prepare('UPDATE "user" SET showcase_paused_at = NULL WHERE id = ?').bind(userId).run();
}

// ---------------------------------------------------------------------------------------------------------------
// Account export
// ---------------------------------------------------------------------------------------------------------------

type ExportedPostRow = {
  id: string;
  project_id: string;
  site_url: string;
  status: string;
  hidden_reason: string | null;
  published_count: number;
  comment_count: number;
  copy_count: number;
  created_at: number;
  updated_at: number;
};

type ExportedCommentRow = {
  id: string;
  post_id: string;
  body: string;
  status: string;
  created_at: number;
};

/**
 * Everything of a person's public profile and comments, for their account export. When `rowLimit` is passed (from
 * `account-export.ts`), bounds each list to the newest page and reports `postsTotal`/`postsTruncated` and
 * `commentsTotal`/`commentsTruncated` alongside so truncation is never silent.
 */
export async function exportShowcase(db: D1Database, userId: string, rowLimit?: number) {
  const limitClause = rowLimit !== undefined ? ' LIMIT ?' : '';
  const bindings: (string | number)[] = rowLimit !== undefined ? [userId, rowLimit] : [userId];
  const [profile, posts, comments] = await Promise.all([
    db.prepare('SELECT bio, showcase_paused_at FROM "user" WHERE id = ?').bind(userId).first(),
    db
      .prepare(
        `SELECT posts.id, posts.project_id, posts.site_url, posts.status, posts.hidden_reason,
           posts.published_count, posts.comment_count, posts.copy_count, posts.created_at, posts.updated_at,
           COUNT(*) OVER () AS total_rows
         FROM posts WHERE author_id = ? ORDER BY created_at DESC${limitClause}`,
      )
      .bind(...bindings)
      .all<ExportedPostRow & { total_rows: number }>(),
    db
      .prepare(
        `SELECT id, post_id, COALESCE(long_body, body) AS body, status, created_at,
           COUNT(*) OVER () AS total_rows
         FROM post_comments WHERE author_id = ? ORDER BY created_at DESC${limitClause}`,
      )
      .bind(...bindings)
      .all<ExportedCommentRow & { total_rows: number }>(),
  ]);
  const postsTotal = posts.results[0]?.total_rows ?? 0;
  const exportedPosts: ExportedPostRow[] = posts.results.map(({ total_rows: _total, ...row }) => row);
  const commentsTotal = comments.results[0]?.total_rows ?? 0;
  const exportedComments: ExportedCommentRow[] = comments.results.map(({ total_rows: _total, ...row }) => row);
  return {
    profile,
    posts: exportedPosts,
    postsTotal,
    postsTruncated: postsTotal > exportedPosts.length,
    comments: exportedComments,
    commentsTotal,
    commentsTruncated: commentsTotal > exportedComments.length,
  };
}
