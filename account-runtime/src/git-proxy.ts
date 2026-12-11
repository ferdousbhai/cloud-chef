import {
  accountRuntimeConnectionIdentity,
  type AccountRuntimeConnectionEnv,
} from '../../app/lib/.server/cloudflare/cloudflare-api-runtime-identity';
import {
  GIT_PROXY_HOST,
  handleGitProxyRequest,
  mainPushReport,
  type RefUpdate,
  workspaceRefsPrefix,
} from '../../app/lib/.server/cloudflare/git-proxy';
import {
  commitAuthorFor,
  openProject,
  ProjectAccessError,
  reportMainPushed,
} from '../../app/lib/.server/cloudflare/linked-project-client';
import { ProjectRepositories } from '../../app/lib/.server/cloudflare/project-repository';
import {
  answerSharedRead,
  isSharedOp,
  isSharedRead,
  SHARED_MERGE,
  SHARED_PREVIEW,
  SHARED_WORKSPACE_HEADER,
  sharedMergeRequestSchema,
  sharedOpWrites,
  sharedPreviewRequestSchema,
  sharedWorkspaceName,
  sharedWorkspaceRefsId,
  type SharedMergeAnswer,
} from '../../app/lib/.server/cloudflare/shared-project';
import type { ProjectBuilder } from './project-builder';

export type AccountGitEnv = AccountRuntimeConnectionEnv & {
  ARTIFACTS: Artifacts;
  CONTROL_PLANE_SECRET: string;
  CLOUDCHEF_CONTROL_PLANE_ENDPOINT: string;
  PROJECT_BUILDER: DurableObjectNamespace<ProjectBuilder>;
};

const EXCLUDED_PROJECT_ROOTS = new Set([
  'node_modules',
  'dist',
  '.output',
  '.tanstack',
  '.wrangler',
  '.cloudflare',
  '.venv',
]);

function isExcludedProjectPath(path: string): boolean {
  return EXCLUDED_PROJECT_ROOTS.has(path.split('/')[0] ?? '');
}

async function recordMainPush(
  env: AccountGitEnv,
  userId: string,
  orgProjectId: string,
  update: RefUpdate,
): Promise<void> {
  const identity = accountRuntimeConnectionIdentity(env, userId);
  const report = mainPushReport(orgProjectId, update);
  if (!identity || !report) {
    return;
  }
  await reportMainPushed(env, identity, report)
    .catch(() => reportMainPushed(env, identity, report))
    .catch((error: Error) => console.warn({ event: 'main_push_not_recorded', orgProjectId, message: error.message }));
}

/** A branch pushed to a project is built: main to go live, another for a preview. */
async function publishPush(
  env: AccountGitEnv,
  userId: string,
  orgProjectId: string,
  update: RefUpdate,
  from?: { pushedBy: string } | 'offered',
): Promise<void> {
  if (update.ref.startsWith('refs/heads/') && !/^0{40}$/.test(update.newOid)) {
    await env.PROJECT_BUILDER.get(env.PROJECT_BUILDER.idFromName(orgProjectId))
      .enqueue({
        orgProjectId,
        userId,
        branch: update.ref.slice('refs/heads/'.length),
        commit: update.newOid,
        ...(from === 'offered' ? { asCollaborator: true as const } : from ? { pushedBy: from.pushedBy } : {}),
      })
      .catch((error: Error) => console.warn({ event: 'push_deploy_not_started', message: error.message }));
  }
}

/**
 * Git Smart HTTP for a project in this account (`/v1/git/<project id>/*`).
 * When `readOnly` is true (a public reader with a `shared/...` capability), pushes are refused
 * and the control plane opens the project through `findReadableProject`.
 */
