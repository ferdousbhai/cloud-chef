import { GITHUB_ACCESS_FIX } from '~/lib/github-return-messages';
import * as isogit from 'isomorphic-git';
import { createFsFromVolume, Volume } from 'memfs';
import * as z from 'zod/mini';
import { abortableSleep } from '~/lib/abortable-sleep';
import { forEachConcurrently } from '~/lib/for-each-concurrently';
import { bytesToHex } from '~/lib/hex-digest';
import { fetchSourcePack, GitSourceError, readSourceBranch, type GitSource } from './repository-source';
import {
  concatBytes,
  gitBasicAuthorization,
  readRemoteAdvertisement,
  readRemoteRefs,
  tokenSecret,
  updateRemoteRef,
  ZERO_OID,
  type GitFetch,
  type GitRemote,
} from './repository-wire';
import { zipStream, type ZipEntry } from '~/lib/zip-archive';
import { importedProjectRepo, MAIN_BRANCH, ProjectRepositoryError } from './project-repo-name';
import { isSecretFilePath } from './secret-scanner';
export { importedProjectRepo, MAIN_BRANCH, ProjectRepositoryError };

/**
 * A project's code and history, kept in Cloudflare Artifacts in the account the project belongs to
 * (`env.ARTIFACTS`, namespace `cloudchef`). The binding reads (log, trees, blobs) and makes repositories,
 * forks and tokens; everything that writes a commit is done here, since Artifacts has no server-side
 * commit or merge: objects are written with isomorphic-git into an in-memory store (memfs, never the
 * workspace's files, which hold no `.git`) and pushed over git's smart HTTP. An import is a push too: the
 * source's pack, streamed through from it (`repository-source.ts`).
 */

const MAIN_REF = `refs/heads/${MAIN_BRANCH}`;
const PUSH_TOKEN_TTL_SECONDS = 10 * 60;
/** An import's push is one request, as long as the whole history takes to copy; its token lasts as long. */
const IMPORT_TIMEOUT_MS = 30 * 60_000;
const COMMIT_FETCH_TIMEOUT_MS = 60_000;
const IMPORT_TOKEN_TTL_SECONDS = 35 * 60;
/** The most history an import copies: what a repository in Artifacts may hold. */
const IMPORT_MAX_PACK_BYTES = 1024 * 1024 * 1024;
/** A new repository or fork is ready within seconds to minutes; it is followed this long. */
const READY_WAIT_MS = 5 * 60_000;
const READY_POLL_MS = 1_000;
/** Commit times drift between machines: an ancestor's history is walked this far before it, in seconds. */
const DAY_SECONDS = 24 * 60 * 60;
/** The largest commit, packed, that is fetched whole into memory to be read there (`withCommit`). */
const COMMIT_MAX_PACK_BYTES = 24 * 1024 * 1024;

/** Reads one file of a repository, by its blob. */
export type BlobReader = (oid: string) => Promise<Uint8Array<ArrayBuffer>>;

/** One commit with its files, and a reader of them. */
export type OpenCommit = { commit: RepositoryCommit; files: RepositoryTreeFile[]; read: BlobReader };

export type RepositoryAuthor = { name: string; email: string };

/** A file to commit: its bytes, or a blob the repository already has. Modes are the workspace's. */
export type RepositoryFileInput =
  { path: string; mode: number; bytes: Uint8Array } | { path: string; mode: number; oid: string };

/** A file in a commit's tree. `mode` is git's (`100644`, `100755`, `120000` …), `oid` its blob. */
type RepositoryTreeFile = { path: string; mode: string; oid: string };

/** A file a suggested change adds, changes or removes, since the commit it and main last shared. */
type MergeChange = { path: string; change: 'added' | 'changed' | 'removed' };

/** What `planMerge` found: see there. `files` is the merged tree, `trees` the folders the repository already has. */
type MergePlan =
  | { kind: 'already' | 'missing' | 'unrelated' }
  | {
      kind: 'ahead' | 'merge';
      head: string;
      changed: MergeChange[];
      conflicts: string[];
      files: Map<string, { mode: string; oid: string }>;
      trees: Set<string>;
    };

type RepositoryCommit = {
  hash: string;
  treeHash: string;
  message: string;
  author: RepositoryAuthor;
  /** Unix seconds. */
  committedAt: number;
  parents: string[];
};

type RepositoryReadAccess = { remote: string; tokenId: string; token: string; expiresAt: string };

/**
 * The read-only fork of one project's main that one copy imports from (`readAccess`), named for the id its reader is
 * given: `c-<id>`. Never a project's own repository, which are `p-` and `t-`; deleted once that import is done.
 */
function importCopyRepo(id: string): string {
  return `c-${id}`;
}

function isImportCopyRepo(name: string): boolean {
  return /^c-[0-9a-f-]{36}$/.test(name);
}

/** What an ArtifactsError carries across Workers RPC: its `code`, or sometimes only its message. */
const artifactsErrorSchema = z.catch(
  z.nullable(z.object({ code: z.optional(z.string()), message: z.optional(z.string()) })),
  null,
);
type ArtifactsErrorReport = z.infer<typeof artifactsErrorSchema>;

/** The ArtifactsError code of an error, whether as its `code` or only in its message. */
function artifactsErrorCode(error: ArtifactsErrorReport): string | null {
  if (error?.code) {
    return error.code;
  }
  const message = error?.message ?? '';
  const code = /\b(ALREADY_EXISTS|NOT_FOUND|CREATE_IN_PROGRESS|FORK_IN_PROGRESS)\b/.exec(message)?.[1];
  // Workers RPC may carry only the message, in words: a missing repository must not read as an outage,
  // or every new chat (which first asks whether its own repository exists) would fail to open.
  return code ?? (/\b(not found|does not exist|no such repo)/i.test(message) ? 'NOT_FOUND' : null);
}

const IN_PROGRESS = new Set(['CREATE_IN_PROGRESS', 'FORK_IN_PROGRESS']);

/** Git's mode for a workspace file: executable or not. */
function gitFileMode(mode: number): string {
  // A symbolic link or submodule a commit carries over from its parent's tree keeps its kind.
  const kind = mode & 0o170000;
  if (kind === 0o120000) {
    return '120000';
  }
  if (kind === 0o160000) {
    return '160000';
  }
  return (mode & 0o111) !== 0 ? '100755' : '100644';
}

/** The workspace's mode for a file git holds. */
function workspaceFileMode(mode: string): number {
  return mode === '100755' ? 0o755 : 0o644;
}

/** Git's object id for file contents: SHA-1 of `blob <size>\0<bytes>`. */
async function gitBlobOid(bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  return bytesToHex(await crypto.subtle.digest('SHA-1', concatBytes([header, bytes])));
}

/**
 * Whether a commit's tree holds exactly these files, with the same contents and executable bits. Only its
 * regular files count: a workspace holds no symbolic links or submodules, so those are left as they are.
 */
