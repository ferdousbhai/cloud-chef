import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import {
  POST_MOVE_INTERVAL_MS,
  announcePost,
  followsAnyone,
  REPORTS_TO_HOLD,
  decideReports,
  deletePost,
  fileReport,
  findPerson,
  findPostByAddress,
  forgetMediaOfPrivateProject,
  listExplorePosts,
  listFollowedPosts,
  listFollowPeople,
  listNotifications,
  listPopularHashtags,
  listPublicProjectScreenshots,
  mediaToServe,
  pendingMediaDeletions,
  recordCopy,
  recordPublication,
  setFollowing,
  setLiked,
  setPostCaption,
  setPostShown,
  ShowcaseError,
} from './posts.server';
import { startThread } from './post-threads.server';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const COMMIT_C = 'c'.repeat(40);
const DAY = 24 * 60 * 60_000;

/** Sara's public project, a private one, and Ben, who isn't a member of anything; all a month old. */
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
    INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, visibility, created_by,
      site_url, created_at) VALUES
      ('recipes', 'sara-account', 'Recipe Box', 'recipe-box', 't-recipes', 'zip', 'public', 'sara',
        'https://recipes.example.workers.dev', 1),
      ('diary', 'sara-account', 'Diary', 'diary', 't-diary', 'zip', 'private', 'sara',
        'https://diary.example.workers.dev', 2);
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
  it('posts a project once, on the page of whoever pushed the commit, a private one too', async () => {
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

  it('updates the one post on a later publish, moving it up the feed at most once a day', async () => {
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

  it('keeps a post its author hid hidden, and a project made private keeps its post', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    await setPostShown(db, { postId, userId: 'sara', shown: false });
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_B, by: 'sara', siteUrl: null });
    expect(postOf(database, 'recipes')).toMatchObject({
      status: 'hidden',
      hidden_reason: 'author',
      commit_sha: COMMIT_B,
    });

    await setPostShown(db, { postId, userId: 'sara', shown: true });
    database.exec(`UPDATE org_projects SET visibility = 'private' WHERE id = 'recipes'`);
    await forgetMediaOfPrivateProject(db, 'recipes');
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'visible', hidden_reason: null });

    database.exec(`UPDATE org_projects SET visibility = 'public' WHERE id = 'recipes'`);
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_C, by: 'sara', siteUrl: null });
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'visible', hidden_reason: null });
  });
});

