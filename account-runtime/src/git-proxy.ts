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
import { hasCloudflareConfig } from '../../app/lib/.server/cloudflare/project-build-plan';
import { ProjectRepositories } from '../../app/lib/.server/cloudflare/project-repository';
import type { ProjectBuilder } from './project-builder';

export type AccountGitEnv = AccountRuntimeConnectionEnv & {
  ARTIFACTS: Artifacts;
  CONTROL_PLANE_SECRET: string;
  CLOUDCHEF_CONTROL_PLANE_ENDPOINT: string;
  PROJECT_BUILDER: DurableObjectNamespace<ProjectBuilder>;
};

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

/**
 * A pushed branch auto-ships when the commit declares `cloudflare.config.*` at its root (`main` live, other branches
 * as previews). Commits without a Cloudflare config are stored cleanly as code with zero build noise.
 */
async function publishPush(
  env: AccountGitEnv,
  repositories: ProjectRepositories,
  repo: string,
  userId: string,
  orgProjectId: string,
  update: RefUpdate,
): Promise<void> {
  if (!update.ref.startsWith('refs/heads/') || /^0{40}$/.test(update.newOid)) {
    return;
  }
  const tree = await repositories.readTreeAt(repo, update.newOid).catch(() => null);
  if (tree && !hasCloudflareConfig(tree.files)) {
    return;
  }
  await env.PROJECT_BUILDER.get(env.PROJECT_BUILDER.idFromName(orgProjectId))
    .enqueue({
      orgProjectId,
      userId,
      branch: update.ref.slice('refs/heads/'.length),
      commit: update.newOid,
    })
    .catch((error: Error) => console.warn({ event: 'push_deploy_not_started', message: error.message }));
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
      await publishPush(env, repositories, target.repo, args.userId, args.orgProjectId, update);
    },
    recordBase: async () => undefined,
    recordMainFetched: async () => undefined,
    fetch: (input, init) => fetch(input, init),
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
}