export async function filesMatchTree(
  files: readonly RepositoryFileInput[],
  tree: readonly RepositoryTreeFile[],
): Promise<boolean> {
  const regular = new Map(
    tree.filter((file) => file.mode === '100644' || file.mode === '100755').map((file) => [file.path, file]),
  );
  if (regular.size !== files.length) {
    return false;
  }
  for (const file of files) {
    const committed = regular.get(file.path);
    const oid = 'oid' in file ? file.oid : await gitBlobOid(file.bytes);
    if (!committed || committed.oid !== oid || (committed.mode === '100755') !== ((file.mode & 0o111) !== 0)) {
      return false;
    }
  }
  return true;
}

type Dependencies = {
  /** How git's HTTP requests are sent; the global fetch unless a test gives another. */
  fetch?: GitFetch;
};

type ObjectStore = { fs: isogit.PromiseFsClient; gitdir: string };

export class ProjectRepositories {
  readonly #artifacts: Artifacts;
  readonly #fetch: GitFetch;

  constructor(artifacts: Artifacts | undefined, dependencies: Dependencies = {}) {
    if (!artifacts) {
      // Missing user resources fail closed: there is no other place a project's history may go.
      throw new ProjectRepositoryError('This workspace has no project storage. Open the project again.', 'unavailable');
    }
    this.#artifacts = artifacts;
    this.#fetch = dependencies.fetch ?? ((input, init) => fetch(input, init));
  }

