import { describe, expect, it } from 'vitest';
import {
  answerSharedRead,
  readSharedCapabilitySubject,
  sharedCapabilitySubject,
  sharedWorkspaceName,
  sharedWorkspaceRefsId,
} from './shared-project';
import type { MergePlan } from './project-repository';

const COMMIT = {
  hash: 'c'.repeat(40),
  treeHash: 't'.repeat(40),
  message: 'Add the menu',
  author: { name: 'Ada', email: 'ada@example.com' },
  committedAt: 1,
  parents: [],
};
const PROJECT = '44444444-4444-4444-8444-444444444444';

/** The project's own account, answering from a repository holding two files and a built one. */
const repositories = {
  head: async () => COMMIT.hash,
  resolve: async (_repo: string, ref: string) => (ref === 'main' || ref === COMMIT.hash ? COMMIT : null),
  log: async () => [COMMIT],
  streamFilesAt: async (_repo: string, _ref: string, keep: (path: string) => boolean = () => true) => {
    const all = [
      { path: 'src/index.ts', mode: '100644', oid: '1'.repeat(40), bytes: new TextEncoder().encode('export {};\n') },
      { path: 'run.sh', mode: '100755', oid: '2'.repeat(40), bytes: new TextEncoder().encode('#!/bin/sh\n') },
      { path: 'dist/out.js', mode: '100644', oid: '3'.repeat(40), bytes: new TextEncoder().encode('built') },
    ].filter((file) => keep(file.path));
    async function* files() {
      yield* all;
    }
    return { commit: COMMIT, count: all.length, files: files() };
  },
  archiveZip: async () => ({ commit: COMMIT, stream: new Response('zip').body! }),
  // b is in c's history; d's history is too long to walk.
  isAncestor: async (_repo: string, ancestor: string, commit: string) =>
    ancestor === 'd'.repeat(40)
      ? null
      : ancestor === commit || (ancestor === 'b'.repeat(40) && commit === 'c'.repeat(40)),
  // b is a suggested change that fits; c one that changed a file main changed too.
  planMerge: async (_repo: string, commit: string): Promise<MergePlan> =>
    commit === 'b'.repeat(40) || commit === 'c'.repeat(40)
      ? {
          kind: 'merge',
          head: 'a'.repeat(40),
          changed: [{ path: 'a.txt', change: 'changed' }],
          conflicts: commit === 'c'.repeat(40) ? ['a.txt'] : [],
          files: new Map(),
          trees: new Set(),
        }
      : { kind: 'missing' },
};

describe('a project shared from another account', () => {
  it('names the person, project and role in a subject only the control plane signs', () => {
    const subject = sharedCapabilitySubject({ projectId: PROJECT, role: 'view', userId: 'bo' });
    expect(readSharedCapabilitySubject(subject)).toEqual({ projectId: PROJECT, role: 'view', userId: 'bo' });
    // A person's own capability is not one.
    expect(readSharedCapabilitySubject('bo')).toBeNull();
    expect(readSharedCapabilitySubject(`shared/${PROJECT}/admin/bo`)).toBeNull();
  });

  it('says what a suggested commit would change in main, and whether it still fits', async () => {
    const ask = async (commit: string) =>
      (
        await answerSharedRead(repositories, 't-recipes', 'changes', new URLSearchParams({ commit }), () => true)
      ).json();
    expect(await ask('b'.repeat(40))).toEqual({
      state: 'ready',
      changed: [{ path: 'a.txt', change: 'changed' }],
      conflicts: [],
    });
    expect(await ask('c'.repeat(40))).toMatchObject({ state: 'conflict', conflicts: ['a.txt'] });
    expect(await ask('e'.repeat(40))).toEqual({ state: 'missing', changed: [], conflicts: [] });
    expect(
      (await answerSharedRead(repositories, 't-recipes', 'changes', new URLSearchParams(), () => true)).status,
    ).toBe(400);
  });

  it('keeps each person’s saved branches in a folder of their own, whatever workspace name is sent', () => {
    expect(sharedWorkspaceRefsId('bo', 'ws1')).toBe('shared-bo-ws1');
    expect(sharedWorkspaceName('../ada')).toBeNull();
    expect(sharedWorkspaceName('refs/cloudchef/workspaces/ada')).toBeNull();
  });

  it('says which waiting commits a published commit holds, leaving out what it can’t place', async () => {
    const [b, c, d, e] = ['b', 'c', 'd', 'e'].map((letter) => letter.repeat(40));
    const answer = await answerSharedRead(
      repositories,
      't-recipes',
      'ancestors',
      new URLSearchParams({ commit: c!, of: [b, c, d, e].join(',') }),
      () => true,
    );
    expect(await answer.json()).toEqual({ live: [b, c] });
    const refused = await answerSharedRead(
      repositories,
      't-recipes',
      'ancestors',
      new URLSearchParams({ commit: 'main', of: b! }),
      () => true,
    );
    expect(refused.status).toBe(400);
  });

  it('refuses a ref that is neither main nor a commit', async () => {
    const answer = await answerSharedRead(
      repositories,
      't-recipes',
      'files',
      new URLSearchParams({ ref: 'refs/cloudchef/workspaces/ada/x' }),
      () => true,
    );
    expect(answer.status).toBe(400);
  });
});
