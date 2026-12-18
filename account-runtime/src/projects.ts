import * as z from 'zod/mini';
import {
  accountRuntimeConnectionIdentity,
  type AccountRuntimeConnectionEnv,
} from '../../app/lib/.server/cloudflare/cloudflare-api-runtime-identity';
import { secretFileRefusal } from '../../app/lib/.server/cloudflare/git-proxy';
import {
  abandonProjectImport,
  commitAuthorFor,
  deletableProjectRepository,
  ensureProjectRepository,
  mainRewriteTarget,
  openProject,
  ProjectAccessError,
  ProjectRefusalError,
  ProjectUnavailableError,
  registerProjectImport,
  registerUploadedProject,
  reportMainPushed,
  reportMainRewritten,
} from '../../app/lib/.server/cloudflare/linked-project-client';
import { readBuildPlan, hasDeployableProjectFiles } from '../../app/lib/.server/cloudflare/project-build-plan';
import {
  importedProjectRepo,
  MAIN_BRANCH,
  ProjectRepositories,
  ProjectRepositoryError,
  type RepositoryFileInput,
} from '../../app/lib/.server/cloudflare/project-repository';
import { extractZip, ZipReadError } from '../../app/lib/.server/cloudflare/zip-extract';
import { isSecretFilePath, scanCommit } from '../../app/lib/.server/cloudflare/secret-scanner';
import { PayloadTooLargeError, readBodyBytesWithLimit } from '../../app/lib/bounded-body';
import { base64ToBytes } from '../../app/lib/hex-digest';
import { IMPORT_DIALOG_ACCESS_FIX } from '../../app/lib/github-return-messages';
import { applyTextEdit } from '../../app/lib/text-edit';
import {
  ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES,
  ACCOUNT_RUNTIME_MAX_FILE_BYTES,
  ACCOUNT_RUNTIME_MAX_FILES,
  ACCOUNT_RUNTIME_MAX_PATH_LENGTH,
  ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES,
  ACCOUNT_RUNTIME_MAX_UPLOADED_FILES_BYTES,
  type AccountRuntimeBlob,
  type AccountRuntimeBranch,
  type AccountRuntimeCommit,
  type AccountRuntimeCommitDiffFile,
  type AccountRuntimeSearchMatch,
  type AccountRuntimeTreeEntry,
} from './protocol';
import type { ProjectBuilder } from './project-builder';

export type AccountProjectsEnv = AccountRuntimeConnectionEnv & {
  ARTIFACTS: Artifacts;
  CONTROL_PLANE_SECRET: string;
  CLOUDCHEF_CONTROL_PLANE_ENDPOINT: string;
  PROJECT_BUILDER: DurableObjectNamespace<ProjectBuilder>;
};

const NO_STORE = { 'cache-control': 'no-store' } as const;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,255}$/;
const MAX_DIFF_FILES = 40;
const MAX_DIFF_FILE_BYTES = 32 * 1024;
const MAX_DIFF_TOTAL_BYTES = 256 * 1024;
const MAX_SEARCH_QUERY_CHARS = 200;
const MAX_SEARCH_LIMIT = 200;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LINE_CHARS = 240;
const MAX_SEARCH_TOTAL_BYTES = 12 * 1024 * 1024;

function isSafeRef(ref: string): boolean {
  if (COMMIT_PATTERN.test(ref) || ref === MAIN_BRANCH) {
    return true;
  }
  return (
    BRANCH_PATTERN.test(ref) && !ref.startsWith('/') && !ref.endsWith('/') && !ref.includes('..') && !ref.includes('//')
  );
}

/** Evaluates in the Worker whether `commit` is deployable and whether it can publish inline without a container. */
async function inspectCommitBuildPlan(
  store: ProjectRepositories,
  repo: string,
  commit: string,
): Promise<{ deployable: boolean; isFastStatic: boolean }> {
  const tree = await store.readTreeAt(repo, commit).catch(() => null);
  if (!tree) {
    return { deployable: true, isFastStatic: false };
  }
  if (!hasDeployableProjectFiles(tree.files)) {
    return { deployable: false, isFastStatic: false };
  }
  const plan = await store.withBlobReader(repo, (read) => readBuildPlan(tree.files, read));
  return { deployable: plan.deployable, isFastStatic: plan.deployable && plan.mode === 'static-raw' };
}

/** Evaluates in the Worker whether `commit` is deployable (zero-config web/static, `cloudchef.json`, or legacy config). */
export async function isCommitDeployable(store: ProjectRepositories, repo: string, commit: string): Promise<boolean> {
  return (await inspectCommitBuildPlan(store, repo, commit)).deployable;
}

/** Enqueues a build when the commit is deployable (static site, web app, `cloudchef.json`, or legacy config); code-only commits skip silently. */
async function enqueueDeployIfConfigured(args: {
  env: AccountProjectsEnv;
  store: ProjectRepositories;
  repo: string;
  orgProjectId: string;
  userId: string;
  branch: string;
  commit: string;
  event: string;
  waitForStaticPublish?: boolean;
}): Promise<{
  deployable: boolean;
  deployState?: 'live' | 'failed' | 'not_deployable' | 'building' | 'deploying';
  liveUrl?: string | null;
}> {
  const plan = await inspectCommitBuildPlan(args.store, args.repo, args.commit);
  if (!plan.deployable) {
    return { deployable: false };
  }
  const enqueued = await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(args.orgProjectId))
    .enqueue({
      orgProjectId: args.orgProjectId,
      userId: args.userId,
      branch: args.branch,
      commit: args.commit,
      runInline: Boolean(args.waitForStaticPublish && plan.isFastStatic),
    })
    .catch((error: Error) => {
      console.warn({ event: args.event, message: error.message });
      return null;
    });
  return {
    deployable: true,
    deployState: enqueued?.state ?? (plan.isFastStatic ? 'deploying' : 'building'),
    liveUrl: enqueued?.liveUrl ?? null,
  };
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

function mapErrorResponse(error: Error, fallback: string): Response {
  if (error instanceof ProjectAccessError) {
    return jsonError(error.message, error.status === 404 ? 404 : 403);
  }
  if (error instanceof ProjectRefusalError) {
    return jsonError(error.message, 409);
  }
  if (error instanceof ProjectUnavailableError) {
    return jsonError(error.message, 503);
  }
  if (error instanceof ProjectRepositoryError) {
    const status =
      error.code === 'not_found'
        ? 404
        : error.code === 'auth_required'
          ? 403
          : error.code === 'too_large'
            ? 413
            : error.code === 'refused'
              ? 409
              : 503;
    return jsonError(error.message, status);
  }
  console.error('Account runtime project action failed', error.message);
  return jsonError(fallback, 500);
}

