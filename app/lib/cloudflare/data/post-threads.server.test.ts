import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import { recordPublication } from './posts.server';
import {
  addReply,
  closeThread,
  deleteComment,
  findThreadByNumber,
  listCopies,
  listOwnSuggestableCopies,
  listThreads,
  mentionedUsernames,
  openThreadsOfProjects,
  reopenThread,
  setThreadFollowing,
  setThreadLocked,
  setThreadPinned,
  startThread,
} from './post-threads.server';

const COMMIT_A = 'a'.repeat(40);
const DAY = 24 * 60 * 60_000;

/** Sara's public Recipe Box with a post; Ben and Mira comment; Ben has a public copy of it. */
async function seeded() {
  const { database, db } = controlPlaneDatabase();
  const old = Date.now() - 30 * DAY;
  database.exec(`
    INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, username) VALUES
      ('sara', 'Sara', 'sara@example.test', 1, ${old}, ${old}, 'sara'),
      ('ben', 'Ben', 'ben@example.test', 1, ${old}, ${old}, 'ben'),
      ('mira', 'Mira', 'mira@example.test', 1, ${old}, ${old}, 'mira');
    INSERT INTO cloudflare_connections (id, user_id, account_id, status, created_at, updated_at) VALUES
      ('sara-account', 'sara', 'account', 'active', 1, 1),
      ('ben-account', 'ben', 'account-ben', 'active', 1, 1);
    INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, visibility, created_by,
      site_url, created_at) VALUES
      ('recipes', 'sara-account', 'Recipe Box', 'recipe-box', 't-recipes', 'zip', 'public', 'sara',
        'https://recipes.example.workers.dev', 1);
    INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, copied_from, visibility,
      created_by, site_url, created_at) VALUES
      ('ben-recipes', 'ben-account', 'Ben''s Recipe Box', 'recipe-box', 't-ben', 'copy', 'recipes', 'public', 'ben',
        'https://ben-recipes.example.workers.dev', 2);
  `);
  await recordPublication(db, { projectId: 'recipes', commit: COMMIT_A, by: 'sara', siteUrl: null });
  await recordPublication(db, { projectId: 'ben-recipes', commit: COMMIT_A, by: 'ben', siteUrl: null });
  // SAFETY: the column selected is the posts table's id, of the row this test made.
  const postId = (database.prepare(`SELECT id FROM posts WHERE project_id = 'recipes'`).get() as { id: string }).id;
  return { database, db, postId };
}

function notificationsOf(database: ReturnType<typeof controlPlaneDatabase>['database'], userId: string) {
  return database
    .prepare('SELECT kind, actor_id, detail FROM notifications WHERE user_id = ? ORDER BY rowid')
    .all(userId)
    .map((row) => ({ kind: row.kind, actor_id: row.actor_id, detail: row.detail }));
}

function kindsOf(database: ReturnType<typeof controlPlaneDatabase>['database'], userId: string) {
  return notificationsOf(database, userId).map((row) => row.kind);
}

describe('mentions', () => {
  it('finds usernames and ignores addresses', () => {
    expect(mentionedUsernames('@Sara and @ben-2, mail me at x@y.z, @cloudchef')).toEqual(['sara', 'ben-2']);
  });
});