export async function handleAccountGit(
  request: Request,
  env: AccountGitEnv,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  args: { orgProjectId: string; rest: string; userId: string; readOnly: boolean },
): Promise<Response> {
  const identity = accountRuntimeConnectionIdentity(env, args.userId);
  if (!identity) {
    return new Response('This account runtime is not connected to CloudChef.', { status: 503 });
  }
  let project: Awaited<ReturnType<typeof openProject>>;
  try {
    project = await openProject(env, identity, args.orgProjectId, args.readOnly ? { readOnly: true } : {});
  } catch (error) {
    if (error instanceof ProjectAccessError) {
      return new Response(error.message, { status: 403 });
    }
    throw error;
  }
  if (!project.repo) {
    return new Response('This project has no repository yet.', { status: 409 });
  }
  const target = {
    repo: project.repo,
    orgProjectId: args.orgProjectId,
    base: { branch: project.defaultBranch, commit: null },
  };
  const repositories = new ProjectRepositories(env.ARTIFACTS);
  const url = new URL(request.url);
  const forwarded = new Request(`http://${GIT_PROXY_HOST}/project.git/${args.rest}${url.search}`, request);
  return handleGitProxyRequest(forwarded, {
    repository: async () => target,
    author: () => commitAuthorFor(env, identity),
    refusal: async (_repository, write) => {
      if (write && (args.readOnly || project.role !== 'edit')) {
        return 'You can view this project but not change it.';
      }
      return null;
    },
    access: (repo, scope) => repositories.gitAccess(repo, scope),
    revoke: (repo, tokenId) => repositories.revokeToken(repo, tokenId),
    isAncestor: (repo, ancestor, commit) => repositories.isAncestor(repo, ancestor, commit),
    secretFilesPushed: (repo, base, commit) => repositories.secretFilesPushed(repo, base, commit),
    mainHead: (repo) => repositories.head(repo),
    workspaceRefs: workspaceRefsPrefix(`command-line-${args.userId}`),
    recordPush: async (update) => {
      await recordMainPush(env, args.userId, args.orgProjectId, update);
      await publishPush(env, args.userId, args.orgProjectId, update);
    },
    recordBase: async () => undefined,
    recordMainFetched: async () => undefined,
    fetch: (input, init) => fetch(input, init),
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
}

/**
 * Shared reads, thread ancestor checks, and offered-change preview/merge operations on a project
 * of this account (`/v1/shared/<project>/<op>`).
 */
export async function handleSharedProjectRequest(
  request: Request,
  env: AccountGitEnv,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  shared: { projectId: string; userId: string; role: 'view' | 'edit'; op: string },
): Promise<Response> {
  const identity = accountRuntimeConnectionIdentity(env, shared.userId);
  if (!identity || (!isSharedOp(shared.op) && shared.op !== SHARED_MERGE && shared.op !== SHARED_PREVIEW)) {
    return new Response('Not found.', { status: 404 });
  }
  const readOnly = shared.op !== SHARED_MERGE && shared.op !== SHARED_PREVIEW;
  let project: Awaited<ReturnType<typeof openProject>>;
  try {
    project = await openProject(env, identity, shared.projectId, readOnly ? { readOnly: true } : {});
  } catch (error) {
    if (error instanceof ProjectAccessError) {
      return new Response(error.message, { status: 403 });
    }
    throw error;
  }
  if (!project.repo) {
    return new Response('This project has no code yet.', { status: 409 });
  }
  const repositories = new ProjectRepositories(env.ARTIFACTS);
  const url = new URL(request.url);
  if (shared.op === SHARED_MERGE) {
    return mergeSuggestedChange(request, env, repositories, {
      repo: project.repo,
      orgProjectId: shared.projectId,
      mayEdit: shared.role === 'edit' && project.role === 'edit',
      acceptedBy: shared.userId,
    });
  }
  if (shared.op === SHARED_PREVIEW) {
    const asked = sharedPreviewRequestSchema.safeParse(await request.json().catch(() => null));
    if (request.method !== 'POST' || !asked.success) {
      return new Response('Name the commit and its branch.', { status: 400 });
    }
    const { branch, commit } = asked.data;
    const kept = await repositories.setBranch(project.repo, branch, commit);
    if (kept && commit) {
      await publishPush(
        env,
        shared.userId,
        shared.projectId,
        { ref: `refs/heads/${branch}`, oldOid: '0'.repeat(40), newOid: commit },
        'offered',
      );
    }
    return Response.json({ kept }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (!isSharedOp(shared.op)) {
    return new Response('Not found.', { status: 404 });
  }
  if (isSharedRead(shared.op)) {
    return answerSharedRead(
      repositories,
      project.repo,
      shared.op,
      url.searchParams,
      (path) => !isExcludedProjectPath(path),
    );
  }
  if (sharedOpWrites(shared.op, url.searchParams)) {
    return new Response('This project can be fetched from here, not pushed to.', { status: 403 });
  }
  const workspace = sharedWorkspaceName(request.headers.get(SHARED_WORKSPACE_HEADER));
  if (!workspace) {
    return new Response('Name the workspace this is for.', { status: 400 });
  }
  const target = {
    repo: project.repo,
    orgProjectId: shared.projectId,
    base: { branch: project.defaultBranch, commit: null },
  };
  const forwarded = new Request(
    `http://${GIT_PROXY_HOST}/project.git/${shared.op.slice('git/'.length)}${url.search}`,
    request,
  );
  return handleGitProxyRequest(forwarded, {
    repository: async () => target,
    author: () => commitAuthorFor(env, identity),
    refusal: async () => null,
    savedOnly: () => true,
    access: (repo, scope) => repositories.gitAccess(repo, scope),
    revoke: (repo, tokenId) => repositories.revokeToken(repo, tokenId),
    isAncestor: (repo, ancestor, commit) => repositories.isAncestor(repo, ancestor, commit),
    secretFilesPushed: (repo, base, commit) => repositories.secretFilesPushed(repo, base, commit),
    mainHead: (repo) => repositories.head(repo),
    workspaceRefs: workspaceRefsPrefix(sharedWorkspaceRefsId(shared.userId, workspace)),
    recordPush: async () => undefined,
    recordBase: async () => undefined,
    recordMainFetched: async () => undefined,
    fetch: (input, init) => fetch(input, init),
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
}

async function mergeSuggestedChange(
  request: Request,
  env: AccountGitEnv,
  repositories: ProjectRepositories,
  project: { repo: string; orgProjectId: string; mayEdit: boolean; acceptedBy: string },
): Promise<Response> {
  if (request.method !== 'POST' || !project.mayEdit) {
    return new Response('Only someone who can change this project accepts a change to it.', { status: 403 });
  }
  const asked = sharedMergeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!asked.success) {
    return new Response('Name the commit to bring in.', { status: 400 });
  }
  const { branch, ...change } = asked.data;
  const result = await repositories.mergeIntoMain({ repo: project.repo, ...change });
  if (branch && ('merged' in result || 'already' in result)) {
    await repositories.setBranch(project.repo, branch, null).catch(() => undefined);
  }
  let answer: SharedMergeAnswer;
  if ('merged' in result) {
    answer = { status: 'merged', ...result.merged };
    await publishPush(
      env,
      project.acceptedBy,
      project.orgProjectId,
      { ref: 'refs/heads/main', oldOid: result.merged.from, newOid: result.merged.to },
      { pushedBy: project.acceptedBy },
    );
  } else if ('conflict' in result) {
    answer = { status: 'conflict', files: result.conflict };
  } else {
    answer = {
      status:
        'already' in result
          ? 'already'
          : 'missing' in result
            ? 'missing'
            : 'unrelated' in result
              ? 'unrelated'
              : 'secrets' in result
                ? 'secrets'
                : 'moved',
    };
  }
  return Response.json(answer, { headers: { 'Cache-Control': 'no-store' } });
}