/** `POST /v1/projects/create-empty?name=<name>` */
export async function accountProjectCreateEmptyAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  try {
    const name = args.url.searchParams.get('name')?.trim().slice(0, 80) || 'New project';
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const projectId = crypto.randomUUID();
    const repo = importedProjectRepo(projectId);
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    await store.ensureRepo(repo);
    try {
      await registerUploadedProject(args.env, identity, { orgProjectId: projectId, name, repo, pushed: true });
    } catch (error) {
      if (error instanceof ProjectRefusalError) {
        await store.deleteRepo(repo).catch(() => undefined);
        throw error;
      }
      throw new ProjectUnavailableError(
        "CloudChef couldn't confirm the project was made. Run cloudchef repo list: if it's there, it's ready.",
      );
    }
    return Response.json({ projectId, initialId: projectId }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project could not be made. Try again.')
      : jsonError('The project could not be made. Try again.', 500);
  }
}

/** `POST /v1/projects/upload?name=<name>`: ZIP body -> first commit on main -> ProjectBuilder. */
export async function accountProjectUploadAction(args: {
  request: Request;
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  try {
    const name = args.url.searchParams.get('name')?.trim().slice(0, 80) || 'Uploaded project';
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    let archive: Uint8Array;
    try {
      archive = await readBodyBytesWithLimit(args.request, ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES, 'The ZIP');
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return jsonError(
          `The ZIP is larger than ${ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES / 1024 / 1024} MB. Leave out folders that can be made again, such as node_modules.`,
          413,
        );
      }
      throw error;
    }
    let files: Awaited<ReturnType<typeof extractZip>>;
    try {
      files = await extractZip(archive, {
        maxFiles: ACCOUNT_RUNTIME_MAX_FILES,
        maxFileBytes: ACCOUNT_RUNTIME_MAX_FILE_BYTES,
        maxTotalBytes: ACCOUNT_RUNTIME_MAX_UPLOADED_FILES_BYTES,
      });
    } catch (error) {
      if (error instanceof ZipReadError) {
        return jsonError(error.message, error.code === 'too_large' ? 413 : 400);
      }
      throw error;
    }
    const projectId = crypto.randomUUID();
    const repo = importedProjectRepo(projectId);
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    await store.ensureRepo(repo);
    let commit: string;
    try {
      const committed = await store.commitFiles({
        repo,
        branch: MAIN_BRANCH,
        parent: null,
        replaces: null,
        files,
        message: `Upload ${name}`,
        author: await commitAuthorFor(args.env, identity),
      });
      if ('conflict' in committed) {
        throw new ProjectRepositoryError(
          'The new project was changed while it was being made. Try again.',
          'unavailable',
        );
      }
      commit = committed.commit;
    } catch (error) {
      await store.deleteRepo(repo).catch(() => undefined);
      throw error;
    }
    let deployResult: Awaited<ReturnType<typeof enqueueDeployIfConfigured>> = { deployable: false };
    try {
      await registerUploadedProject(args.env, identity, { orgProjectId: projectId, name, repo });
      deployResult = await enqueueDeployIfConfigured({
        env: args.env,
        store,
        repo,
        orgProjectId: projectId,
        userId: args.userId,
        branch: MAIN_BRANCH,
        commit,
        event: 'upload_deploy_not_started',
        waitForStaticPublish: args.url.searchParams.get('waitForStatic') === '1',
      });
    } catch (error) {
      if (error instanceof ProjectRefusalError) {
        await store.deleteRepo(repo).catch(() => undefined);
        throw error;
      }
      throw new ProjectUnavailableError(
        "CloudChef couldn't confirm the project was added. Reload the projects page: if it's there, it's ready; if not, upload the ZIP again.",
      );
    }
    return Response.json(
      {
        projectId,
        initialId: projectId,
        deployState: deployResult.deployState,
        liveUrl: deployResult.liveUrl,
      },
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The ZIP could not be uploaded. Try again.')
      : jsonError('The ZIP could not be uploaded. Try again.', 500);
  }
}

const importSchema = z.strictObject({
  url: z.string().check(z.minLength(1), z.maxLength(2_048)),
  name: z.optional(z.string().check(z.trim(), z.maxLength(80))),
});

/** `POST /v1/projects/import`: one-time GitHub import into Artifacts, then ProjectBuilder. */
export async function accountProjectImportAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = importSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Give the GitHub repository address to import.', 400);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const name =
      parsed.data.name ||
      new URL(parsed.data.url).pathname
        .split('/')
        .filter(Boolean)
        .at(-1)
        ?.replace(/\.git$/, '') ||
      'project';
    const registered = await registerProjectImport(args.env, identity, { url: parsed.data.url, name });
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    try {
      const repo = await ensureProjectRepository(args.env, identity, store, {
        orgProjectId: registered.projectId,
        repo: null,
        importSource: registered.importSource,
      });
      const commit = await store.head(repo, MAIN_BRANCH);
      if (commit) {
        await enqueueDeployIfConfigured({
          env: args.env,
          store,
          repo,
          orgProjectId: registered.projectId,
          userId: args.userId,
          branch: MAIN_BRANCH,
          commit,
          event: 'import_deploy_not_started',
        });
      }
    } catch (error) {
      const permanent =
        error instanceof ProjectRefusalError ||
        (error instanceof ProjectRepositoryError && error.code !== 'unavailable');
      const reason =
        error instanceof ProjectRepositoryError ||
        error instanceof ProjectRefusalError ||
        error instanceof ProjectUnavailableError
          ? error.message.replace(/ Try again\.$/, '')
          : "Copying the project's code stopped partway.";
      if (!permanent) {
        return jsonError(`${reason} The project was added; retry importing it in a moment.`, 503);
      }
      const abandoned =
        (await abandonProjectImport(args.env, identity, registered.projectId)) ||
        (await abandonProjectImport(args.env, identity, registered.projectId));
      if (abandoned) {
        await store.deleteRepo(importedProjectRepo(registered.projectId)).catch(() => undefined);
        const noLongerPublic =
          !registered.importSource.authorization &&
          error instanceof ProjectRepositoryError &&
          (error.code === 'auth_required' || error.code === 'not_found');
        return jsonError(
          noLongerPublic
            ? `That repository wasn't found: it was removed, or it isn't public. To import a private repository, ${IMPORT_DIALOG_ACCESS_FIX} first. Nothing was added.`
            : `${reason} Nothing was added.`,
          409,
        );
      }
      return jsonError(`${reason} The project was added, but its code couldn't be copied.`, 409);
    }
    return Response.json(
      { projectId: registered.projectId, initialId: registered.projectId },
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The repository could not be imported. Try again.')
      : jsonError('The repository could not be imported. Try again.', 500);
  }
}

const copySchema = z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(80)),
  copiedFrom: z.uuid(),
  source: z.strictObject({
    url: z.url({ protocol: /^https$/ }),
    authorization: z.string().check(z.minLength(1), z.maxLength(4_096)),
    branch: z.string().check(z.minLength(1), z.maxLength(256)),
  }),
});