describe('threads', () => {
  it('numbers threads, keeps replies under them, and tells followers and the mentioned', async () => {
    const { database, db, postId } = await seeded();
    const first = await startThread(db, { userId: 'ben', postId, body: 'The date picker fails on phones' });
    const second = await startThread(db, { userId: 'mira', postId, body: 'Dark mode?' });
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(first.state).toBe('open');
    expect(first.onEarlierVersion).toBe(false);

    await addReply(db, { userId: 'sara', threadId: first.id, body: 'Thanks! @mira, does it fail for you too?' });
    await addReply(db, { userId: 'mira', threadId: first.id, body: 'Yes, same' });

    const { threads, open } = await listThreads(db, postId, 'ben');
    expect(open).toBe(2);
    const listed = threads.find((thread) => thread.id === first.id)!;
    expect(listed.replyCount).toBe(2);
    expect(listed.replies.map((reply) => reply.body)).toEqual([
      'Thanks! @mira, does it fail for you too?',
      'Yes, same',
    ]);
    expect(listed.viewer).toEqual({ following: true, canClose: true, canEdit: false });
    // Sara heard of the new thread; Ben of both replies; Mira of her mention, not of her own reply.
    expect(kindsOf(database, 'sara')).toEqual(['post_commented', 'post_commented', 'comment_replied']);
    expect(kindsOf(database, 'ben')).toEqual(['comment_replied', 'comment_replied']);
    expect(kindsOf(database, 'mira')).toEqual(['comment_mentioned']);
    expect(database.prepare('SELECT comment_count FROM posts WHERE id = ?').get(postId)).toEqual({ comment_count: 4 });
  });

  it('lets the starter and editors close and reopen, and nobody else', async () => {
    const { db, postId } = await seeded();
    const thread = await startThread(db, { userId: 'ben', postId, body: 'Add a print button' });
    const other = await startThread(db, { userId: 'mira', postId, body: 'Print please' });
    await expect(closeThread(db, { userId: 'mira', threadId: thread.id, reason: 'not_planned' })).rejects.toMatchObject(
      { status: 403 },
    );
    const duplicate = await closeThread(db, { userId: 'sara', threadId: other.id, reason: 'duplicate', sameAs: 1 });
    expect(duplicate).toMatchObject({ state: 'closed', closeReason: 'duplicate', sameAs: 1 });
    const closed = await closeThread(db, { userId: 'ben', threadId: thread.id, reason: 'not_planned' });
    expect(closed).toMatchObject({ state: 'closed', closeReason: 'not_planned' });
    expect((await reopenThread(db, { userId: 'ben', threadId: thread.id })).state).toBe('open');
  });

  it('lets only editors lock and pin, and a locked thread takes replies only from them', async () => {
    const { db, postId } = await seeded();
    const thread = await startThread(db, { userId: 'ben', postId, body: 'Hello' });
    await expect(setThreadLocked(db, { userId: 'ben', threadId: thread.id, locked: true })).rejects.toMatchObject({
      status: 403,
    });
    expect((await setThreadLocked(db, { userId: 'sara', threadId: thread.id, locked: true })).locked).toBe(true);
    await expect(addReply(db, { userId: 'mira', threadId: thread.id, body: 'Hi' })).rejects.toMatchObject({
      status: 403,
    });
    await addReply(db, { userId: 'sara', threadId: thread.id, body: 'Locked for now' });
    for (let count = 0; count < 3; count += 1) {
      const each = await startThread(db, { userId: 'mira', postId, body: `Idea ${count}` });
      await setThreadPinned(db, { userId: 'sara', threadId: each.id, pinned: true });
    }
    await expect(setThreadPinned(db, { userId: 'sara', threadId: thread.id, pinned: true })).rejects.toMatchObject({
      status: 409,
    });
    expect((await listThreads(db, postId, null)).threads.slice(0, 3).every((each) => each.pinned)).toBe(true);
  });

  it('mutes a thread so replies no longer notify', async () => {
    const { database, db, postId } = await seeded();
    const thread = await startThread(db, { userId: 'ben', postId, body: 'Hi' });
    await setThreadFollowing(db, { userId: 'ben', threadId: thread.id, follow: false });
    await addReply(db, { userId: 'sara', threadId: thread.id, body: 'Hello Ben' });
    expect(notificationsOf(database, 'ben')).toEqual([]);
  });

  it('deletes a thread with its replies and keeps the count right', async () => {
    const { database, db, postId } = await seeded();
    const thread = await startThread(db, { userId: 'ben', postId, body: 'Hi' });
    await addReply(db, { userId: 'mira', threadId: thread.id, body: 'Hi too' });
    await expect(deleteComment(db, { userId: 'mira', commentId: thread.id })).rejects.toMatchObject({ status: 403 });
    await deleteComment(db, { userId: 'sara', commentId: thread.id });
    expect(database.prepare('SELECT COUNT(*) AS count FROM post_comments').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT comment_count FROM posts WHERE id = ?').get(postId)).toEqual({ comment_count: 0 });
  });
});

describe('copies', () => {
  it('lists public copies and takes a suggestion only from the copy’s maker', async () => {
    const { database, db, postId } = await seeded();
    expect(await listCopies(db, 'recipes', null)).toEqual([
      {
        name: "Ben's Recipe Box",
        path: '/ben/recipe-box',
        author: { username: 'ben', name: 'Ben', image: null },
      },
    ]);
    await expect(
      startThread(db, { userId: 'mira', postId, body: 'Try this', suggestFrom: 'ben-recipes' }),
    ).rejects.toMatchObject({ status: 403 });
    const suggestion = await startThread(db, {
      userId: 'ben',
      postId,
      body: 'I added printing',
      suggestFrom: 'ben-recipes',
    });
    expect(suggestion.kind).toBe('suggestion');
    expect(suggestion.suggestion).toEqual({
      name: "Ben's Recipe Box",
      path: '/ben/recipe-box',
      siteUrl: 'https://ben-recipes.example.workers.dev',
    });
    expect(kindsOf(database, 'sara')).toEqual(['change_suggested']);
  });
});

describe('openThreadsOfProjects', () => {
  it('counts open threads per project, including past 200 project ids', async () => {
    const { db, postId } = await seeded();
    await startThread(db, { userId: 'ben', postId, body: 'One' });
    const closed = await startThread(db, { userId: 'ben', postId, body: 'Two' });
    await closeThread(db, { userId: 'sara', threadId: closed.id, reason: 'not_planned' });
    const manyIds = [...Array.from({ length: 210 }, (_, index) => `missing-${index}`), 'recipes', 'ben-recipes'];
    expect(await openThreadsOfProjects(db, manyIds)).toEqual({ recipes: 1 });
  });
});

describe('listOwnSuggestableCopies', () => {
  it('returns the viewer’s own editable remix even after >20 newer remixes by others', async () => {
    const { database, db } = await seeded();
    // 25 newer remixes by Sara (created_at 10..34) after Ben's remix (created_at 2).
    for (let i = 0; i < 25; i += 1) {
      database
        .prepare(
          `INSERT INTO org_projects (id, connection_id, org_id, name, slug, artifact_repo, created_from, copied_from, visibility, created_by, created_at)
           VALUES (?, 'sara-account', 'sara-account', ?, ?, ?, 'copy', 'recipes', 'public', 'sara', ?)`,
        )
        .run(`other-copy-${i}`, `Other Copy ${i}`, `other-copy-${i}`, `t-other-${i}`, 10 + i);
    }

    expect(await listOwnSuggestableCopies(db, { userId: 'ben', projectId: 'recipes' })).toEqual([
      { id: 'ben-recipes', name: "Ben's Recipe Box" },
    ]);
    expect(await listOwnSuggestableCopies(db, { userId: 'mira', projectId: 'recipes' })).toEqual([]);
  });
});

describe('thread cursor pagination and direct lookup', () => {
  it('paginates pinned, open, and closed threads without skips or duplicates and looks up any #number directly', async () => {
    const { db, postId } = await seeded();
    const t1 = await startThread(db, { userId: 'ben', postId, body: 'First', now: 100 });
    const t2 = await startThread(db, { userId: 'ben', postId, body: 'Second', now: 200 });
    const t3 = await startThread(db, { userId: 'ben', postId, body: 'Third', now: 300 });
    const t4 = await startThread(db, { userId: 'ben', postId, body: 'Fourth', now: 400 });
    const t5 = await startThread(db, { userId: 'ben', postId, body: 'Fifth', now: 500 });
    await setThreadPinned(db, { userId: 'sara', threadId: t1.id, pinned: true, now: 600 });
    await closeThread(db, { userId: 'sara', threadId: t2.id, reason: 'changed', now: 700 });

    const seen: number[] = [];
    let cursor = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await listThreads(db, postId, 'sara', { cursor, limit: 2 });
      seen.push(...page.threads.map((item) => item.number));
      cursor = page.next;
      if (!cursor) {
        break;
      }
    }
    expect(seen).toEqual([t1.number, t5.number, t4.number, t3.number, t2.number]);
    expect(await findThreadByNumber(db, postId, t2.number, 'sara')).toMatchObject({
      id: t2.id,
      number: t2.number,
      state: 'closed',
    });
  });
});

