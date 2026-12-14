import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import {
  POST_MOVE_INTERVAL_MS,
  REPORTS_TO_HOLD,
  decideReports,
  ensureProjectThreadAnchor,
  fileReport,
  findPerson,
  findProjectByAddress,
  listExploreProjects,
  listFeaturedProjects,
  listNotifications,
  listPersonProjects,
  readShowcaseViewer,
  recordCopy,
  recordPublication,
  toggleFollowUser,
  toggleProjectLike,
} from './posts.server';
import { setProjectPinned } from './org-projects.server';
import { listThreadsByProject, startThreadOnProject } from './post-threads.server';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const COMMIT_C = 'c'.repeat(40);
const DAY = 24 * 60 * 60_000;

/** Sara's public shipped project, public code-only project, and private project; plus Ben and Mira. */
function seeded() {
  const { database, db } = controlPlaneDatabase();
  const old = Date.now() - 30 * DAY;
  database.exec(`
    INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, username) VALUES
      ('sara', 'Sara', 'sara@example.test', 1, ${old}, ${old}, 'sara'),
      ('ben', 'Ben', 'ben@example.test', 1, ${old}, ${old}, 'ben'),
      ('mira', 'Mira', 'mira@example.test', 1, ${old}, ${old}, 'mira');
    INSERT INTO cloudflare_connections (id, user_id, account_id, status, created_at, updated_at)
      VALUES ('sara-account', 'sara', 'account', 'active', 1, 1);
    INSERT INTO org_projects (id, connection_id, name, slug, description, artifact_repo, created_from, visibility, created_by,
      site_url, created_at) VALUES
      ('recipes', 'sara-account', 'Recipe Box', 'recipe-box', 'Family dinner planner', 't-recipes', 'zip', 'public', 'sara',
        'https://recipes.example.workers.dev', 1),
      ('cli-tool', 'sara-account', 'CLI Tool', 'cli-tool', 'A code-only CLI utility', 't-cli', 'zip', 'public', 'sara',
        NULL, 2),
      ('diary', 'sara-account', 'Diary', 'diary', NULL, 't-diary', 'zip', 'private', 'sara',
        'https://diary.example.workers.dev', 3);
  `);
  return { database, db };
}

function postOf(database: DatabaseSync, projectId: string) {
  // SAFETY: the columns selected are exactly these, of the posts table this test's migrations made.
  return database
    .prepare('SELECT id, status, hidden_reason, commit_sha, shown_at, published_count FROM posts WHERE project_id = ?')
    .get(projectId) as
    | {
        id: string;
        status: string;
        hidden_reason: string | null;
        commit_sha: string;
        shown_at: number;
        published_count: number;
      }
    | undefined;
}

describe('recordPublication', () => {
  it('records a publication once per project, attributing the pusher, including private projects', async () => {
    const { database, db } = seeded();
    database.exec(`INSERT INTO project_main_pushes (id, project_id, pushed_by, old_commit, new_commit, pushed_at)
      VALUES ('push', 'recipes', 'ben', NULL, '${COMMIT_A}', 1)`);

    const first = await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const again = await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const diary = await recordPublication(db, { projectId: 'diary', commit: COMMIT_A, by: 'sara', siteUrl: null });

    expect(first).toMatchObject({ kind: 'created', isPublic: true });
    expect(again.kind).toBe('unchanged');
    expect(diary).toMatchObject({ kind: 'created', isPublic: false });
    expect(database.prepare('SELECT author_id, site_url FROM posts ORDER BY site_url DESC').all()).toEqual([
      { author_id: 'ben', site_url: 'https://recipes.example.workers.dev' },
      { author_id: 'sara', site_url: 'https://diary.example.workers.dev' },
    ]);
  });

  it('updates the anchor on later ships, bumping shown_at at most once a day', async () => {
    const { database, db } = seeded();
    const start = Date.now();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null, now: start });
    await recordPublication(db, {
      projectId: 'recipes',
      commit: COMMIT_B,
      by: 'sara',
      siteUrl: null,
      now: start + 60_000,
    });
    expect(postOf(database, 'recipes')).toMatchObject({ commit_sha: COMMIT_B, shown_at: start, published_count: 2 });

    const later = start + POST_MOVE_INTERVAL_MS + 1;
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_C, by: 'sara', siteUrl: null, now: later });
    expect(postOf(database, 'recipes')).toMatchObject({ commit_sha: COMMIT_C, shown_at: later, published_count: 3 });
  });
});