/** `POST /v1/projects/copy`: copy another project's history into a new project in this account. */
export async function accountProjectCopyAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = copySchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Say what to copy, and the new project’s name.', 400);
  }
  const { name, copiedFrom, source } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const projectId = crypto.randomUUID();
    const repo = importedProjectRepo(projectId);
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    let commit: string;
    try {
      ({ commit } = await store.importFromUrl({
        url: source.url,
        authorization: source.authorization,
        branch: source.branch,
        repo,
      }));
    } catch (error) {
      await store.deleteRepo(repo).catch(() => undefined);
      throw error;
    }
    try {
      await registerUploadedProject(args.env, identity, { orgProjectId: projectId, name, repo, copiedFrom });
    } catch (error) {
      if (error instanceof ProjectRefusalError) {
        await store.deleteRepo(repo).catch(() => undefined);
        throw error;
      }
      throw new ProjectUnavailableError(
        "CloudChef couldn't confirm the copy was made. Reload the projects page: if it's there, it's ready.",
      );
    }
    await enqueueDeployIfConfigured({
      env: args.env,
      store,
      repo,
      orgProjectId: projectId,
      userId: args.userId,
      branch: MAIN_BRANCH,
      commit,
      event: 'copy_deploy_not_started',
    });
    return Response.json({ projectId, initialId: projectId }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The copy could not be made. Try again.')
      : jsonError('The copy could not be made. Try again.', 500);
  }
}

const readAccessSchema = z.strictObject({ orgProjectId: z.uuid() });

/** `POST /v1/projects/read-access`: temporary read-only fork + token for copying a project. */
export async function accountProjectReadAccessAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const parsed = readAccessSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name the project.', 400);
  }
  if (args.scopedProjectId && parsed.data.orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(
      args.env,
      identity,
      parsed.data.orgProjectId,
      args.readOnly ? { readOnly: true } : {},
    );
    if (!project.repo) {
      return jsonError('That project has no code yet.', 404);
    }
    const access = await new ProjectRepositories(args.env.ARTIFACTS).readAccess(project.repo);
    return Response.json(
      {
        url: access.remote,
        authorization: `Basic ${btoa(`x:${access.token}`)}`,
        branch: project.defaultBranch,
        tokenId: access.tokenId,
        expiresAt: Date.parse(access.expiresAt),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project could not be read. Try again.')
      : jsonError('The project could not be read. Try again.', 500);
  }
}

const revokeReadAccessSchema = z.strictObject({ orgProjectId: z.uuid(), tokenId: z.uuid() });

/** `POST /v1/read-access/revoke` */
export async function accountRevokeReadAccessAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  scopedProjectId?: string;
}): Promise<Response> {
  const parsed = revokeReadAccessSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name the token.', 400);
  }
  if (args.scopedProjectId && parsed.data.orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    await new ProjectRepositories(args.env.ARTIFACTS).endReadAccess(parsed.data.tokenId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The token could not be revoked. Try again.')
      : jsonError('The token could not be revoked. Try again.', 500);
  }
}

const deleteRepositorySchema = z.strictObject({ orgProjectId: z.uuid() });

/** `POST /v1/projects/delete-repository` */
export async function accountDeleteProjectRepositoryAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = deleteRepositorySchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name the project.', 400);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const repo = await deletableProjectRepository(args.env, identity, parsed.data.orgProjectId);
    if (repo) {
      await new ProjectRepositories(args.env.ARTIFACTS).deleteRepo(repo);
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project’s code could not be deleted. Try again.')
      : jsonError('The project’s code could not be deleted. Try again.', 500);
  }
}

const rewriteMainSchema = z.strictObject({
  orgProjectId: z.uuid(),
  branch: z.string().check(
    z.regex(/^[A-Za-z0-9._/-]{1,255}$/),
    z.refine((branch) => branch !== MAIN_BRANCH && !branch.includes('..')),
  ),
  commit: z.string().check(z.regex(/^[0-9a-f]{40}$/)),
  expected: z.string().check(z.regex(/^[0-9a-f]{40}$/)),
});

/** `POST /v1/projects/rewrite-main` */
export async function accountRewriteMainAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = rewriteMainSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name the project, a branch other than main with its commit, and main’s commit to replace.', 400);
  }
  const { orgProjectId, branch, commit, expected } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const target = await mainRewriteTarget(args.env, identity, orgProjectId);
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const refs = await store.refs(target.repo);
    const branchHead = refs.get(`refs/heads/${branch}`);
    const mainHead = refs.get(`refs/heads/${MAIN_BRANCH}`);
    if (!branchHead) {
      return jsonError(`${branch} isn’t a branch of this project. Push the new history to it first.`, 404);
    }
    if (branchHead !== commit) {
      return jsonError(
        `${branch} has changed since you read it (it is at ${branchHead.slice(0, 7)} now). Try again.`,
        409,
      );
    }
    if (mainHead !== expected) {
      return jsonError(
        `main has changed since you read it (it is at ${mainHead?.slice(0, 7) ?? 'nothing'} now), so it was left as it is. Look at what’s new on main, then try again.`,
        409,
      );
    }
    if (commit === expected) {
      return jsonError(`main is already at ${commit.slice(0, 7)}.`, 409);
    }
    const fastForward = await store.isAncestor(target.repo, expected, commit);
    const secrets =
      fastForward === null
        ? null
        : fastForward
          ? await store.secretFilesPushed(target.repo, expected, commit)
          : await store.secretFilesIntroduced(target.repo, expected, commit);
    if (secrets === null) {
      return jsonError(`${branch}’s history is too long for CloudChef to check, so main was left as it is.`, 422);
    }
    if (secrets[0] !== undefined) {
      return jsonError(secretFileRefusal(secrets[0]), 422);
    }
    const notMoved = await store.replaceMain(target.repo, { from: expected, to: commit });
    if (notMoved) {
      return jsonError(`main has changed since you read it, so it was left as it is (${notMoved}). Try again.`, 409);
    }
    const record = fastForward
      ? reportMainPushed(args.env, identity, { orgProjectId, oldCommit: expected, newCommit: commit })
      : reportMainRewritten(args.env, identity, { orgProjectId, branch, oldCommit: expected, newCommit: commit });
    const recorded = await record.then(
      () => true,
      (error: Error) => {
        console.error({
          event: fastForward ? 'main_push_not_recorded' : 'main_rewrite_not_recorded',
          orgProjectId,
          expected,
          commit,
          message: error.message,
        });
        return false;
      },
    );
    await enqueueDeployIfConfigured({
      env: args.env,
      store,
      repo: target.repo,
      orgProjectId,
      userId: args.userId,
      branch: MAIN_BRANCH,
      commit,
      event: 'push_deploy_not_started',
    });
    return Response.json(
      { oldCommit: expected, newCommit: commit, rewritten: !fastForward, recorded },
      { headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'main couldn’t be rewritten. Try again.')
      : jsonError('main couldn’t be rewritten. Try again.', 500);
  }
}

const deployRetrySchema = z.object({
  orgProjectId: z.uuid(),
  deploymentId: z.uuid(),
  toWantedWorker: z.optional(z.literal(true)),
});

/** `POST /v1/projects/deploy`: retry a failed deploy or redeploy to the config's Worker name. */
export async function accountProjectDeployRetryAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = deployRetrySchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name the project and the deploy.', 400);
  }
  try {
    const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(parsed.data.orgProjectId));
    return Response.json(
      await builder.retry({
        orgProjectId: parsed.data.orgProjectId,
        userId: args.userId,
        deploymentId: parsed.data.deploymentId,
        toWantedWorker: parsed.data.toWantedWorker,
      }),
      { status: 202, headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, "The deploy couldn't start again. Try again.")
      : jsonError("The deploy couldn't start again. Try again.", 500);
  }
}