  /** The repository, created (empty, `main`) when there is none yet. */
  async ensureRepo(name: string): Promise<{ remote: string; created: boolean }> {
    const existing = await this.#info(name);
    if (existing) {
      return { remote: existing.remote, created: false };
    }
    try {
      const created = await this.#artifacts.create(name, { setDefaultBranch: MAIN_BRANCH });
      await this.#revokeInitialToken(name, created.token);
      return { remote: created.remote, created: true };
    } catch (error) {
      if (artifactsErrorCode(artifactsErrorSchema.parse(error)) !== 'ALREADY_EXISTS') {
        throw error;
      }
      return { remote: (await this.#waitUntilReady(name)).remote, created: false };
    }
  }

  /** Whether the repository exists (and is ready to read). */
  async exists(name: string): Promise<boolean> {
    return (await this.#info(name)) !== null;
  }

  /** The commit `branch` is at, or null when it (or the repository) doesn't exist yet. */
  async head(repo: string, branch: string = MAIN_BRANCH): Promise<string | null> {
    return (await this.exists(repo)) ? ((await this.resolve(repo, branch))?.hash ?? null) : null;
  }

  /** The commit `ref` (a branch, or a commit id) names, or null when it names none. */
  async resolve(repo: string, ref: string): Promise<RepositoryCommit | null> {
    return this.#withRepo(repo, async (handle) => {
      if (/^[0-9a-f]{40}$/.test(ref)) {
        const commit = await handle.readCommit(ref);
        return commit ? toCommit(commit) : null;
      }
      const [head] = await handle.log({ ref, limit: 1 });
      return head ? toCommit(head) : null;
    });
  }

  /**
   * Whether `ancestor` is `commit` or in its history (every parent, not only the first), reading at most
   * `limit` commits; null when the walk stops there. Commits made over a day before `ancestor` aren't walked
   * past, so a history that doesn't hold it ends soon.
   */
  async isAncestor(repo: string, ancestor: string, commit: string, limit = 5_000): Promise<boolean | null> {
    return this.#withRepo(repo, async (handle) => {
      const oldest = await handle.readCommit(ancestor);
      if (!oldest) {
        return false;
      }
      const seen = new Set<string>();
      const queue = [commit];
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (next === ancestor) {
          return true;
        }
        if (seen.has(next)) {
          continue;
        }
        seen.add(next);
        if (seen.size > limit) {
          return null;
        }
        const read = await handle.readCommit(next);
        if (read && read.committedAt >= oldest.committedAt - DAY_SECONDS) {
          queue.push(...read.parents);
        }
      }
      return false;
    });
  }

  /**
   * The local secret files (`.env`, `.dev.vars` and their variants, not `.env.example` and the like) a push of
   * `commit` brings that `base` doesn't hold as they are: what the workspace's own commit hook refuses, for a push
   * from anywhere. Every commit reachable from `commit` and not from `base` is read, and `commit` itself always, so a
   * secret added in one commit and deleted in a later one is found too: its blob would stay in the shared history. A
   * secret file at a path `base` holds with the same blob is not counted. With `base` null (main's first push, no
   * main to compare with) every commit is read and every secret file counts. Null when more than `limit` commits
   * would be read, so the push couldn't be checked in time.
   *
   * The commits are told apart as `git rev-list commit ^base` does: newest first by commit time, each commit marked
   * as reachable from `base` or only from `commit`, the walk ending once nothing only reachable from `commit` is left
   * to read, which is soon after the two histories meet. A commit time skewed between machines can only make a commit
   * of `base`'s history read as new (checked when it needn't be), never a new commit go unread.
   */
  async secretFilesPushed(repo: string, base: string | null, commit: string, limit = 5_000): Promise<string[] | null> {
    return this.#withRepo(repo, async (handle) => {
      const commits = new Map<string, ArtifactsCommitMetadata>();
      // Each commit seen: `old` when `base` reaches it, else `new`; and what it was when its parents were marked.
      const marks = new Map<string, 'old' | 'new'>();
      const walked = new Map<string, 'old' | 'new'>();
      const pending = new Set<string>();
      const mark = async (oid: string, as: 'old' | 'new') => {
        const was = marks.get(oid);
        if (was === 'old' || was === as) {
          return;
        }
        if (!commits.has(oid)) {
          const read = await handle.readCommit(oid);
          if (!read) {
            throw new ProjectRepositoryError(`The repository has no commit ${oid.slice(0, 64)}.`, 'not_found');
          }
          commits.set(oid, read);
        }
        marks.set(oid, as);
        pending.add(oid);
      };
      await mark(commit, 'new');
      if (base !== null) {
        await mark(base, 'old');
      }
      while ([...pending].some((oid) => marks.get(oid) === 'new')) {
        // The newest commit waiting; of two made at once, the one `base` reaches, so its history is marked first.
        let next: string | null = null;
        for (const oid of pending) {
          const time = commits.get(oid)!.committedAt;
          const best = next === null ? null : commits.get(next)!.committedAt;
          if (best === null || time > best || (time === best && marks.get(oid) === 'old')) {
            next = oid;
          }
        }
        pending.delete(next!);
        const as = marks.get(next!)!;
        if (walked.get(next!) === as) {
          continue;
        }
        walked.set(next!, as);
        if (walked.size > limit) {
          return null;
        }
        for (const parent of commits.get(next!)!.parents) {
          await mark(parent, as);
        }
      }
      const trees = new Set([commits.get(commit)!.treeHash]);
      for (const [oid, as] of marks) {
        if (as === 'new' && walked.has(oid)) {
          trees.add(commits.get(oid)!.treeHash);
        }
      }
      // A folder's secret files are the same in every commit that holds it at the same path, so each is read once.
      const read = new Map<string, Map<string, string>>();
      const secretsIn = async (hash: string, prefix: string): Promise<Map<string, string>> => {
        const key = `${prefix}\0${hash}`;
        const known = read.get(key);
        if (known) {
          return known;
        }
        const entries = await handle.readTree(hash);
        if (!entries) {
          throw new ProjectRepositoryError('A folder in the repository could not be read.', 'not_found');
        }
        const found = new Map<string, string>();
        for (const entry of entries) {
          const path = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.type === 'tree') {
            for (const [nested, oid] of await secretsIn(entry.hash, path)) {
              found.set(nested, oid);
            }
          } else if (isSecretFilePath(path)) {
            found.set(path, entry.hash);
          }
        }
        read.set(key, found);
        return found;
      };
      const brought: { path: string; oid: string }[] = [];
      for (const tree of trees) {
        for (const [path, oid] of await secretsIn(tree, '')) {
          if (!brought.some((secret) => secret.path === path && secret.oid === oid)) {
            brought.push({ path, oid });
          }
        }
      }
      if (brought.length === 0) {
        return [];
      }
      const baseTree = base === null ? null : commits.get(base)!.treeHash;
      const paths: string[] = [];
      for (const secret of brought) {
        const held = baseTree === null ? null : await entryAt(handle, baseTree, secret.path);
        if (held !== secret.oid && !paths.includes(secret.path)) {
          paths.push(secret.path);
        }
      }
      return paths;
    });
  }

  /**
   * The local secret files a history brings that `old`'s history doesn't: every commit reachable from `commit` and
   * not from `old` is read, and `commit` itself always, and the first secret file any of them holds is answered
   * (none: `[]`), whether or not `old` held it too. For replacing main's history, where a secret already on main,
   * or one only in an older commit of the new history, must not come along. Null when either history holds more
   * than `limit` commits, so it couldn't be read in time.
   */
  async secretFilesIntroduced(repo: string, old: string, commit: string, limit = 5_000): Promise<string[] | null> {
    return this.#withRepo(repo, async (handle) => {
      const walk = async (from: string, skip: ReadonlySet<string>, visit: (read: ArtifactsCommitMetadata) => void) => {
        const seen = new Set<string>();
        const queue = [from];
        for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
          if (seen.has(next) || skip.has(next)) {
            continue;
          }
          seen.add(next);
          if (seen.size > limit) {
            return null;
          }
          const read = await handle.readCommit(next);
          if (!read) {
            throw new ProjectRepositoryError(`The repository has no commit ${next.slice(0, 64)}.`, 'not_found');
          }
          visit(read);
          queue.push(...read.parents);
        }
        return seen;
      };
      const kept = await walk(old, new Set(), () => undefined);
      if (!kept) {
        return null;
      }
      const trees: string[] = [];
      const tip = await handle.readCommit(commit);
      if (!tip) {
        throw new ProjectRepositoryError(`The repository has no commit ${commit.slice(0, 64)}.`, 'not_found');
      }
      trees.push(tip.treeHash);
      if (!(await walk(commit, kept, (read) => trees.push(read.treeHash)))) {
        return null;
      }
      // A folder already read and found clean is the same in every commit that holds it, so it's read once.
      const clean = new Set<string>();
      const secretIn = async (hash: string, prefix: string): Promise<string | null> => {
        if (clean.has(hash)) {
          return null;
        }
        const entries = await handle.readTree(hash);
        if (!entries) {
          throw new ProjectRepositoryError('A folder in the repository could not be read.', 'not_found');
        }
        for (const entry of entries) {
          const path = prefix ? `${prefix}/${entry.name}` : entry.name;
          const found = entry.type === 'tree' ? await secretIn(entry.hash, path) : isSecretFilePath(path) ? path : null;
          if (found) {
            return found;
          }
        }
        clean.add(hash);
        return null;
      };
      for (const tree of trees) {
        const found = await secretIn(tree, '');
        if (found) {
          return [found];
        }
      }
      return [];
    });
  }

  /** Commits on `ref`'s first-parent chain, newest first. */
  async log(repo: string, options: { ref?: string; limit: number; offset?: number }): Promise<RepositoryCommit[]> {
    if (!(await this.exists(repo))) {
      return [];
    }
    return this.#withRepo(repo, async (handle) =>
      (await handle.log({ ref: options.ref ?? MAIN_BRANCH, limit: options.limit, offset: options.offset ?? 0 })).map(
        toCommit,
      ),
    );
  }

  /** Every file in `ref`'s tree, with its mode and blob, without reading any blob. */
  async readTreeAt(repo: string, ref: string): Promise<{ commit: RepositoryCommit; files: RepositoryTreeFile[] }> {
    const commit = await this.#existing(repo, ref);
    const files = await this.#withRepo(repo, async (handle) => [
      ...(await flattenTree((hash) => handle.readTree(hash), commit.treeHash)).files.values(),
    ]);
    return { commit, files };
  }

  /**
   * Opens the commit `ref` names, for an operation that reads most of its files: they come in one request, held in
   * memory until it ends. A commit too large for that is read file by file.
   */
  async withCommit<T>(repo: string, ref: string, operation: (opened: OpenCommit) => Promise<T>): Promise<T> {
    const commit = await this.#existing(repo, ref);
    const fetched = await this.#fetchCommit(repo, commit);
    if (fetched) {
      return operation({ commit, ...fetched });
    }
    const { files } = await this.readTreeAt(repo, commit.hash);
    return this.withBlobReader(repo, (read) => operation({ commit, files, read }));
  }

  /** A commit's files in memory, or null when it can't be fetched whole and has to be read file by file. */
  #fetchCommit(repo: string, commit: RepositoryCommit): Promise<Pick<OpenCommit, 'files' | 'read'> | null> {
    return this.#fetchPacked(repo, commit).catch((error: Error) => {
      console.warn({ event: 'project_commit_read_by_file', error: error.name, message: error.message.slice(0, 200) });
      return null;
    });
  }

  /** A commit's files fetched as git does, without its history, and read from the pack that brings. */
  async #fetchPacked(repo: string, commit: RepositoryCommit): Promise<Pick<OpenCommit, 'files' | 'read'>> {
    const bytes = await this.#withRepo(repo, async (handle) => {
      const [info, token] = await Promise.all([handle.info(), handle.createToken('read', PUSH_TOKEN_TTL_SECONDS)]);
      try {
        const source = {
          url: info.remote.replace(/\/$/, ''),
          authorization: gitBasicAuthorization(tokenSecret(token.plaintext)),
        };
        const { stream } = await fetchSourcePack(this.#fetch, source, commit.hash, {
          ofsDelta: true,
          tipOnly: true,
          maxBytes: COMMIT_MAX_PACK_BYTES,
          timeoutMs: COMMIT_FETCH_TIMEOUT_MS,
        });
        return new Uint8Array(await new Response(stream).arrayBuffer());
      } finally {
        await handle.revokeToken(token.id).catch(() => undefined);
      }
    });
    const store = { ...(await objectStore()), cache: {} };
    const filepath = 'objects/pack/pack-commit.pack';
    await store.fs.promises.mkdir(`${store.gitdir}/objects/pack`, { recursive: true });
    await store.fs.promises.writeFile(`${store.gitdir}/${filepath}`, bytes);
    await isogit.indexPack({ ...store, dir: store.gitdir, filepath });
    const tree = await flattenTree(
      async (oid) =>
        (await isogit.readTree({ ...store, oid })).tree.map(({ path, oid: hash, mode, type }) => ({
          name: path,
          hash,
          mode,
          type: type === 'commit' ? 'gitlink' : type,
        })),
      commit.treeHash,
    );
    return {
      files: [...tree.files.values()],
      read: async (oid) => new Uint8Array((await isogit.readBlob({ ...store, oid })).blob),
    };
  }

  /** The commit `ref` names, which must be there. */
  async #existing(repo: string, ref: string): Promise<RepositoryCommit> {
    const commit = await this.resolve(repo, ref);
    if (!commit) {
      throw new ProjectRepositoryError(`The repository has no commit ${ref.slice(0, 64)}.`, 'not_found');
    }
    return commit;
  }

  async readBlob(repo: string, oid: string): Promise<Uint8Array<ArrayBuffer>> {
    return this.withBlobReader(repo, (read) => read(oid));
  }

  /** Reads several files over one handle, since getting a handle is a round trip of its own. */
  async withBlobReader<T>(repo: string, operation: (read: BlobReader) => Promise<T>): Promise<T> {
    return this.#withRepo(repo, (handle) =>
      operation(async (oid) => {
        const blob = await handle.readBlob(oid);
        if (!blob) {
          throw new ProjectRepositoryError('A file in the repository could not be read.', 'not_found');
        }
        return new Uint8Array(await blob.arrayBuffer());
      }),
    );
  }

  /**
   * Commits exactly `files` (the whole tree: a file left out is deleted) to `branch` on top of `parent`
   * (null for a first commit). The branch must still be at `replaces` (by default `parent`; null when it
   * must not exist yet), or nothing is written and `{ conflict }` comes back. A tree equal to the
   * parent's writes nothing and answers with the parent.
   */
  async commitFiles(args: {
    repo: string;
    branch: string;
    parent: string | null;
    replaces?: string | null;
    files: readonly RepositoryFileInput[];
    message: string;
    author: RepositoryAuthor;
  }): Promise<{ commit: string; unchanged?: true } | { conflict: true; head: string | null }> {
    const ref = `refs/heads/${args.branch}`;
    const expected = args.replaces === undefined ? args.parent : args.replaces;
    const remote = await this.#pushRemote(args.repo);
    try {
      const head = (await readRemoteRefs(this.#fetch, remote)).get(ref) ?? null;
      if (head !== expected) {
        return { conflict: true, head };
      }
      const known = args.parent
        ? await this.#withRepo(args.repo, async (handle) => {
            const parent = await handle.readCommit(args.parent!);
            if (!parent) {
              throw new ProjectRepositoryError(
                'The commit this work started from is not in the repository.',
                'not_found',
              );
            }
            return flattenTree((hash) => handle.readTree(hash), parent.treeHash);
          })
        : null;
      const store = await objectStore();
      const sent: string[] = [];
      const tree = new Map<string, { mode: string; oid: string }>();
      for (const file of args.files) {
        const mode = gitFileMode(file.mode);
        if ('oid' in file) {
          tree.set(file.path, { mode, oid: file.oid });
          continue;
        }
        const oid = await gitBlobOid(file.bytes);
        if (!known?.blobs.has(oid)) {
          await isogit.writeBlob({ ...store, blob: file.bytes });
          sent.push(oid);
        }
        tree.set(file.path, { mode, oid });
      }
      const written = await writeTrees(store, tree, known?.trees ?? new Set());
      if (args.parent && written.root === known?.root && head === args.parent) {
        return { commit: args.parent, unchanged: true };
      }
      const commit = await writeCommit(store, {
        tree: written.root,
        parents: args.parent ? [args.parent] : [],
        message: args.message,
        author: args.author,
      });
      const pack = await packObjects(store, [...sent, ...written.written, commit]);
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref, oldOid: head ?? ZERO_OID, newOid: commit },
        pack,
      );
      if (!result.ok) {
        const now = (await readRemoteRefs(this.#fetch, remote)).get(ref) ?? null;
        if (now !== head) {
          return { conflict: true, head: now };
        }
        throw new Error(`The repository refused the commit (${result.reason}).`);
      }
      return { commit };
    } finally {
      await this.#revokePushToken(args.repo, remote);
    }
  }

  /**
   * What bringing `commit` (one the repository already holds, such as a suggested change) into main would do, read
   * without changing anything: `already` when main holds it, `missing` when the repository doesn't, `unrelated` when
   * the two share no history within `limit` commits. Otherwise the files it changes since the commit the two last
   * shared, and the files main changed too since then (`conflicts`): with none, main takes it, by moving to it when
   * main hasn't changed since (`ahead`), or else in a merge commit holding both sides' files. The merge is by whole
   * files: a file both sides changed differently is a conflict, never combined line by line.
   */
  async planMerge(repo: string, commit: string, limit = 5_000): Promise<MergePlan> {
    const head = await this.head(repo);
    return this.#withRepo(repo, async (handle) => {
      const theirs = await handle.readCommit(commit);
      const ours = head ? await handle.readCommit(head) : null;
      if (!theirs || !head || !ours) {
        return { kind: 'missing' };
      }
      const inMain = new Set<string>();
      for (let queue = [head], next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (inMain.has(next)) {
          continue;
        }
        inMain.add(next);
        if (inMain.size > limit) {
          break;
        }
        queue.push(...((await handle.readCommit(next))?.parents ?? []));
      }
      if (inMain.has(commit)) {
        return { kind: 'already' };
      }
      // The nearest commit of the suggestion's history that main holds: breadth first, so the first one met.
      let base: string | null = null;
      const seen = new Set<string>();
      const queue = [commit];
      for (let at = 0; at < queue.length && seen.size <= limit; at += 1) {
        const next = queue[at]!;
        if (inMain.has(next)) {
          base = next;
          break;
        }
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(...((await handle.readCommit(next))?.parents ?? []));
        }
      }
      const shared = base ? await handle.readCommit(base) : null;
      if (!base || !shared) {
        return { kind: 'unrelated' };
      }
      const from = await flattenTree((hash) => handle.readTree(hash), shared.treeHash);
      const theirTree = await flattenTree((hash) => handle.readTree(hash), theirs.treeHash);
      const ourTree = base === head ? from : await flattenTree((hash) => handle.readTree(hash), ours.treeHash);
      const same = (a: RepositoryTreeFile | undefined, b: RepositoryTreeFile | undefined) =>
        a?.oid === b?.oid && a?.mode === b?.mode;
      const changed: MergeChange[] = [];
      const conflicts: string[] = [];
      const files = new Map<string, { mode: string; oid: string }>();
      for (const [path, file] of ourTree.files) {
        files.set(path, { mode: file.mode, oid: file.oid });
      }
      for (const path of new Set([...from.files.keys(), ...theirTree.files.keys()])) {
        const was = from.files.get(path);
        const their = theirTree.files.get(path);
        if (same(was, their)) {
          continue;
        }
        changed.push({ path, change: !was ? 'added' : !their ? 'removed' : 'changed' });
        const our = ourTree.files.get(path);
        if (!same(was, our) && !same(our, their)) {
          conflicts.push(path);
        } else if (their) {
          files.set(path, { mode: their.mode, oid: their.oid });
        } else {
          files.delete(path);
        }
      }
      changed.sort((a, b) => a.path.localeCompare(b.path));
      return {
        kind: base === head ? 'ahead' : 'merge',
        head,
        changed,
        conflicts: conflicts.sort(),
        files,
        trees: new Set([...ourTree.trees, ...theirTree.trees]),
      };
    });
  }

  /**
   * Brings `commit` into main as `planMerge` says: main moves to it when main hasn't changed since the two last shared
   * a commit, and otherwise takes a merge commit by `author` with both as parents. Nothing is written when it holds a
   * local secret file, when both sides changed the same file (`conflict`), or when main moved while this ran (`moved`).
   * Answers main's commit before and after.
   */
  async mergeIntoMain(args: {
    repo: string;
    commit: string;
    author: RepositoryAuthor;
    message: string;
  }): Promise<
    | { merged: { from: string; to: string } }
    | { already: true }
    | { missing: true }
    | { unrelated: true }
    | { secrets: string[] | null }
    | { conflict: string[] }
    | { moved: true }
  > {
    const plan = await this.planMerge(args.repo, args.commit);
    if (!('head' in plan)) {
      return plan.kind === 'already'
        ? { already: true }
        : plan.kind === 'missing'
          ? { missing: true }
          : { unrelated: true };
    }
    if (plan.conflicts.length > 0) {
      return { conflict: plan.conflicts };
    }
    const secrets = await this.secretFilesPushed(args.repo, plan.head, args.commit);
    if (secrets === null || secrets.length > 0) {
      return { secrets };
    }
    if (plan.kind === 'ahead') {
      const refused = await this.replaceMain(args.repo, { from: plan.head, to: args.commit });
      return refused === null ? { merged: { from: plan.head, to: args.commit } } : { moved: true };
    }
    const remote = await this.#pushRemote(args.repo);
    try {
      const store = await objectStore();
      const written = await writeTrees(store, plan.files, plan.trees);
      const commit = await writeCommit(store, {
        tree: written.root,
        parents: [plan.head, args.commit],
        message: args.message,
        author: args.author,
      });
      const pack = await packObjects(store, [...written.written, commit]);
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref: MAIN_REF, oldOid: plan.head, newOid: commit },
        pack,
      );
      if (!result.ok) {
        const now = (await readRemoteRefs(this.#fetch, remote)).get(MAIN_REF) ?? null;
        if (now !== plan.head) {
          return { moved: true };
        }
        throw new Error(`The repository refused the merge (${result.reason}).`);
      }
      return { merged: { from: plan.head, to: commit } };
    } finally {
      await this.#revokePushToken(args.repo, remote);
    }
  }

  /**
   * Restores `main` to the exact file snapshot of an older commit `commit` by creating a new forward commit on `main`
   * whose tree matches `commit`'s tree (so history is never rewritten and local `git pull` stays fast-forward).
   */
  async restoreMainToCommit(args: {
    repo: string;
    commit: string;
    author: RepositoryAuthor;
    message: string;
  }): Promise<
    | { restored: { from: string; to: string; sourceCommit: string } }
    | { already: true }
    | { missing: true }
    | { moved: true }
  > {
    const [head, target] = await Promise.all([
      this.resolve(args.repo, MAIN_BRANCH),
      this.resolve(args.repo, args.commit),
    ]);
    if (!head || !target) {
      return { missing: true };
    }
    if (head.hash === target.hash) {
      return { already: true };
    }
    const remote = await this.#pushRemote(args.repo);
    try {
      const store = await objectStore();
      const restoredCommit = await writeCommit(store, {
        tree: target.treeHash,
        parents: [head.hash],
        message: args.message,
        author: args.author,
      });
      const pack = await packObjects(store, [restoredCommit]);
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref: MAIN_REF, oldOid: head.hash, newOid: restoredCommit },
        pack,
      );
      if (!result.ok) {
        const now = (await readRemoteRefs(this.#fetch, remote)).get(MAIN_REF) ?? null;
        if (now !== head.hash) {
          return { moved: true };
        }
        throw new Error(`The repository refused the restore (${result.reason}).`);
      }
      return { restored: { from: head.hash, to: restoredCommit, sourceCommit: target.hash } };
    } finally {
      await this.#revokePushToken(args.repo, remote);
    }
  }

  /**
   * Commits a set of file additions, updates, and deletions onto `targetBranch` branched from `baseRef` (for example
   * `main` on a fresh AI edit, or the preview branch itself on a follow-up tweak). Refuses any secret file path.
   */
  async commitFilesToBranch(args: {
    repo: string;
    baseRef: string;
    targetBranch: string;
    changes: readonly { path: string; bytes: Uint8Array | null }[];
    author: RepositoryAuthor;
    message: string;
  }): Promise<{ commit: string; changedPaths: string[] }> {
    const normalizedBranch = args.targetBranch.replace(/^refs\/heads\//, '');
    if (
      !/^[A-Za-z0-9._/-]{1,120}$/.test(normalizedBranch) ||
      normalizedBranch.includes('..') ||
      normalizedBranch === MAIN_BRANCH
    ) {
      throw new ProjectRepositoryError('Invalid preview branch name.', 'refused');
    }
    const base = await this.resolve(args.repo, args.baseRef);
    if (!base) {
      throw new ProjectRepositoryError('That project has no commits yet.', 'not_found');
    }
    for (const change of args.changes) {
      if (change.bytes !== null && isSecretFilePath(change.path)) {
        throw new ProjectRepositoryError(`Refused to commit secret file ${change.path}.`, 'refused');
      }
    }
    const flat = await this.#withRepo(args.repo, (handle) =>
      flattenTree((hash) => handle.readTree(hash), base.treeHash),
    );
    const files = new Map<string, { mode: string; oid: string }>();
    for (const [path, file] of flat.files) {
      files.set(path, { mode: file.mode, oid: file.oid });
    }
    const store = await objectStore();
    const writtenOids: string[] = [];
    const changedPaths: string[] = [];
    for (const change of args.changes) {
      if (change.bytes === null) {
        if (files.delete(change.path)) {
          changedPaths.push(change.path);
        }
      } else {
        const oid = await isogit.writeBlob({ ...store, blob: change.bytes });
        const existing = files.get(change.path);
        if (!existing || existing.oid !== oid) {
          writtenOids.push(oid);
          files.set(change.path, { mode: existing?.mode ?? '100644', oid });
          changedPaths.push(change.path);
        }
      }
    }
    if (changedPaths.length === 0) {
      return { commit: base.hash, changedPaths: [] };
    }
    const trees = await writeTrees(store, files, flat.trees);
    const commit = await writeCommit(store, {
      tree: trees.root,
      parents: [base.hash],
      message: args.message,
      author: args.author,
    });
    const pack = await packObjects(store, [...writtenOids, ...trees.written, commit]);
    const ref = `refs/heads/${normalizedBranch}`;
    const remote = await this.#pushRemote(args.repo);
    try {
      const currentOid = (await readRemoteRefs(this.#fetch, remote)).get(ref) ?? ZERO_OID;
      const result = await updateRemoteRef(this.#fetch, remote, { ref, oldOid: currentOid, newOid: commit }, pack);
      if (!result.ok) {
        throw new ProjectRepositoryError(`The preview branch could not be updated (${result.reason}).`, 'refused');
      }
      return { commit, changedPaths: changedPaths.sort() };
    } finally {
      await this.#revokePushToken(args.repo, remote);
    }
  }

  /**
   * Points the branch at `commit`, which the repository already holds (an offered change, for its preview), or
   * deletes the branch with `commit` null. False when the repository doesn't hold the commit.
   */
  async setBranch(repo: string, branch: string, commit: string | null): Promise<boolean> {
    if (commit && !(await this.resolve(repo, commit))) {
      return false;
    }
    const ref = `refs/heads/${branch}`;
    const remote = await this.#pushRemote(repo);
    try {
      const head = (await readRemoteRefs(this.#fetch, remote)).get(ref) ?? ZERO_OID;
      if (head === (commit ?? ZERO_OID)) {
        return true;
      }
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref, oldOid: head, newOid: commit ?? ZERO_OID },
        // A delete sends no pack; a move sends an empty one, since the repository has the commit.
        commit ? await packObjects(await objectStore(), []) : new Uint8Array(),
      );
      if (!result.ok) {
        throw new Error(`The repository refused to set ${branch} (${result.reason}).`);
      }
      return true;
    } finally {
      await this.#revokePushToken(repo, remote);
    }
  }

  /** Points main at `commit`, which the repository already holds (a fork's reset to an older commit). */
  async resetMain(repo: string, commit: string): Promise<void> {
    const remote = await this.#pushRemote(repo);
    try {
      const head = (await readRemoteRefs(this.#fetch, remote)).get(MAIN_REF) ?? null;
      if (head === commit) {
        return;
      }
      const pack = await packObjects(await objectStore(), []);
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref: MAIN_REF, oldOid: head ?? ZERO_OID, newOid: commit },
        pack,
      );
      if (!result.ok) {
        throw new Error(`The repository refused to move main (${result.reason}).`);
      }
    } finally {
      await this.#revokePushToken(repo, remote);
    }
  }

  /** The repository's refs by full name (`refs/heads/main`), as git reads them. */
  async refs(repo: string): Promise<Map<string, string>> {
    const remote = await this.#pushRemote(repo);
    try {
      return await readRemoteRefs(this.#fetch, remote);
    } finally {
      await this.#revokePushToken(repo, remote);
    }
  }

  /**
   * Points main at `to`, which the repository already holds, only from `from`: if main moved since `from` was read,
   * the repository refuses it, and why is answered (null when main moved). `to` need not add to main's history.
   */
  async replaceMain(repo: string, update: { from: string; to: string }): Promise<string | null> {
    const remote = await this.#pushRemote(repo);
    try {
      const pack = await packObjects(await objectStore(), []);
      const result = await updateRemoteRef(
        this.#fetch,
        remote,
        { ref: MAIN_REF, oldOid: update.from, newOid: update.to },
        pack,
      );
      return result.ok ? null : result.reason;
    } finally {
      await this.#revokePushToken(repo, remote);
    }
  }

  /** The commit `ref` names, as a streamed ZIP whose files sit under `folder/`. */
  async archiveZip(
    repo: string,
    ref: string,
    folder: string,
  ): Promise<{ commit: RepositoryCommit; stream: ReadableStream<Uint8Array> }> {
    const commit = await this.#existing(repo, ref);
    const { files, read } = (await this.#fetchCommit(repo, commit)) ?? {
      files: (await this.readTreeAt(repo, commit.hash)).files,
      read: (oid: string) => this.readBlob(repo, oid),
    };
    const entries: ZipEntry[] = files
      .filter((file) => file.mode === '100644' || file.mode === '100755')
      .map((file) => ({
        path: `${folder}/${file.path}`,
        mode: workspaceFileMode(file.mode),
        read: () => read(file.oid),
      }));
    return { commit, stream: zipStream(entries, new Date(commit.committedAt * 1000)) };
  }

  /**
   * A read-only token for git over HTTPS, and a remote, for another repository to import `repo`'s main with its
   * history: a token lasting as long as one import may take, on a read-only fork of main alone made for this one
   * import (`importCopyRepo`). Artifacts scopes a token to a repository, not to refs, so a token on `repo` itself
   * would read every ref it holds, CloudChef's own (`refs/cloudchef/*`: workspaces' saved branches) and other
   * branches among them; the fork holds none of those. Whoever asked ends it, fork and token, with
   * `endReadAccess(tokenId)` once the import is done; one never ended is deleted by a later `readAccess`.
   */
  async readAccess(repo: string): Promise<RepositoryReadAccess> {
    await this.#deleteStaleImportCopies().catch((error: Error) =>
      console.warn({ event: 'import_copies_not_swept', message: error.message }),
    );
    const id = crypto.randomUUID();
    const name = importCopyRepo(id);
    const forked = await this.#withRepo(repo, (handle) =>
      handle.fork(name, { defaultBranchOnly: true, readOnly: true }),
    );
    await this.#revokeInitialToken(name, forked.token);
    try {
      await this.#waitUntilReady(name);
      return await this.#withRepo(name, async (handle) => {
        const [info, token] = await Promise.all([handle.info(), handle.createToken('read', IMPORT_TOKEN_TTL_SECONDS)]);
        return { remote: info.remote, tokenId: id, token: tokenSecret(token.plaintext), expiresAt: token.expiresAt };
      });
    } catch (error) {
      await this.deleteRepo(name).catch(() => undefined);
      throw error;
    }
  }

  /** Ends what `readAccess` gave out as `tokenId`: its fork, with the token on it. One already gone is done. */
  async endReadAccess(tokenId: string): Promise<void> {
    const name = importCopyRepo(tokenId);
    if (!isImportCopyRepo(name)) {
      throw new ProjectRepositoryError('That is not a read token CloudChef gave out.', 'refused');
    }
    await this.deleteRepo(name);
  }

  /** Deletes import copies whose token has expired, which no one ended: at most a few pages of the namespace. */
  async #deleteStaleImportCopies(): Promise<void> {
    const before = Date.now() - IMPORT_TOKEN_TTL_SECONDS * 1_000;
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const listed = await this.#artifacts.list({ limit: 200, cursor });
      for (const repo of listed.repos) {
        if (isImportCopyRepo(repo.name) && Date.parse(repo.createdAt) < before) {
          await this.deleteRepo(repo.name);
        }
      }
      cursor = listed.cursor;
      if (!cursor) {
        return;
      }
    }
  }

  /** Revokes one of the repository's tokens, by id or plaintext; one already gone, with its repository or not, is done. */
  async revokeToken(repo: string, tokenOrId: string): Promise<void> {
    try {
      await this.#withRepo(repo, (handle) => handle.revokeToken(tokenOrId));
    } catch (error) {
      if (artifactsErrorCode(artifactsErrorSchema.parse(error)) !== 'NOT_FOUND') {
        throw error;
      }
    }
  }

  /** Deletes the repository with its history and tokens; one already gone is done. */
  async deleteRepo(name: string): Promise<void> {
    try {
      await this.#artifacts.delete(name);
    } catch (error) {
      if (artifactsErrorCode(artifactsErrorSchema.parse(error)) !== 'NOT_FOUND') {
        throw error;
      }
    }
  }

  /**
   * A copy of `repo` with its history as `name`, ready to use; with `commit`, main is then moved back to
   * it, so the copy starts there. A copy already made (a retry) is reused.
   */
  async fork(repo: string, name: string, options: { commit?: string } = {}): Promise<void> {
    try {
      const forked = await this.#withRepo(repo, (handle) => handle.fork(name, { defaultBranchOnly: true }));
      await this.#revokeInitialToken(name, forked.token);
    } catch (error) {
      if (artifactsErrorCode(artifactsErrorSchema.parse(error)) !== 'ALREADY_EXISTS') {
        throw error;
      }
    }
    await this.#waitUntilReady(name);
    if (options.commit) {
      await this.resetMain(name, options.commit);
    }
  }

  /**
   * Imports a repository from elsewhere with its branch's whole history, that branch becoming main of
   * `repo`: the source's pack is streamed from it into the repository's push as it arrives (see
   * `repository-source.ts`), so no size of repository is held in memory. `authorization` is the control
   * plane's short-lived, read-only credential for a private one, sent only as a header. The repository
   * checks the pack whole before main exists, so an import cut off partway leaves it empty, and an empty
   * one is imported again. An import already made (another member's, or a retry) is reused. Returns main's
   * head.
   */
  async importFromUrl(args: {
    url: string;
    authorization?: string | null;
    branch: string;
    repo: string;
  }): Promise<{ commit: string }> {
    if (!(await this.#holdsHistory(args.repo))) {
      try {
        await this.#copyHistory({ ...args, authorization: args.authorization ?? null });
      } catch (error) {
        throw error instanceof GitSourceError ? importError(error, Boolean(args.authorization)) : error;
      }
    }
    const main = await this.resolve(args.repo, MAIN_BRANCH);
    if (!main) {
      throw new ProjectRepositoryError('The imported repository has no commits.', 'not_found');
    }
    return { commit: main.hash };
  }

  /** Streams the source branch's history into `repo` as main, which must not be there yet. */
  async #copyHistory(args: { url: string; authorization: string | null; branch: string; repo: string }): Promise<void> {
    const source: GitSource = { url: args.url, authorization: args.authorization };
    const head = await readSourceBranch(this.#fetch, source, args.branch);
    const remote = await this.#pushRemote(args.repo, IMPORT_TOKEN_TTL_SECONDS);
    try {
      const { refs, capabilities } = await readRemoteAdvertisement(this.#fetch, remote);
      const pack = await fetchSourcePack(this.#fetch, source, head, {
        ofsDelta: capabilities.has('ofs-delta'),
        maxBytes: IMPORT_MAX_PACK_BYTES,
        timeoutMs: IMPORT_TIMEOUT_MS,
      });
      let result: Awaited<ReturnType<typeof updateRemoteRef>>;
      try {
        result = await updateRemoteRef(
          this.#fetch,
          remote,
          { ref: MAIN_REF, oldOid: refs.get(MAIN_REF) ?? ZERO_OID, newOid: head },
          pack.stream,
          { timeoutMs: IMPORT_TIMEOUT_MS },
        );
      } catch (error) {
        // The push broke because the source did: its reason is the one to give.
        throw pack.failure() ?? error;
      }
      const failure = pack.failure();
      if (failure) {
        throw failure;
      }
      // Another member's import of the same project that got there first is as good as this one.
      if (!result.ok && !(await this.#holdsHistory(args.repo))) {
        // Git's own reason is for the logs; the person gets words.
        console.warn({ event: 'project_import_refused', reason: result.reason.slice(0, 200) });
        // Only a server error may pass on its own; any other refusal comes back the same, so it isn't retried.
        const passing = /^HTTP 5\d\d\b/.test(result.reason);
        throw new ProjectRepositoryError(
          passing
            ? "Cloudflare did not accept the copied history just now, so the code wasn't copied. Try again."
            : "Cloudflare did not accept the copied history, so the code wasn't copied.",
          passing ? 'unavailable' : 'refused',
        );
      }
    } finally {
      await this.#revokePushToken(args.repo, remote);
    }
  }

  /**
   * The repository's remote with a token for one git request from the workspace's git proxy: `write` for a
   * push, `read` otherwise. The repository is made (empty, `main`) when there is none yet; the caller revokes
   * the token once the request is done.
   */
  async gitAccess(repo: string, scope: 'read' | 'write'): Promise<GitRemote & { tokenId: string }> {
    return this.#pushRemote(repo, PUSH_TOKEN_TTL_SECONDS, scope);
  }

  /** The repository's remote with a write token for one push, which `#revokePushToken` ends once it is done. */
  async #pushRemote(
    repo: string,
    ttlSeconds = PUSH_TOKEN_TTL_SECONDS,
    scope: 'read' | 'write' = 'write',
  ): Promise<GitRemote & { tokenId: string }> {
    const { remote } = await this.ensureRepo(repo);
    const token = await this.#withRepo(repo, (handle) => handle.createToken(scope, ttlSeconds));
    return { url: remote.replace(/\/$/, ''), secret: tokenSecret(token.plaintext), tokenId: token.id };
  }

  /** Ends the write token Artifacts makes with a new repository, which CloudChef never uses (it lasts a day). */
  async #revokeInitialToken(repo: string, token: string): Promise<void> {
    await this.revokeToken(repo, token).catch(() => undefined);
  }

  /** Ends a push's write token; one left behind still expires within minutes. */
  async #revokePushToken(repo: string, remote: { tokenId: string }): Promise<void> {
    await this.revokeToken(repo, remote.tokenId).catch(() => undefined);
  }

  /** Whether the repository exists and has at least one commit. */
  async #holdsHistory(name: string): Promise<boolean> {
    if (!(await this.exists(name))) {
      return false;
    }
    return this.#withRepo(name, async (handle) => (await handle.log({ limit: 1 })).length > 0);
  }

  /** The repository's info, or null when there is none; one still being made is waited for. */
  async #info(name: string): Promise<ArtifactsRepoInfo | null> {
    try {
      return await this.#waitUntilReady(name);
    } catch (error) {
      if (artifactsErrorCode(artifactsErrorSchema.parse(error)) === 'NOT_FOUND') {
        return null;
      }
      throw error;
    }
  }

  async #waitUntilReady(name: string): Promise<ArtifactsRepoInfo> {
    const deadline = Date.now() + READY_WAIT_MS;
    for (;;) {
      try {
        return await this.#withRepo(name, (handle) => handle.info());
      } catch (error) {
        if (!IN_PROGRESS.has(artifactsErrorCode(artifactsErrorSchema.parse(error)) ?? '') || Date.now() > deadline) {
          throw error;
        }
      }
      await abortableSleep(READY_POLL_MS);
    }
  }

  async #withRepo<T>(name: string, operation: (handle: ArtifactsRepo) => Promise<T>): Promise<T> {
    const handle = await this.#artifacts.get(name);
    try {
      return await operation(handle);
    } finally {
      handle[Symbol.dispose]?.();
    }
  }
}