describe('a private project’s post', () => {
  it('takes threads only from people who may view the project, and tells only them', async () => {
    const { database, db, postId } = await seeded();
    database.exec(`UPDATE org_projects SET visibility = 'private' WHERE id = 'recipes'`);
    database.exec(
      `INSERT INTO organization_members (org_id, user_id, role, joined_at, drafts_allowed)
         SELECT org_id, 'ben', 'member', 1, 0 FROM org_projects WHERE id = 'recipes';
       INSERT INTO org_project_access (project_id, user_id, role, granted_at) VALUES ('recipes', 'ben', 'view', 1)`,
    );

    await expect(startThread(db, { userId: 'mira', postId, body: 'Hello' })).rejects.toMatchObject({ status: 404 });
    expect(await listThreads(db, postId, 'mira')).toEqual({ threads: [], open: 0, next: null });
    expect(await listThreads(db, postId, null)).toEqual({ threads: [], open: 0, next: null });

    const thread = await startThread(db, { userId: 'ben', postId, body: 'Ask @mira and @sara?' });
    expect((await listThreads(db, postId, 'sara')).threads.map((each) => each.id)).toEqual([thread.id]);
    await expect(addReply(db, { userId: 'mira', threadId: thread.id, body: 'Hi' })).rejects.toMatchObject({
      status: 404,
    });
    // Mira can't see the project: her mention tells her nothing.
    expect(kindsOf(database, 'mira')).toEqual([]);
    expect(kindsOf(database, 'sara')).toEqual(['post_commented']);
  });
});