const tabBuildSchema = z.object({ project: z.uuid(), tab: z.uuid(), deployment: z.optional(z.uuid()) });

/**
 * `POST /v1/projects/tab-build?project=<id>&tab=<id>`: the build a member's open tab should do now, if any. With
 * `&deployment=<id>`, what it made of one: a form with its `log` and, when it succeeded, the `site` as a ZIP.
 */
export async function accountProjectTabBuildAction(args: {
  request: Request;
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = tabBuildSchema.safeParse(Object.fromEntries(args.url.searchParams));
  if (!parsed.success) {
    return jsonError('Name the project and the tab.', 400);
  }
  const { project, tab, deployment } = parsed.data;
  const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(project));
  if (!deployment) {
    return Response.json({ build: await builder.tabBuild(tab) }, { headers: NO_STORE });
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to GhostBuild.', 503);
    }
    if ((await openProject(args.env, identity, project)).role !== 'edit') {
      return jsonError('You can view this project but not change it.', 403);
    }
    const body = await readBodyBytesWithLimit(args.request, ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES, 'The site');
    const form = await new Response(body, { headers: args.request.headers }).formData();
    const site = form.get('site');
    const accepted = await builder.finishTabBuild({
      deploymentId: deployment,
      log: String(form.get('log') ?? ''),
      site: site instanceof Blob ? new Uint8Array(await site.arrayBuffer()) : null,
    });
    return Response.json({ accepted }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return jsonError(error.message, 413);
    }
    const unread = 'The built site couldn’t be read.';
    return error instanceof Error ? mapErrorResponse(error, unread) : jsonError(unread, 400);
  }
}

/** `GET /v1/projects/deploy-log?project=<id>&deployment=<id>` */
export async function accountProjectDeployLogAction(args: { url: URL; env: AccountProjectsEnv }): Promise<Response> {
  const parsed = deployRetrySchema.safeParse({
    orgProjectId: args.url.searchParams.get('project'),
    deploymentId: args.url.searchParams.get('deployment'),
  });
  if (!parsed.success) {
    return jsonError('Name the project and the deploy.', 400);
  }
  const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(parsed.data.orgProjectId));
  const log = await builder.log(parsed.data.deploymentId);
  return log === null
    ? jsonError('No log was kept for that deploy in this account runtime.', 404)
    : new Response(log, { headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE } });
}

/** `GET /v1/projects/archive?project=<id>&ref=<commit|branch>` */
export async function accountProjectArchiveAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a valid branch or version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!project.repo || !(await store.head(project.repo))) {
      return jsonError('This project has no saved versions yet.', 404);
    }
    const commit = await store.resolve(project.repo, ref);
    if (!commit) {
      return jsonError('That version is not in the project.', 404);
    }
    const folder = `${folderName(project.name)}-${commit.hash.slice(0, 7)}`;
    const { stream } = await store.archiveZip(project.repo, commit.hash, folder);
    return new Response(stream, {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${folder}.zip"`,
        ...NO_STORE,
      },
    });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project could not be downloaded. Try again.')
      : jsonError('The project could not be downloaded. Try again.', 500);
  }
}

/** `GET /v1/projects/commits?project=<id>&ref=main&limit=50&offset=0` */
export async function accountProjectCommitsAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a valid branch or version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  const limit = Math.min(Math.max(Number.parseInt(args.url.searchParams.get('limit') ?? '50', 10) || 50, 1), 200);
  const offset = Math.max(Number.parseInt(args.url.searchParams.get('offset') ?? '0', 10) || 0, 0);
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json({ commits: [] }, { headers: NO_STORE });
    }
    const commits: AccountRuntimeCommit[] = (
      await new ProjectRepositories(args.env.ARTIFACTS).log(project.repo, { ref, limit, offset })
    ).map((commit) => ({
      hash: commit.hash,
      message: commit.message,
      author: commit.author,
      committedAt: commit.committedAt,
      parents: commit.parents,
    }));
    return Response.json({ commits }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project history could not be read.')
      : jsonError('The project history could not be read.', 500);
  }
}

/** `GET /v1/projects/tree?project=<id>&ref=<commit|branch>` */
export async function accountProjectTreeAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a valid branch or version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json({ commit: null, files: [] }, { headers: NO_STORE });
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!(await store.resolve(project.repo, ref))) {
      return Response.json({ commit: null, files: [] }, { headers: NO_STORE });
    }
    const { commit, files } = await store.readTreeAt(project.repo, ref);
    const entries: AccountRuntimeTreeEntry[] = files.map((file) => ({
      path: file.path,
      mode: file.mode,
      oid: file.oid,
    }));
    return Response.json(
      {
        commit: {
          hash: commit.hash,
          message: commit.message,
          author: commit.author,
          committedAt: commit.committedAt,
          parents: commit.parents,
        },
        files: entries,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The project files could not be read.')
      : jsonError('The project files could not be read.', 500);
  }
}

/** `GET /v1/projects/blob?project=<id>&ref=<commit|branch>&path=<file path>` */
export async function accountProjectBlobAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  const path = args.url.searchParams.get('path') ?? '';
  if (
    !z.uuid().safeParse(orgProjectId).success ||
    !isSafeRef(ref) ||
    !path ||
    path.length > ACCOUNT_RUNTIME_MAX_PATH_LENGTH
  ) {
    return jsonError('Name a project, a branch or version, and a file path.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return jsonError('That file is not in the project.', 404);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const { files } = await store.readTreeAt(project.repo, ref);
    const entry = files.find((file) => file.path === path);
    if (!entry) {
      return jsonError('That file is not in the project.', 404);
    }
    const bytes = await store.readBlob(project.repo, entry.oid);
    const sample = bytes.subarray(0, Math.min(bytes.byteLength, 8_192));
    const binary = sample.includes(0);
    const truncated = bytes.byteLength > ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES;
    const content = binary
      ? null
      : new TextDecoder('utf-8', { fatal: false }).decode(
          truncated ? bytes.subarray(0, ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES) : bytes,
        );
    const blob: AccountRuntimeBlob = {
      path: entry.path,
      oid: entry.oid,
      size: bytes.byteLength,
      binary,
      truncated,
      content,
    };
    return Response.json(blob, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'That file could not be read.')
      : jsonError('That file could not be read.', 500);
  }
}

const MAX_BATCH_BLOBS = 10;
const MAX_BATCH_BLOBS_TOTAL_BYTES = 1_536 * 1024;
const MAX_OVERVIEW_TREE_PATHS = 80;
const OVERVIEW_KEY_FILE_LIMITS: readonly { path: string; maxBytes: number }[] = [
  { path: 'ghostbuild.json', maxBytes: 16 * 1024 },
  { path: 'cloudchef.json', maxBytes: 16 * 1024 },
  { path: 'package.json', maxBytes: 16 * 1024 },
  { path: 'README.md', maxBytes: 4 * 1024 },
];