function toCommit(commit: ArtifactsCommitMetadata): RepositoryCommit {
  return {
    hash: commit.hash,
    treeHash: commit.treeHash,
    message: commit.message,
    author: { name: commit.author.name, email: commit.author.email },
    committedAt: commit.committedAt,
    parents: commit.parents,
  };
}

/** One entry of a folder, as the binding and a fetched commit both give it. */
type TreeEntry = Pick<ArtifactsTreeEntry, 'name' | 'hash' | 'mode' | 'type'>;

type FlatTree = {
  root: string;
  files: Map<string, RepositoryTreeFile>;
  blobs: Set<string>;
  trees: Set<string>;
};

async function flattenTree(readTree: (hash: string) => Promise<TreeEntry[] | null>, root: string): Promise<FlatTree> {
  // Every folder of one depth is read together, then the files are listed in the tree's own order.
  const folders = new Map<string, TreeEntry[]>();
  for (let depth = [root]; depth.length > 0;) {
    const deeper = new Set<string>();
    await forEachConcurrently(depth, async (hash) => {
      const entries = await readTree(hash);
      if (!entries) {
        throw new ProjectRepositoryError('A folder in the repository could not be read.', 'not_found');
      }
      folders.set(hash, entries);
      for (const entry of entries) {
        if (entry.type === 'tree') {
          deeper.add(entry.hash);
        }
      }
    });
    depth = [...deeper].filter((hash) => !folders.has(hash));
  }
  const flat: FlatTree = { root, files: new Map(), blobs: new Set(), trees: new Set(folders.keys()) };
  const list = (hash: string, prefix: string): void => {
    for (const entry of folders.get(hash) ?? []) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.type === 'tree') {
        list(entry.hash, path);
      } else {
        flat.blobs.add(entry.hash);
        flat.files.set(path, { path, mode: normalizeMode(entry.mode, entry.type), oid: entry.hash });
      }
    }
  };
  list(root, '');
  return flat;
}