describe('showing posts', () => {
  it('shows only what anyone may see, and a private project’s post only to who may view it, without media', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    database.exec(`INSERT INTO post_media (id, post_id, kind, origin, r2_key, content_type, bytes, state, created_at)
      VALUES ('00000000-0000-4000-8000-000000000001', '${postId}', 'screenshot', 'automatic', 'posts/x/shot.webp',
        'image/webp', 10, 'ready', 1)`);

    expect((await findPostByAddress(db, 'sara', 'recipe-box')).post?.screenshot?.url).toBe(
      '/media/00000000-0000-4000-8000-000000000001.webp',
    );
    expect((await listPublicProjectScreenshots(db, ['recipes'])).get('recipes')).toBe(
      '/media/00000000-0000-4000-8000-000000000001.webp',
    );
    expect((await findPerson(db, 'sara'))?.posts).toBe(1);
    expect(await mediaToServe(db, '00000000-0000-4000-8000-000000000001')).not.toBeNull();
    // Nothing private about the person reaches the public view.
    expect(JSON.stringify(await listExplorePosts(db))).not.toContain('sara@example.test');

    database.exec(`UPDATE org_projects SET visibility = 'private' WHERE id = 'recipes'`);
    await forgetMediaOfPrivateProject(db, 'recipes');
    expect((await listPublicProjectScreenshots(db, ['recipes'])).size).toBe(0);
    expect((await listExplorePosts(db)).posts).toEqual([]);
    expect((await findPerson(db, 'sara'))?.posts ?? 0).toBe(0);
    expect(await mediaToServe(db, '00000000-0000-4000-8000-000000000001')).toBeNull();
    expect(await pendingMediaDeletions(db)).toEqual(['posts/x/shot.webp']);
    // Nobody signed in, and Ben, who has no access, find nothing there; Sara, its owner, finds its post.
    expect(await findPostByAddress(db, 'sara', 'recipe-box')).toEqual({ post: null, project: null });
    expect(await findPostByAddress(db, 'sara', 'recipe-box', 'ben')).toEqual({ post: null, project: null });
    const own = await findPostByAddress(db, 'sara', 'recipe-box', 'sara');
    expect(own.project).toMatchObject({ slug: 'recipe-box', isPublic: false });
    expect(own.post).toMatchObject({ id: postId, screenshot: null });
    // Ben once added to the project: he sees it too.
    database.exec(
      `INSERT INTO organization_members (org_id, user_id, role, joined_at, drafts_allowed)
         SELECT org_id, 'ben', 'member', 1, 0 FROM org_projects WHERE id = 'recipes';
       INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES ('recipes', 'ben', 'view', 1)`,
    );
    expect((await findPostByAddress(db, 'sara', 'recipe-box', 'ben')).post?.id).toBe(postId);
  });

  it('takes a report of a private project’s post only from someone who may view it', async () => {
    const { db } = seeded();
    const post = (await findPostByAddress(db, 'sara', 'diary', 'sara')).post!;
    const report = (reporterId: string | null) =>
      fileReport(db, {
        postId: post.id,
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

  it('gives a private project published before it could post its post on a member’s first visit', async () => {
    const { db } = seeded();
    const found = await findPostByAddress(db, 'sara', 'diary', 'sara');
    expect(found.post).toMatchObject({ title: 'Diary', siteUrl: 'https://diary.example.workers.dev' });
    expect((await findPostByAddress(db, 'sara', 'diary', 'ben')).post).toBeNull();
  });

  it('lets only the people who manage a post hide or delete it', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    await expect(setPostShown(db, { postId, userId: 'ben', shown: false })).rejects.toBeInstanceOf(ShowcaseError);
    await expect(deletePost(db, { postId, userId: 'ben' })).rejects.toBeInstanceOf(ShowcaseError);
    await deletePost(db, { postId, userId: 'sara' });
    expect(postOf(database, 'recipes')).toBeUndefined();
  });
});

describe('people’s pages', () => {
  it('shows nobody until they have a post anyone may see, and hides them again when it goes', async () => {
    const { database, db } = seeded();
    expect(await findPerson(db, 'sara')).toBeNull();
    expect(await findPerson(db, 'ben')).toBeNull();

    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    expect(await findPerson(db, 'sara')).toMatchObject({ username: 'sara', name: 'Sara', posts: 1 });

    const postId = postOf(database, 'recipes')!.id;
    await setPostShown(db, { postId, userId: 'sara', shown: false });
    expect(await findPerson(db, 'sara')).toBeNull();
  });

  it('never counts or lists a follower with no page of their own, and nobody can follow someone with none', async () => {
    const { database, db } = seeded();
    database.exec(`INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, visibility,
      created_by, site_url, created_at) VALUES ('portfolio', 'sara-account', 'Portfolio', 'portfolio', 't-portfolio',
      'zip', 'public', 'mira', 'https://portfolio.example.workers.dev', 3)`);
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    await recordPublication(db, { projectId: 'portfolio', commit: COMMIT_A, by: 'mira', siteUrl: null });

    // Ben has posted nothing: following Sara is his to do, but nobody else learns of him.
    expect(await setFollowing(db, { userId: 'ben', username: 'sara', follow: true })).toEqual({
      following: true,
      followers: 0,
    });
    expect(await setFollowing(db, { userId: 'mira', username: 'sara', follow: true })).toEqual({
      following: true,
      followers: 1,
    });
    expect(await findPerson(db, 'sara')).toMatchObject({ followers: 1, following: 0 });
    expect(await listFollowPeople(db, 'sara', 'followers')).toEqual([{ username: 'mira', name: 'Mira', image: null }]);
    expect(JSON.stringify(await findPerson(db, 'sara'))).not.toContain('Ben');

    await expect(setFollowing(db, { userId: 'sara', username: 'ben', follow: true })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('follows and likes', () => {
  it('shows a follower what the people they follow made, and tells the author once of a follow, a like and a copy', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;

    expect((await listFollowedPosts(db, 'ben')).posts).toEqual([]);
    expect(await followsAnyone(db, 'ben')).toBe(false);
    await setFollowing(db, { userId: 'ben', username: 'sara', follow: true });
    expect(await followsAnyone(db, 'ben')).toBe(true);
    await setFollowing(db, { userId: 'ben', username: 'sara', follow: false });
    await setFollowing(db, { userId: 'ben', username: 'sara', follow: true });
    expect((await listFollowedPosts(db, 'ben')).posts.map((post) => post.id)).toEqual([postId]);

    expect(await setLiked(db, { userId: 'ben', postId, like: true })).toEqual({ liked: true, likeCount: 1 });
    expect(await setLiked(db, { userId: 'ben', postId, like: true })).toEqual({ liked: true, likeCount: 1 });
    await setLiked(db, { userId: 'mira', postId, like: true });
    await recordCopy(db, { sourceProjectId: 'recipes', copierId: 'mira' });

    const notifications = await listNotifications(db, 'sara');
    expect(notifications.map((item) => [item.kind, item.actor?.name, item.others])).toEqual([
      ['project_copied', 'Mira', 0],
      ['post_liked', 'Mira', 1],
      ['new_follower', 'Ben', 0],
    ]);
    await expect(setFollowing(db, { userId: 'sara', username: 'sara', follow: true })).rejects.toThrow(
      'You can’t follow yourself.',
    );
  });

  it('tells the people who follow someone of a new post, once, and never of a private one', async () => {
    const { database, db } = seeded();
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const first = postOf(database, 'recipes')!.id;
    await setFollowing(db, { userId: 'ben', username: 'sara', follow: true });
    const told = async () =>
      (await listNotifications(db, 'ben')).map((item) => [item.kind, item.actor?.name, item.projectName]);

    // Ben followed after it was first seen; a post announces once, whoever follows later.
    expect(await announcePost(db, first)).toBe(1);
    expect(await announcePost(db, first)).toBe(0);
    expect(await told()).toEqual([['followed_posted', 'Sara', 'Recipe Box']]);

    await recordPublication(db, { projectId: 'diary', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const diary = postOf(database, 'diary')!.id;
    expect(await announcePost(db, diary)).toBe(0);
    // Made public, its next publish announces it.
    database.exec(`UPDATE org_projects SET visibility = 'public' WHERE id = 'diary'`);
    expect(await announcePost(db, diary)).toBe(1);
    expect(await told()).toEqual([
      ['followed_posted', 'Sara', 'Diary'],
      ['followed_posted', 'Sara', 'Recipe Box'],
    ]);
    expect(await listNotifications(db, 'sara')).toHaveLength(1);
  });

  it('keeps a new account’s posts from the people who follow it for its first day', async () => {
    const { database, db } = seeded();
    database.exec(`UPDATE "user" SET createdAt = ${Date.now()} WHERE id = 'sara'`);
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    await setFollowing(db, { userId: 'ben', username: 'sara', follow: true });
    expect((await listFollowedPosts(db, 'ben')).posts).toEqual([]);
    expect((await listExplorePosts(db)).posts).toHaveLength(1);
    expect(await announcePost(db, postOf(database, 'recipes')!.id)).toBe(0);
    database.exec(`UPDATE "user" SET createdAt = ${Date.now() - 2 * DAY} WHERE id = 'sara'`);
    expect(await announcePost(db, postOf(database, 'recipes')!.id)).toBe(1);
  });
});

describe('reports', () => {
  it(`holds a post after ${REPORTS_TO_HOLD} people report it, and an operator's removal takes it down for good`, async () => {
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
    await expect(setPostShown(db, { postId, userId: 'sara', shown: true })).rejects.toBeInstanceOf(ShowcaseError);

    const decided = await decideReports(db, { postId, commentId: null, operatorId: 'ben', decision: 'remove' });
    expect(decided.removedPostAuthor).toEqual({
      email: 'sara@example.test',
      name: 'Sara',
      title: 'Recipe Box',
      reason: 'a scam',
    });
    expect(postOf(database, 'recipes')).toMatchObject({ status: 'removed' });
    // The next publish doesn't post it again.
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
    await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
    const postId = postOf(database, 'recipes')!.id;
    const comment = (await startThread(db, { userId: 'ben', postId, body: 'Nice <b>work</b>' })).first;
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

  it('filters Explore by text query and #hashtag, lists popular hashtags, and attaches public remix lineage', async () => {
    const { db, database } = seeded();
    await recordPublication(db, {
      projectId: 'recipes',
      commit: COMMIT_A,
      by: 'sara',
      siteUrl: 'https://recipes.example',
      now: 100,
    });
    await setPostCaption(db, {
      userId: 'sara',
      postId: postOf(database, 'recipes')!.id,
      caption: 'Family dinner planner #cooking #family',
    });
    database.exec(`
      INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, copied_from, visibility, created_by, created_at)
      VALUES ('remix-1', 'sara-account', 'Vegan Recipes', 'vegan-recipes', 'p-remix-1', 'copy', 'recipes', 'public', 'ben', 200);
    `);
    await recordPublication(db, {
      projectId: 'remix-1',
      commit: COMMIT_B,
      by: 'ben',
      siteUrl: 'https://vegan.example',
      now: 200,
    });
    await setPostCaption(db, {
      userId: 'ben',
      postId: postOf(database, 'remix-1')!.id,
      caption: 'Plant-based edition #cooking #vegan',
    });

    expect(await listPopularHashtags(db)).toEqual(['cooking', 'family', 'vegan']);

    const byTag = await listExplorePosts(db, null, { tag: 'vegan' });
    expect(byTag.posts).toHaveLength(1);
    expect(byTag.posts[0]?.title).toBe('Vegan Recipes');
    expect(byTag.posts[0]?.remixedFrom).toEqual({
      title: 'Recipe Box',
      path: '/sara/recipe-box',
      username: 'sara',
    });

    const byQuery = await listExplorePosts(db, null, { query: 'planner' });
    expect(byQuery.posts.map((post) => post.title)).toEqual(['Recipe Box']);
  });
});