const batchBlobsBodySchema = z.strictObject({
  orgProjectId: z.uuid(),
  ref: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(255))),
  paths: z
    .array(z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)))
    .check(z.minLength(1), z.maxLength(MAX_BATCH_BLOBS)),
});

function decodeBlobEntry(path: string, oid: string, bytes: Uint8Array, maxBytes: number): AccountRuntimeBlob {
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 8_192));
  const binary = sample.includes(0);
  const truncated = bytes.byteLength > maxBytes;
  const content = binary
    ? null
    : new TextDecoder('utf-8', { fatal: false }).decode(truncated ? bytes.subarray(0, maxBytes) : bytes);
  return {
    path,
    oid,
    size: bytes.byteLength,
    binary,
    truncated,
    content,
  };
}

/** `POST /v1/projects/blobs`: reads up to 10 project files in parallel within one repository session. */
export async function accountProjectBlobsAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const parsed = batchBlobsBodySchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError(`Provide orgProjectId and 1-${MAX_BATCH_BLOBS} file paths.`, 400);
  }
  const { orgProjectId, paths } = parsed.data;
  const ref = parsed.data.ref ?? MAIN_BRANCH;
  if (!isSafeRef(ref)) {
    return jsonError('Name a valid branch or version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  const uniquePaths = [...new Set(paths)];
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to GhostBuild.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json(
        { commit: null, ref, files: uniquePaths.map((path) => ({ path, missing: true })) },
        { headers: NO_STORE },
      );
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const { commit, files: treeFiles } = await store.readTreeAt(project.repo, ref);
    const entryByPath = new Map(treeFiles.map((file) => [file.path, file]));
    const results = await store.withBlobReader(project.repo, async (read) => {
      const loaded = await Promise.all(
        uniquePaths.map(async (path) => {
          const entry = entryByPath.get(path);
          if (!entry) {
            return { path, missing: true as const };
          }
          const bytes = await read(entry.oid);
          return { entry, bytes };
        }),
      );
      let remainingBytes = MAX_BATCH_BLOBS_TOTAL_BYTES;
      return loaded.map((item) => {
        if ('missing' in item) {
          return item;
        }
        const budget = Math.min(ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES, Math.max(remainingBytes, 0));
        const decoded = decodeBlobEntry(item.entry.path, item.entry.oid, item.bytes, budget);
        if (!decoded.binary && decoded.content) {
          remainingBytes -= Math.min(item.bytes.byteLength, budget);
        }
        return decoded;
      });
    });
    return Response.json({ commit: commit.hash, ref, files: results }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Those files could not be read.')
      : jsonError('Those files could not be read.', 500);
  }
}

/** `GET /v1/projects/overview?project=<id>&ref=<branch|commit>`: compact file list + key config files in one hop. */
export async function accountProjectOverviewAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a valid branch or version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to GhostBuild.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json(
        { commit: null, ref, totalFiles: 0, files: [], truncated: false, keyFiles: {} },
        { headers: NO_STORE },
      );
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!(await store.resolve(project.repo, ref))) {
      return Response.json(
        { commit: null, ref, totalFiles: 0, files: [], truncated: false, keyFiles: {} },
        { headers: NO_STORE },
      );
    }
    const outcome = await store.withCommit(project.repo, ref, async ({ commit, files, read }) => {
      const sortedPaths = files.map((file) => file.path).sort();
      const byPath = new Map(files.map((file) => [file.path, file]));
      const targets = [...OVERVIEW_KEY_FILE_LIMITS];
      if (!byPath.has('package.json') && byPath.has('index.html')) {
        targets.push({ path: 'index.html', maxBytes: 16 * 1024 });
      }
      const keyFiles: Record<string, { content: string; truncated: boolean }> = {};
      await Promise.all(
        targets.map(async ({ path, maxBytes }) => {
          const entry = byPath.get(path);
          if (!entry) {
            return;
          }
          try {
            const bytes = await read(entry.oid);
            const decoded = decodeBlobEntry(entry.path, entry.oid, bytes, maxBytes);
            if (!decoded.binary && decoded.content !== null) {
              keyFiles[path] = { content: decoded.content, truncated: decoded.truncated };
            }
          } catch {
            // Skip unreadable optional overview files cleanly.
          }
        }),
      );
      return {
        commit: commit.hash,
        ref,
        totalFiles: sortedPaths.length,
        files: sortedPaths.slice(0, MAX_OVERVIEW_TREE_PATHS),
        truncated: sortedPaths.length > MAX_OVERVIEW_TREE_PATHS,
        keyFiles,
      };
    });
    return Response.json(outcome, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Project overview could not be read.')
      : jsonError('Project overview could not be read.', 500);
  }
}

/** `GET /v1/projects/search?project=<id>&q=<query>[&ref=main&prefix=...&caseSensitive=1&regex=1&limit=50]` */
export async function accountProjectSearchAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  const query = args.url.searchParams.get('q') ?? '';
  const rawPrefix = args.url.searchParams.get('prefix') ?? '';
  const prefix = rawPrefix.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  const caseSensitive =
    args.url.searchParams.get('caseSensitive') === '1' || args.url.searchParams.get('caseSensitive') === 'true';
  const useRegex = args.url.searchParams.get('regex') === '1' || args.url.searchParams.get('regex') === 'true';
  const rawLimit = Number.parseInt(args.url.searchParams.get('limit') ?? String(DEFAULT_SEARCH_LIMIT), 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), MAX_SEARCH_LIMIT) : DEFAULT_SEARCH_LIMIT;

  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a valid branch or version.', 400);
  }
  if (!query || query.length > MAX_SEARCH_QUERY_CHARS) {
    return jsonError(`Provide a search query between 1 and ${MAX_SEARCH_QUERY_CHARS} characters.`, 400);
  }
  if (prefix.length > ACCOUNT_RUNTIME_MAX_PATH_LENGTH) {
    return jsonError('Prefix is too long.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }

  let matcher: (line: string) => boolean;
  if (useRegex) {
    try {
      const pattern = new RegExp(query, caseSensitive ? '' : 'i');
      matcher = (line) => pattern.test(line);
    } catch {
      return jsonError('Invalid regular expression in search query.', 400);
    }
  } else {
    const needle = caseSensitive ? query : query.toLowerCase();
    matcher = caseSensitive ? (line) => line.includes(needle) : (line) => line.toLowerCase().includes(needle);
  }

  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to GhostBuild.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json(
        { commit: null, ref, query, truncated: false, scannedFiles: 0, skippedFiles: 0, matches: [] },
        { headers: NO_STORE },
      );
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!(await store.resolve(project.repo, ref))) {
      return Response.json(
        { commit: null, ref, query, truncated: false, scannedFiles: 0, skippedFiles: 0, matches: [] },
        { headers: NO_STORE },
      );
    }
    const outcome = await store.withCommit(project.repo, ref, async ({ commit, files, read }) => {
      const candidates = files
        .filter((file) => {
          if (file.mode !== '100644' && file.mode !== '100755') {
            return false;
          }
          if (!prefix) {
            return true;
          }
          return file.path === prefix || file.path.startsWith(`${prefix}/`);
        })
        .sort((a, b) => a.path.localeCompare(b.path));

      const matches: AccountRuntimeSearchMatch[] = [];
      let scannedFiles = 0;
      let skippedFiles = 0;
      let scannedBytes = 0;
      let truncated = false;
      const decoder = new TextDecoder('utf-8', { fatal: false });

      for (const file of candidates) {
        if (matches.length >= limit || scannedBytes >= MAX_SEARCH_TOTAL_BYTES) {
          truncated = true;
          break;
        }
        let bytes: Uint8Array;
        try {
          bytes = await read(file.oid);
        } catch {
          skippedFiles += 1;
          continue;
        }
        if (bytes.byteLength > ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES) {
          skippedFiles += 1;
          continue;
        }
        const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4_096));
        if (sample.includes(0)) {
          skippedFiles += 1;
          continue;
        }
        scannedFiles += 1;
        scannedBytes += bytes.byteLength;
        const lines = decoder.decode(bytes).split('\n');
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index]!.replace(/\r$/, '');
          if (!matcher(line)) {
            continue;
          }
          if (matches.length >= limit) {
            truncated = true;
            break;
          }
          const preview = line.length > MAX_SEARCH_LINE_CHARS ? `${line.slice(0, MAX_SEARCH_LINE_CHARS)}…` : line;
          matches.push({ path: file.path, line: index + 1, text: preview });
        }
      }
      return {
        commit: commit.hash,
        ref,
        query,
        truncated,
        scannedFiles,
        skippedFiles,
        matches,
      };
    });
    return Response.json(outcome, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Search could not be completed. Try again.')
      : jsonError('Search could not be completed. Try again.', 500);
  }
}