function normalizeMode(mode: string, type: ArtifactsTreeEntryType): string {
  const padded = mode.padStart(6, '0');
  if (/^(100644|100755|120000|160000)$/.test(padded)) {
    return padded;
  }
  return type === 'exec' ? '100755' : type === 'symlink' ? '120000' : type === 'gitlink' ? '160000' : '100644';
}

/** A file system in memory, for git's objects: nothing of it outlives the operation that made it. */
function memoryFs(): isogit.PromiseFsClient {
  return createFsFromVolume(new Volume());
}

async function objectStore(): Promise<ObjectStore> {
  const store = { fs: memoryFs(), gitdir: '/objects.git' };
  await isogit.init({ ...store, bare: true, defaultBranch: MAIN_BRANCH });
  return store;
}

/** Writes the folders of `files` bottom up; `known` trees the repository already has aren't sent again. */
async function writeTrees(
  store: ObjectStore,
  files: ReadonlyMap<string, { mode: string; oid: string }>,
  known: ReadonlySet<string>,
): Promise<{ root: string; written: string[] }> {
  type Folder = { files: Map<string, { mode: string; oid: string }>; folders: Map<string, Folder> };
  const root: Folder = { files: new Map(), folders: new Map() };
  for (const [path, file] of files) {
    const parts = path.split('/');
    const name = parts.pop()!;
    let folder = root;
    for (const part of parts) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { files: new Map(), folders: new Map() };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.set(name, file);
  }
  const written: string[] = [];
  const write = async (folder: Folder): Promise<string> => {
    const tree: isogit.TreeEntry[] = [];
    for (const [name, child] of folder.folders) {
      tree.push({ mode: '040000', path: name, oid: await write(child), type: 'tree' });
    }
    for (const [name, file] of folder.files) {
      tree.push({ mode: file.mode, path: name, oid: file.oid, type: file.mode === '160000' ? 'commit' : 'blob' });
    }
    const oid = await isogit.writeTree({ ...store, tree });
    if (!known.has(oid)) {
      written.push(oid);
    }
    return oid;
  };
  return { root: await write(root), written };
}