describe('code-first public projects and profiles', () => {
  it('shows public shipped AND code-only projects on the owner profile and project address, hiding private ones from outsiders', async () => {
    const { database, db } = seeded();

    expect((await findPerson(db, 'sara'))?.projects).toBe(2);
    expect(await findPerson(db, 'ben')).toBeNull();

    const listed = await listPersonProjects(db, 'sara');
    expect(listed.projects.map((project) => project.slug)).toEqual(['cli-tool', 'recipe-box']);
    // Signed-in owner sees their own private projects too; another signed-in user does not.
    const listedForOwner = await listPersonProjects(db, 'sara', null, 'sara');
    expect(listedForOwner.projects.map((project) => project.slug)).toEqual(['diary', 'cli-tool', 'recipe-box']);
    expect(listedForOwner.projects.find((project) => project.slug === 'diary')?.isPublic).toBe(false);
    const listedForOther = await listPersonProjects(db, 'sara', null, 'ben');
    expect(listedForOther.projects.map((project) => project.slug)).toEqual(['cli-tool', 'recipe-box']);
    expect(listed.projects.find((project) => project.slug === 'cli-tool')).toMatchObject({
      name: 'CLI Tool',
      description: 'A code-only CLI utility',
      siteUrl: null,
      isPublic: true,
    });
    // Nothing private about the person reaches the public view.
    expect(JSON.stringify(listed)).not.toContain('sara@example.test');

    // Public code-only project resolves without any prior publication.
    const cliPage = await findProjectByAddress(db, 'sara', 'cli-tool');
    expect(cliPage).toMatchObject({ id: 'cli-tool', slug: 'cli-tool', siteUrl: null, isPublic: true });

    // Private projects are hidden from outsiders and visible to the owner or shared members.
    expect(await findProjectByAddress(db, 'sara', 'diary')).toBeNull();
    expect(await findProjectByAddress(db, 'sara', 'diary', 'ben')).toBeNull();
    expect(await findProjectByAddress(db, 'sara', 'diary', 'sara')).toMatchObject({
      id: 'diary',
      slug: 'diary',
      isPublic: false,
    });

    database.exec(
      `INSERT INTO organization_members (org_id, user_id, role, joined_at, drafts_allowed)
         SELECT org_id, 'ben', 'member', 1, 0 FROM org_projects WHERE id = 'diary';
       INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES ('diary', 'ben', 'view', 1)`,
    );
    expect((await findProjectByAddress(db, 'sara', 'diary', 'ben'))?.id).toBe('diary');

    // Making both public projects private removes the public profile again.
    database.exec(`UPDATE org_projects SET visibility = 'private' WHERE id IN ('recipes', 'cli-tool')`);
    expect((await listPersonProjects(db, 'sara')).projects).toEqual([]);
    expect(await findPerson(db, 'sara')).toBeNull();
  });

  it('starts comment threads lazily on code-only projects that have never shipped', async () => {
    const { database, db } = seeded();
    expect(postOf(database, 'cli-tool')).toBeUndefined();

    const started = await startThreadOnProject(db, {
      userId: 'ben',
      projectId: 'cli-tool',
      body: 'Could we add a --json flag?',
    });
    expect(started.thread.first.body).toBe('Could we add a --json flag?');
    expect(postOf(database, 'cli-tool')).toBeDefined();

    const listed = await listThreadsByProject(db, 'cli-tool', 'sara');
    expect(listed.threads).toHaveLength(1);
    expect(listed.threads[0]?.first.body).toBe('Could we add a --json flag?');
    expect((await findProjectByAddress(db, 'sara', 'cli-tool'))?.commentCount).toBe(1);
  });

  it('notifies the author on a remix copy', async () => {
    const { db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    await recordCopy(db, { sourceProjectId: 'recipes', copierId: 'mira' });

    const notifications = await listNotifications(db, 'sara');
    expect(notifications.map((item) => [item.kind, item.actor?.name])).toEqual([['project_copied', 'Mira']]);
  });

  it('attaches public remix lineage on a person’s projects and project page', async () => {
    const { db, database } = seeded();
    database.exec(`
      INSERT INTO org_projects (id, connection_id, name, slug, description, artifact_repo, created_from, copied_from, visibility, created_by, created_at)
      VALUES ('remix-1', 'sara-account', 'Vegan Recipes', 'vegan-recipes', 'Plant-based edition', 'p-remix-1', 'copy', 'recipes', 'public', 'ben', 200);
    `);

    const page = await listPersonProjects(db, 'ben');
    expect(page.projects).toHaveLength(1);
    expect(page.projects[0]?.name).toBe('Vegan Recipes');
    expect(page.projects[0]?.remixedFrom).toEqual({
      title: 'Recipe Box',
      path: '/sara/recipe-box',
      username: 'sara',
    });
    expect((await findProjectByAddress(db, 'ben', 'vegan-recipes'))?.remixedFrom).toEqual({
      title: 'Recipe Box',
      path: '/sara/recipe-box',
      username: 'sara',
    });
  });
});

describe('reports', () => {
  it('takes a report of a private project only from someone who may view it', async () => {
    const { db } = seeded();
    const postId = (await ensureProjectThreadAnchor(db, 'diary'))!;
    const report = (reporterId: string | null) =>
      fileReport(db, {
        postId,
        commentId: null,
        reporterId,
        reporterIpHash: 'ip',
        reason: 'spam',
        note: null,
      });
    await expect(report('ben')).rejects.toMatchObject({ status: 404 });
    await expect(report(null)).rejects.toMatchObject({ status: 404 });
    await expect(report('sara')).resolves.toEqual({ held: false });
  });

  it(`holds a project anchor after ${REPORTS_TO_HOLD} people report it, and an operator's removal takes it down`, async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    const report = (reporter: { reporterId: string | null; reporterIpHash: string | null }) =>
      fileReport(db, { postId, commentId: null, reason: 'scam_or_phishing', note: null, ...reporter });

    expect(await report({ reporterId: 'ben', reporterIpHash: 'ip-1' })).toEqual({ held: false });
    // The same visitor twice is one person.
    expect(await report({ reporterId: null, reporterIpHash: 'ip-2' })).toEqual({ held: false });
    expect(await report({ reporterId: null, reporterIpHash: 'ip-2' })).toEqual({ held: false });
    expect(await report({ reporterId: 'mira', reporterIpHash: 'ip-3' })).toEqual({ held: true });
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'hidden', hidden_reason: 'reported' });

    const decided = await decideReports(db, { postId, commentId: null, operatorId: 'ben', decision: 'remove' });
    expect(decided.removedPostAuthor).toEqual({
      email: 'sara@example.test',
      name: 'Sara',
      title: 'Recipe Box',
      reason: 'a scam',
    });
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'removed' });
    // The next publish doesn't re-show a removed anchor.
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_B, by: 'sara', siteUrl: null });
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'removed', commit_sha: COMMIT_A });
    expect((await listNotifications(db, 'sara'))[0]).toMatchObject({ kind: 'post_removed', detail: 'a scam' });
  });

  it('limits a visitor’s reports per day', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    const report = () =>
      fileReport(db, { postId, commentId: null, reporterId: null, reporterIpHash: 'ip', reason: 'spam', note: null });
    for (let count = 0; count < 5; count += 1) {
      await report();
    }
    await expect(report()).rejects.toMatchObject({ status: 429 });
  });

  it('holds a reported comment, and dismissing shows it again', async () => {
    const { database, db } = seeded();
    const started = await startThreadOnProject(db, { userId: 'ben', projectId: 'recipes', body: 'Nice <b>work</b>' });
    const postId = started.postId;
    const comment = started.thread.first;
    expect(comment.body).toBe('Nice <b>work</b>');
    for (const ip of ['a', 'b', 'c']) {
      await fileReport(db, {
        postId,
        commentId: comment.id,
        reporterId: null,
        reporterIpHash: ip,
        reason: 'spam',
        note: null,
      });
    }
    expect(database.prepare('SELECT status FROM post_comments').get()).toEqual({ status: 'held' });
    expect(database.prepare('SELECT comment_count FROM posts').get()).toEqual({ comment_count: 0 });
    await decideReports(db, { postId, commentId: comment.id, operatorId: 'mira', decision: 'dismiss' });
    expect(database.prepare('SELECT status FROM post_comments').get()).toEqual({ status: 'visible' });
    expect(database.prepare('SELECT comment_count FROM posts').get()).toEqual({ comment_count: 1 });
  });
});