/** `GET /v1/projects/safety-scan?project=<id>&ref=main`: checks a commit for committed `.env` files or hardcoded secrets. */
export async function accountProjectSafetyScanAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !isSafeRef(ref)) {
    return jsonError('Name one project and a ref.', 400);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, { readOnly: true });
    if (!project.repo) {
      return Response.json(
        { commit: null, ok: true, complete: true, skippedFiles: 0, findings: [] },
        { headers: NO_STORE },
      );
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!(await store.head(project.repo))) {
      return Response.json(
        { commit: null, ok: true, complete: true, skippedFiles: 0, findings: [] },
        { headers: NO_STORE },
      );
    }
    const result = await store.withCommit(project.repo, ref, (opened) => scanCommit(opened));
    return Response.json(
      {
        commit: result.commit,
        ok: result.complete && result.findings.length === 0,
        complete: result.complete,
        skippedFiles: result.skippedFiles,
        findings: result.findings,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The safety check could not be run right now.')
      : jsonError('The safety check could not be run right now.', 500);
  }
}

const restoreSchema = z.object({
  orgProjectId: z.uuid(),
  commit: z.string().check(z.regex(/^[0-9a-f]{40}$/)),
});

/**
 * `POST /v1/projects/restore`: creates a forward commit on `main` whose snapshot matches `commit`, reports the push,
 * and triggers `ProjectBuilder` to publish the restored version live.
 */
export async function accountProjectRestoreAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = restoreSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name one project and the version to restore.', 400);
  }
  const { orgProjectId, commit } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('You can view this project but not change it.', 403);
    }
    if (!project.repo) {
      return jsonError('This project has no saved versions yet.', 404);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const author = project.member ?? (await commitAuthorFor(args.env, identity));
    const outcome = await store.restoreMainToCommit({
      repo: project.repo,
      commit,
      author,
      message: `Restore version ${commit.slice(0, 7)}`,
    });
    if ('missing' in outcome) {
      return jsonError('That version was not found in this project.', 404);
    }
    if ('already' in outcome) {
      return jsonError('That version is already the latest on main.', 409);
    }
    if ('moved' in outcome) {
      return jsonError('Another change landed on main at the same time. Try again.', 409);
    }
    await reportMainPushed(args.env, identity, {
      orgProjectId,
      oldCommit: outcome.restored.from,
      newCommit: outcome.restored.to,
    }).catch((error: Error) =>
      console.warn({ event: 'restore_push_not_recorded', orgProjectId, message: error.message }),
    );
    await enqueueDeployIfConfigured({
      env: args.env,
      store,
      repo: project.repo,
      orgProjectId,
      userId: args.userId,
      branch: MAIN_BRANCH,
      commit: outcome.restored.to,
      event: 'restore_deploy_not_started',
    });
    return Response.json(
      {
        oldCommit: outcome.restored.from,
        newCommit: outcome.restored.to,
        sourceCommit: outcome.restored.sourceCommit,
      },
      { status: 202, headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'That version could not be restored. Try again.')
      : jsonError('That version could not be restored. Try again.', 500);
  }
}

/** `GET /v1/projects/branches?project=<id>`: lists branches in the project's Artifacts repository. */
export async function accountProjectBranchesAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  if (!z.uuid().safeParse(orgProjectId).success) {
    return jsonError('Name one project.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return Response.json({ defaultBranch: project.defaultBranch, branches: [] }, { headers: NO_STORE });
    }
    const refs = await new ProjectRepositories(args.env.ARTIFACTS).refs(project.repo);
    const branches: AccountRuntimeBranch[] = [...refs.entries()]
      .filter(([ref]) => ref.startsWith('refs/heads/'))
      .map(([ref, commit]) => ({ name: ref.slice('refs/heads/'.length), commit }))
      .sort((a, b) =>
        a.name === project.defaultBranch ? -1 : b.name === project.defaultBranch ? 1 : a.name.localeCompare(b.name),
      );
    return Response.json({ defaultBranch: project.defaultBranch, branches }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Branches could not be loaded.')
      : jsonError('Branches could not be loaded.', 500);
  }
}

const deleteBranchSchema = z.strictObject({
  orgProjectId: z.uuid(),
  branch: z.string().check(
    z.regex(BRANCH_PATTERN),
    z.refine((branch) => branch !== MAIN_BRANCH && isSafeRef(branch)),
  ),
});

/** `POST /v1/projects/branches/delete`: deletes a non-main branch from the project's repository. */
export async function accountProjectDeleteBranchAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = deleteBranchSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name a project and a branch other than main to delete.', 400);
  }
  const { orgProjectId, branch } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('You can view this project but not change it.', 403);
    }
    if (!project.repo) {
      return jsonError('That branch was not found.', 404);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const refs = await store.refs(project.repo);
    if (!refs.has(`refs/heads/${branch}`)) {
      return jsonError(`Branch "${branch}" was not found.`, 404);
    }
    await store.setBranch(project.repo, branch, null);
    return Response.json({ deleted: branch }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The branch could not be deleted. Try again.')
      : jsonError('The branch could not be deleted. Try again.', 500);
  }
}

type DecodedBoundedText = { text: string | null; binary: boolean; truncated: boolean };