async function writeCommit(
  store: ObjectStore,
  args: { tree: string; parents: string[]; message: string; author: RepositoryAuthor },
): Promise<string> {
  const person = {
    name: args.author.name,
    email: args.author.email,
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: 0,
  };
  return isogit.writeCommit({
    ...store,
    commit: {
      message: args.message.endsWith('\n') ? args.message : `${args.message}\n`,
      tree: args.tree,
      parent: args.parents,
      author: person,
      committer: person,
    },
  });
}

async function packObjects(store: ObjectStore, oids: string[]): Promise<Uint8Array> {
  const { packfile } = await isogit.packObjects({ ...store, oids: [...new Set(oids)] });
  if (!packfile) {
    throw new Error('The commit could not be packed.');
  }
  return packfile;
}

/** Why an import could not read its source, in words for the person importing. */
function importError(error: GitSourceError, authorized: boolean): ProjectRepositoryError {
  switch (error.reason) {
    case 'auth_required':
      return new ProjectRepositoryError(
        authorized
          ? `GitHub refused CloudChef access to that repository. To fix it, ${GITHUB_ACCESS_FIX}, then try again.`
          : // Imported as a public repository the App doesn't reach: GitHub says the same for one removed since.
            "That repository wasn't found: it was removed, or it isn't public any more. If it's private now, " +
              `${GITHUB_ACCESS_FIX}, then open the project again.`,
        'auth_required',
      );
    case 'no_repository':
      // GitHub answers a private repository it isn't shown as not found.
      return new ProjectRepositoryError(
        authorized
          ? `The repository could not be imported: ${error.message}.`
          : "That repository wasn't found: it was removed, or it isn't public any more. If it's private now, " +
              `${GITHUB_ACCESS_FIX}, then open the project again.`,
        'not_found',
      );
    case 'not_found':
      return new ProjectRepositoryError(`The repository could not be imported: ${error.message}.`, 'not_found');
    case 'refused':
      return new ProjectRepositoryError(`The repository could not be imported: ${error.message}.`, 'refused');
    case 'too_large':
      return new ProjectRepositoryError(
        `That repository's history is larger than a project may hold (${IMPORT_MAX_PACK_BYTES / 1024 / 1024 / 1024} GB).`,
        'too_large',
      );
    default:
      return new ProjectRepositoryError(
        `The repository could not be imported: ${error.message}. Try again.`,
        'unavailable',
      );
  }
}

/** The blob or tree at `path` in the tree `hash`, or null when it holds nothing there. */
async function entryAt(handle: ArtifactsRepo, hash: string, path: string): Promise<string | null> {
  let tree = hash;
  const parts = path.split('/');
  for (const [index, name] of parts.entries()) {
    const entry = (await handle.readTree(tree))?.find((candidate) => candidate.name === name);
    if (!entry) {
      return null;
    }
    if (index === parts.length - 1) {
      return entry.hash;
    }
    if (entry.type !== 'tree') {
      return null;
    }
    tree = entry.hash;
  }
  return null;
}
