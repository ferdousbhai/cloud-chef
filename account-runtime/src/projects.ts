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
import {
  importedProjectRepo,
  MAIN_BRANCH,
  ProjectRepositories,
  ProjectRepositoryError,
} from '../../app/lib/.server/cloudflare/project-repository';
import { extractZip, ZipReadError } from '../../app/lib/.server/cloudflare/zip-extract';
import { scanRepositoryCommit } from '../../app/lib/.server/cloudflare/secret-scanner';
import { PayloadTooLargeError, readBodyBytesWithLimit } from '../../app/lib/bounded-body';
import { IMPORT_DIALOG_ACCESS_FIX } from '../../app/lib/github-return-messages';
import {
  ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES,
  ACCOUNT_RUNTIME_MAX_FILE_BYTES,
  ACCOUNT_RUNTIME_MAX_FILES,
  ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES,
  ACCOUNT_RUNTIME_MAX_UPLOADED_FILES_BYTES,
  type AccountRuntimeBlob,
  type AccountRuntimeCommit,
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
const REF_PATTERN = /^([0-9a-f]{40}|main)$/;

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
    try {
      await registerUploadedProject(args.env, identity, { orgProjectId: projectId, name, repo });
      await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(projectId))
        .enqueue({ orgProjectId: projectId, userId: args.userId, branch: MAIN_BRANCH, commit })
        .catch((error: Error) => console.warn({ event: 'upload_deploy_not_started', message: error.message }));
    } catch (error) {
      if (error instanceof ProjectRefusalError) {
        await store.deleteRepo(repo).catch(() => undefined);
        throw error;
      }
      throw new ProjectUnavailableError(
        "CloudChef couldn't confirm the project was added. Reload the projects page: if it's there, it's ready; if not, upload the ZIP again.",
      );
    }
    return Response.json({ projectId, initialId: projectId }, { status: 201, headers: NO_STORE });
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
        await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(registered.projectId))
          .enqueue({ orgProjectId: registered.projectId, userId: args.userId, branch: MAIN_BRANCH, commit })
          .catch((error: Error) => console.warn({ event: 'import_deploy_not_started', message: error.message }));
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
    await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(projectId))
      .enqueue({ orgProjectId: projectId, userId: args.userId, branch: MAIN_BRANCH, commit })
      .catch((error: Error) => console.warn({ event: 'copy_deploy_not_started', message: error.message }));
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
    await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId))
      .enqueue({ orgProjectId, userId: args.userId, branch: MAIN_BRANCH, commit })
      .catch((error: Error) => console.warn({ event: 'push_deploy_not_started', message: error.message }));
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

/** `GET /v1/projects/archive?project=<id>&ref=<commit|main>` */
export async function accountProjectArchiveAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !REF_PATTERN.test(ref)) {
    return jsonError('Name one project and a commit.', 400);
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

/** `GET /v1/projects/commits?project=<id>&limit=50&offset=0` */
export async function accountProjectCommitsAction(args: {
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
      await new ProjectRepositories(args.env.ARTIFACTS).log(project.repo, { ref: MAIN_BRANCH, limit, offset })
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

/** `GET /v1/projects/tree?project=<id>&ref=<commit|main>` */
export async function accountProjectTreeAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
  readOnly: boolean;
  scopedProjectId?: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !REF_PATTERN.test(ref)) {
    return jsonError('Name one project and a commit.', 400);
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
    if (!(await store.head(project.repo))) {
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

/** `GET /v1/projects/blob?project=<id>&ref=<commit|main>&path=<file path>` */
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
  if (!z.uuid().safeParse(orgProjectId).success || !REF_PATTERN.test(ref) || !path || path.length > 1_024) {
    return jsonError('Name a project, a commit, and a file path.', 400);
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

/** `GET /v1/projects/safety-scan?project=<id>&ref=main`: checks a commit for committed `.env` files or hardcoded secrets. */
export async function accountProjectSafetyScanAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const ref = args.url.searchParams.get('ref') ?? MAIN_BRANCH;
  if (!z.uuid().safeParse(orgProjectId).success || !REF_PATTERN.test(ref)) {
    return jsonError('Name one project and a ref.', 400);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId, { readOnly: true });
    if (!project.repo) {
      return Response.json({ commit: null, ok: true, findings: [] }, { headers: NO_STORE });
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    if (!(await store.head(project.repo))) {
      return Response.json({ commit: null, ok: true, findings: [] }, { headers: NO_STORE });
    }
    const result = await scanRepositoryCommit(store, project.repo, ref);
    return Response.json(
      { commit: result.commit, ok: result.findings.length === 0, findings: result.findings },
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
    await args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId))
      .enqueue({ orgProjectId, userId: args.userId, branch: MAIN_BRANCH, commit: outcome.restored.to })
      .catch((error: Error) => console.warn({ event: 'restore_deploy_not_started', message: error.message }));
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

const aiEditStartSchema = z.object({
  orgProjectId: z.uuid(),
  prompt: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_000)),
  provider: z.enum(['openrouter', 'google']),
  apiKey: z.string().check(z.trim(), z.minLength(8), z.maxLength(512)),
  branch: z.optional(z.string().check(z.regex(/^edit\/[a-z0-9-]{4,40}$/))),
});

const aiEditActionSchema = z.object({
  orgProjectId: z.uuid(),
  editId: z.uuid(),
});

/** `POST /v1/projects/ai-edit`: starts a Gemini 4 Neon preview edit using the caller's ephemeral browser-supplied key. */
export async function accountProjectAiEditStartAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = aiEditStartSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Provide a project, change request, AI provider, and key.', 400);
  }
  const { orgProjectId, prompt, provider, apiKey, branch } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('You can view this app but not edit it.', 403);
    }
    if (!project.repo) {
      return jsonError('This app has no code yet. Ship an initial version first.', 409);
    }
    const author = project.member ?? (await commitAuthorFor(args.env, identity));
    const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId));
    const edit = await builder.startAiEdit({
      orgProjectId,
      userId: args.userId,
      repo: project.repo,
      projectName: project.name,
      author,
      prompt,
      provider,
      apiKey,
      branch,
    });
    return Response.json({ edit }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, error.message || 'Could not start Gemini edit.')
      : jsonError('Could not start Gemini edit.', 500);
  }
}