function decodeBoundedText(bytes: Uint8Array): DecodedBoundedText {
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4_096));
  if (sample.includes(0)) {
    return { text: null, binary: true, truncated: false };
  }
  const truncated = bytes.byteLength > MAX_DIFF_FILE_BYTES;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(
    truncated ? bytes.subarray(0, MAX_DIFF_FILE_BYTES) : bytes,
  );
  return { text, binary: false, truncated };
}

/** `GET /v1/projects/commit-diff?project=<id>&commit=<sha>`: changed files and bounded text snapshots for one commit. */
export async function accountProjectCommitDiffAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const commitHash = args.url.searchParams.get('commit') ?? '';
  if (!z.uuid().safeParse(orgProjectId).success || !COMMIT_PATTERN.test(commitHash)) {
    return jsonError('Name a project and a saved version.', 400);
  }
  if (args.scopedProjectId && orgProjectId !== args.scopedProjectId) {
    return jsonError('Forbidden', 403);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, args.readOnly ? { readOnly: true } : {});
    if (!project.repo) {
      return jsonError('This project has no saved versions yet.', 404);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const { commit, files: afterFiles } = await store.readTreeAt(project.repo, commitHash);
    const parentHash = commit.parents[0] ?? null;
    const beforeFiles = parentHash ? (await store.readTreeAt(project.repo, parentHash)).files : [];
    const beforeMap = new Map(beforeFiles.map((file) => [file.path, file.oid]));
    const afterMap = new Map(afterFiles.map((file) => [file.path, file.oid]));
    const paths = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort();

    const changed: { path: string; status: 'added' | 'modified' | 'removed'; beforeOid?: string; afterOid?: string }[] =
      [];
    for (const path of paths) {
      const beforeOid = beforeMap.get(path);
      const afterOid = afterMap.get(path);
      if (beforeOid === afterOid) {
        continue;
      }
      changed.push({
        path,
        status: !beforeOid ? 'added' : !afterOid ? 'removed' : 'modified',
        beforeOid,
        afterOid,
      });
    }

    let totalBytes = 0;
    const files: AccountRuntimeCommitDiffFile[] = [];
    for (const item of changed.slice(0, MAX_DIFF_FILES)) {
      if (totalBytes >= MAX_DIFF_TOTAL_BYTES) {
        files.push({ path: item.path, status: item.status, before: null, after: null, binary: false, truncated: true });
        continue;
      }
      const [beforeBytes, afterBytes] = await Promise.all([
        item.beforeOid ? store.readBlob(project.repo, item.beforeOid) : Promise.resolve(null),
        item.afterOid ? store.readBlob(project.repo, item.afterOid) : Promise.resolve(null),
      ]);
      const before = beforeBytes ? decodeBoundedText(beforeBytes) : null;
      const after = afterBytes ? decodeBoundedText(afterBytes) : null;
      const binary = Boolean(before?.binary || after?.binary);
      const truncated = Boolean(before?.truncated || after?.truncated);
      if (!binary) {
        totalBytes += (before?.text?.length ?? 0) + (after?.text?.length ?? 0);
      }
      files.push({
        path: item.path,
        status: item.status,
        before: binary ? null : (before?.text ?? null),
        after: binary ? null : (after?.text ?? null),
        binary,
        truncated,
      });
    }

    return Response.json(
      {
        commit: {
          hash: commit.hash,
          message: commit.message,
          author: commit.author,
          committedAt: commit.committedAt,
          parents: commit.parents,
        },
        parent: parentHash,
        totalChanged: changed.length,
        files,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Changes for that version could not be read.')
      : jsonError('Changes for that version could not be read.', 500);
  }
}

const MAX_COMMIT_PAYLOAD_BYTES = 8 * 1024 * 1024;

const commitFileEntrySchema = z.strictObject({
  path: z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)),
  content: z.string(),
  encoding: z.optional(z.enum(['utf8', 'base64'])),
});

const commitEditEntrySchema = z.strictObject({
  path: z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)),
  oldText: z.string().check(z.minLength(1)),
  newText: z.string(),
  replaceAll: z.optional(z.boolean()),
});

const commitFilesBodySchema = z.strictObject({
  orgProjectId: z.uuid(),
  branch: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(255))),
  message: z.optional(z.string().check(z.trim(), z.minLength(1))),
  files: z.optional(z.array(commitFileEntrySchema)),
  edits: z.optional(z.array(commitEditEntrySchema).check(z.maxLength(50))),
  deletePaths: z.optional(
    z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH))),
  ),
  replaceAll: z.optional(z.boolean()),
  waitForStaticPublish: z.optional(z.boolean()),
});

function isSafeRepoFilePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.endsWith('/') || path.includes('\\')) {
    return false;
  }
  for (let index = 0; index < path.length; index += 1) {
    if (path.charCodeAt(index) < 32) {
      return false;
    }
  }
  const segments = path.split('/');
  return !segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment === '.git');
}

/**
 * `POST /v1/projects/commit`: commits added/updated/deleted files directly into a project's git repository (used by
 * GhostBuild's remote MCP server so desktop AI apps like Antigravity, Claude Desktop, and Codex can store code and
 * ship to production without needing a local CLI or git install).
 */