describe('likes, follows, pins, and explore feeds', () => {
  it('toggles likes on public projects, syncs like_count, and rejects private projects', async () => {
    const { db } = seeded();

    expect(await toggleProjectLike(db, { projectId: 'recipes', userId: 'ben' })).toEqual({ liked: true, likeCount: 1 });
    expect(await toggleProjectLike(db, { projectId: 'recipes', userId: 'mira' })).toEqual({
      liked: true,
      likeCount: 2,
    });
    expect(await toggleProjectLike(db, { projectId: 'recipes', userId: 'ben' })).toEqual({
      liked: false,
      likeCount: 1,
    });
    await expect(toggleProjectLike(db, { projectId: 'diary', userId: 'ben' })).rejects.toMatchObject({ status: 404 });

    const viewer = await readShowcaseViewer(db, { userId: 'mira', projectIds: ['recipes', 'cli-tool'] });
    expect(viewer.liked).toEqual(['recipes']);
  });

  it('toggles creator follows, blocks self-follow, and populates the Following explore feed', async () => {
    const { db } = seeded();

    await expect(toggleFollowUser(db, { followerId: 'sara', targetUsername: 'sara' })).rejects.toMatchObject({
      status: 400,
    });
    expect(await toggleFollowUser(db, { followerId: 'ben', targetUsername: 'sara' })).toEqual({
      following: true,
      followers: 1,
    });
    expect((await findPerson(db, 'sara'))?.followers).toBe(1);

    const viewer = await readShowcaseViewer(db, {
      userId: 'ben',
      projectIds: ['recipes'],
      profileUsernames: ['sara'],
    });
    expect(viewer.following).toEqual(['sara']);

    const followingFeed = await listExploreProjects(db, { sort: 'following', viewerId: 'ben' });
    expect(followingFeed.projects.map((project) => project.slug)).toEqual(['cli-tool', 'recipe-box']);

    const emptyFollowing = await listExploreProjects(db, { sort: 'following', viewerId: 'mira' });
    expect(emptyFollowing.projects).toEqual([]);

    expect(await toggleFollowUser(db, { followerId: 'ben', targetUsername: 'sara' })).toEqual({
      following: false,
      followers: 0,
    });
  });

  it('sorts pinned projects first on profiles, ranks Popular explore by likes + remixes, and highlights live apps on featured', async () => {
    const { database, db } = seeded();
    await setProjectPinned(db, 'recipes', true);

    const pinnedFirst = await listPersonProjects(db, 'sara');
    expect(pinnedFirst.projects.map((project) => ({ slug: project.slug, pinned: project.pinned }))).toEqual([
      { slug: 'recipe-box', pinned: true },
      { slug: 'cli-tool', pinned: false },
    ]);

    await toggleProjectLike(db, { projectId: 'recipes', userId: 'ben' });
    await toggleProjectLike(db, { projectId: 'recipes', userId: 'mira' });
    database.exec(
      `UPDATE org_projects SET cover_key = 'covers/recipes/11111111-1111-4111-8111-111111111111.webp' WHERE id = 'recipes'`,
    );

    const popular = await listExploreProjects(db, { sort: 'popular', viewerId: null });
    expect(popular.projects[0]).toMatchObject({
      slug: 'recipe-box',
      likeCount: 2,
      coverUrl: '/media/covers/recipes/11111111-1111-4111-8111-111111111111.webp',
    });

    const featured = await listFeaturedProjects(db, 6);
    expect(featured[0]?.slug).toBe('recipe-box');
  });

  it('filters explore projects by search query across title, description, and username while escaping LIKE wildcards', async () => {
    const { database, db } = seeded();
    database.exec(`UPDATE org_projects SET description = 'Seasonal soup & 100% homemade pasta' WHERE id = 'recipes'`);

    const byDesc = await listExploreProjects(db, { sort: 'latest', viewerId: null, query: 'homemade' });
    expect(byDesc.projects.map((project) => project.slug)).toEqual(['recipe-box']);

    const byOwner = await listExploreProjects(db, { sort: 'latest', viewerId: null, query: 'sara' });
    expect(byOwner.projects.map((project) => project.slug)).toEqual(['cli-tool', 'recipe-box']);

    // Literal '%' must not match every project as an unescaped SQL LIKE wildcard.
    const percentOnly = await listExploreProjects(db, { sort: 'latest', viewerId: null, query: '%' });
    expect(percentOnly.projects.map((project) => project.slug)).toEqual(['recipe-box']);

    const noMatch = await listExploreProjects(db, { sort: 'latest', viewerId: null, query: 'nonexistent-app' });
    expect(noMatch.projects).toEqual([]);
  });
});