/** `GET /v1/projects/ai-edit?project=<id>[&editId=<id>]`: reads current Gemini edit status (never contains keys). */
export async function accountProjectAiEditStatusAction(args: {
  url: URL;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const orgProjectId = args.url.searchParams.get('project') ?? '';
  const editId = args.url.searchParams.get('editId');
  if (!z.uuid().safeParse(orgProjectId).success) {
    return jsonError('Name one project.', 400);
  }
  if (editId && !z.uuid().safeParse(editId).success) {
    return jsonError('Invalid edit id.', 400);
  }
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('Forbidden', 403);
    }
    const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId));
    const edit = editId ? await builder.getAiEdit(editId) : await builder.latestAiEdit(orgProjectId);
    return Response.json({ edit }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Could not read edit status.')
      : jsonError('Could not read edit status.', 500);
  }
}

/** `POST /v1/projects/ai-edit/publish`: merges an approved preview branch into `main` and triggers a live deploy. */
export async function accountProjectAiEditPublishAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = aiEditActionSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name one project and preview edit to publish.', 400);
  }
  const { orgProjectId, editId } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('You can view this app but not publish it.', 403);
    }
    if (!project.repo) {
      return jsonError('This app has no code yet.', 409);
    }
    const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId));
    const edit = await builder.getAiEdit(editId);
    if (!edit || edit.orgProjectId !== orgProjectId || !edit.commit) {
      return jsonError('That preview edit is no longer available.', 404);
    }
    const store = new ProjectRepositories(args.env.ARTIFACTS);
    const author = project.member ?? (await commitAuthorFor(args.env, identity));
    const merged = await store.mergeIntoMain({
      repo: project.repo,
      commit: edit.commit,
      author,
      message: edit.summary?.slice(0, 72) || `Publish Gemini edit (${edit.branch})`,
    });
    if ('conflict' in merged) {
      return jsonError(
        'Another update landed on main while you were previewing. Ask Gemini to reapply your change on the latest version.',
        409,
      );
    }
    if ('moved' in merged) {
      return jsonError('Another update landed at the same time. Click Publish live again.', 409);
    }
    if ('secrets' in merged) {
      return jsonError('Stopped before publishing because a secret file was found in the preview.', 422);
    }
    if (!('merged' in merged)) {
      return jsonError('That preview could not be merged into main.', 409);
    }
    await reportMainPushed(args.env, identity, {
      orgProjectId,
      oldCommit: merged.merged.from,
      newCommit: merged.merged.to,
    }).catch((error: Error) =>
      console.warn({ event: 'ai_publish_not_recorded', orgProjectId, message: error.message }),
    );
    await builder
      .enqueue({ orgProjectId, userId: args.userId, branch: MAIN_BRANCH, commit: merged.merged.to })
      .catch((error: Error) => console.warn({ event: 'ai_publish_deploy_not_started', message: error.message }));
    await store.setBranch(project.repo, edit.branch, null).catch(() => undefined);
    const updated = await builder.markAiEditState(editId, 'published', 'Publishing live…');
    return Response.json({ edit: updated, commit: merged.merged.to }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'The preview could not be published. Try again.')
      : jsonError('The preview could not be published. Try again.', 500);
  }
}

/** `POST /v1/projects/ai-edit/discard`: removes an unwanted preview branch without touching live `main`. */
export async function accountProjectAiEditDiscardAction(args: {
  request: Request;
  env: AccountProjectsEnv;
  userId: string;
}): Promise<Response> {
  const parsed = aiEditActionSchema.safeParse(await args.request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError('Name one project and preview edit to discard.', 400);
  }
  const { orgProjectId, editId } = parsed.data;
  try {
    const identity = accountRuntimeConnectionIdentity(args.env, args.userId);
    if (!identity) {
      return jsonError('This account runtime is not connected to CloudChef.', 503);
    }
    const project = await openProject(args.env, identity, orgProjectId);
    if (project.role !== 'edit') {
      return jsonError('Forbidden', 403);
    }
    const builder = args.env.PROJECT_BUILDER.get(args.env.PROJECT_BUILDER.idFromName(orgProjectId));
    const edit = await builder.getAiEdit(editId);
    if (edit && edit.orgProjectId === orgProjectId && project.repo) {
      const store = new ProjectRepositories(args.env.ARTIFACTS);
      await store.setBranch(project.repo, edit.branch, null).catch(() => undefined);
    }
    const updated = await builder.markAiEditState(editId, 'discarded', 'Discarded');
    return Response.json({ edit: updated }, { headers: NO_STORE });
  } catch (error) {
    return error instanceof Error
      ? mapErrorResponse(error, 'Could not discard preview.')
      : jsonError('Could not discard preview.', 500);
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