export async function accountProjectCommitAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  let rawBytes: Uint8Array;
  try {
    rawBytes = await readBodyBytesWithLimit(args.request, MAX_COMMIT_PAYLOAD_BYTES, 'The commit payload');
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return jsonError('Commit payload exceeds 8 MB. Split large changes into smaller pushes.', 413);
    }
    throw error;
  }
  let parsed: ReturnType<typeof commitFilesBodySchema.safeParse>;
  try {
    parsed = commitFilesBodySchema.safeParse(JSON.parse(new TextDecoder().decode(rawBytes)));
  } catch {
    return jsonError('Commit body must be valid JSON.', 400);
  }
  if (!parsed.success) {
    return jsonError('Provide orgProjectId and at least one file, edit, or deletePath.', 400);
  }
  const { orgProjectId, replaceAll = false } = parsed.data;
  const branch = parsed.data.branch ?? MAIN_BRANCH;
  const filesInput = parsed.data.files ?? [];
  const editsInput = parsed.data.edits ?? [];
  const deletePaths = parsed.data.deletePaths ?? [];
  const message = parsed.data.message ?? 'Update project via GhostBuild MCP';
  if (filesInput.length === 0 && editsInput.length === 0 && deletePaths.length === 0) {
    return jsonError('Provide at least one file, edit, or path to delete.', 400);
  }
  if (replaceAll && editsInput.length > 0) {
    return jsonError('Cannot combine replaceAll with surgical edits.', 400);
  }
  if (!isSafeRef(branch) || COMMIT_PATTERN.test(branch)) {
    return jsonError('Use a valid branch name (such as main or feature/nav).', 400);
  }
  for (const path of deletePaths) {
    if (!isSafeRepoFilePath(path)) {
      return jsonError(`Invalid file path "${path}". Use clean relative paths inside the project.`, 400);
    }
  }
  for (const edit of editsInput) {
    if (!isSafeRepoFilePath(edit.path)) {
      return jsonError(`Invalid file path "${edit.path}". Use clean relative paths inside the project.`, 400);
    }
    if (isSecretFilePath(edit.path)) {
      return jsonError(secretFileRefusal(edit.path), 422);
    }
  }
  const decodedFiles: Array<{ path: string; bytes: Uint8Array }> = [];
  let totalAddedBytes = 0;
  for (const file of filesInput) {
    if (!isSafeRepoFilePath(file.path)) {
      return jsonError(`Invalid file path "${file.path}". Use clean relative paths inside the project.`, 400);
    }
    if (isSecretFilePath(file.path)) {
      return jsonError(secretFileRefusal(file.path), 422);
    }
    let bytes: Uint8Array;
    if (file.encoding === 'base64') {
      try {
        bytes = base64ToBytes(file.content);
      } catch {
        return jsonError(`File "${file.path}" has invalid base64 content.`, 400);
      }
    } else {
      bytes = new TextEncoder().encode(file.content);
    }
    if (bytes.byteLength > ACCOUNT_RUNTIME_MAX_FILE_BYTES) {
      return jsonError(`File "${file.path}" exceeds the per-file size limit.`, 413);
    }
    totalAddedBytes += bytes.byteLength;
    if (totalAddedBytes > MAX_COMMIT_PAYLOAD_BYTES) {
      return jsonError('Total written file bytes exceed 8 MB in a single commit.', 413);
    }
    decodedFiles.push({ path: file.path, bytes });
  }

  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to GhostBuild.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('You can view this project but not change it.', 403);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const repo = await ensureProjectRepository(args.env, identity, store, {
      orgProjectId,
      repo: project.repo,
    });
    const refs = await store.refs(repo);
    const branchHead = refs.get(`refs/heads/${branch}`) ?? null;
    const mainHead = refs.get(`refs/heads/${MAIN_BRANCH}`) ?? null;
    const parent = branchHead ?? mainHead ?? null;

    const treeMap = new Map<string, RepositoryFileInput>();
    if (!replaceAll && parent) {
      const existing = await store.readTreeAt(repo, parent);
      for (const file of existing.files) {
        treeMap.set(file.path, {
          path: file.path,
          mode: Number.parseInt(file.mode, 8),
          oid: file.oid,
        });
      }
    }
    for (const path of deletePaths) {
      treeMap.delete(path);
    }
    for (const file of decodedFiles) {
      const previous = treeMap.get(file.path);
      const mode = previous && previous.mode === 0o100755 ? 0o755 : 0o644;
      treeMap.set(file.path, { path: file.path, mode, bytes: file.bytes });
    }

    let editedFilesSummary: Array<{ path: string; replacements: number }> | undefined;
    if (editsInput.length > 0) {
      const uniqueEditPaths = [...new Set(editsInput.map((edit) => edit.path))];
      const loadedTexts = new Map<string, string>();
      const replacementCounts = new Map<string, number>();

      const patchProblem = await store.withBlobReader(repo, async (read): Promise<Response | null> => {
        const readResults = await Promise.all(
          uniqueEditPaths.map(
            async (path): Promise<{ path: string; error: Response } | { path: string; text: string }> => {
              const existingEntry = treeMap.get(path);
              if (!existingEntry) {
                return { path, error: jsonError(`File "${path}" was not found in this project.`, 404) };
              }
              const bytes = 'bytes' in existingEntry ? existingEntry.bytes : await read(existingEntry.oid);
              if (bytes.byteLength > ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES) {
                return {
                  path,
                  error: jsonError(`"${path}" exceeds the 512 KB patch limit. Use git or push_files instead.`, 413),
                };
              }
              const sample = bytes.subarray(0, Math.min(bytes.byteLength, 8_192));
              if (sample.includes(0)) {
                return {
                  path,
                  error: jsonError(`"${path}" is a binary file and cannot be patched with edit_files.`, 422),
                };
              }
              return { path, text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
            },
          ),
        );
        for (const item of readResults) {
          if ('error' in item) {
            return item.error;
          }
          loadedTexts.set(item.path, item.text);
          replacementCounts.set(item.path, 0);
        }
        return null;
      });
      if (patchProblem) {
        return patchProblem;
      }

      for (const edit of editsInput) {
        const current = loadedTexts.get(edit.path) ?? '';
        const applied = applyTextEdit(current, edit);
        if ('error' in applied) {
          return jsonError(applied.error, 422);
        }
        loadedTexts.set(edit.path, applied.content);
        replacementCounts.set(edit.path, (replacementCounts.get(edit.path) ?? 0) + applied.replacements);
      }

      const encoder = new TextEncoder();
      for (const path of uniqueEditPaths) {
        const bytes = encoder.encode(loadedTexts.get(path) ?? '');
        if (bytes.byteLength > ACCOUNT_RUNTIME_MAX_FILE_BYTES) {
          return jsonError(`File "${path}" exceeds the per-file size limit.`, 413);
        }
        totalAddedBytes += bytes.byteLength;
        if (totalAddedBytes > MAX_COMMIT_PAYLOAD_BYTES) {
          return jsonError('Total written file bytes exceed 8 MB in a single commit.', 413);
        }
        const previous = treeMap.get(path);
        const mode = previous && previous.mode === 0o100755 ? 0o755 : 0o644;
        treeMap.set(path, { path, mode, bytes });
      }
      editedFilesSummary = uniqueEditPaths.map((path) => ({
        path,
        replacements: replacementCounts.get(path) ?? 0,
      }));
    }

    if (treeMap.size === 0) {
      return jsonError('A commit must leave at least one file in the project.', 400);
    }

    const author = project.member ?? (await commitAuthorFor(args.env, identity));
    const committed = await store.commitFiles({
      repo,
      branch,
      parent,
      replaces: branchHead,
      files: [...treeMap.values()],
      message,
      author,
    });
    if ('conflict' in committed) {
      return jsonError('Another change landed on that branch at the same time. Try again.', 409);
    }
    if (committed.unchanged) {
      return Response.json(
        {
          commit: committed.commit,
          branch,
          unchanged: true,
          deployable: false,
          editedFiles: editedFilesSummary,
        },
        { status: 200, headers: NO_STORE },
      );
    }
    if (branch === MAIN_BRANCH) {
      await reportMainPushed(args.env, identity, {
        orgProjectId,
        oldCommit: branchHead,
        newCommit: committed.commit,
      }).catch((error: Error) =>
        console.warn({ event: 'mcp_commit_push_not_recorded', orgProjectId, message: error.message }),
      );
    }
    const deployResult = await enqueueDeployIfConfigured({
      env: args.env,
      store,
      repo,
      orgProjectId,
      userId: args.userId,
      branch,
      commit: committed.commit,
      event: 'mcp_commit_deploy_not_started',
      waitForStaticPublish: parsed.data.waitForStaticPublish,
    });
    return Response.json(
      {
        commit: committed.commit,
        branch,
        unchanged: false,
        deployable: deployResult.deployable,
        deployState: deployResult.deployState,
        liveUrl: deployResult.liveUrl,
        editedFiles: editedFilesSummary,
      },
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Files could not be committed. Try again.')
      : jsonError('Files could not be committed. Try again.', 500);
  }
}

function folderName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'project'
  );
}
