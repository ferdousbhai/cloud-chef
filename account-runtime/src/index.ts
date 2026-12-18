import * as z from 'zod/mini';
import { readJsonBodyWithLimit } from '../../app/lib/bounded-body';
import { constantTimeEqual } from '../../app/lib/constant-time-equal';
import { verifyRuntimeCapability } from '../../app/lib/cloudflare/runtime-capability';
import { readSharedCapabilitySubject } from '../../app/lib/.server/cloudflare/shared-project';
import { ACCOUNT_COORDINATOR_SINGLETON_NAME, AccountCoordinator } from './account-coordinator';
import { handleAccountGit } from './git-proxy';
import {
  accountDeleteProjectRepositoryAction,
  accountProjectArchiveAction,
  accountProjectBlobAction,
  accountProjectBlobsAction,
  accountProjectBranchesAction,
  accountProjectCommitAction,
  accountProjectCommitDiffAction,
  accountProjectCommitsAction,
  accountProjectCopyAction,
  accountProjectCreateEmptyAction,
  accountProjectDeleteBranchAction,
  accountProjectDeployLogAction,
  accountProjectDeployRetryAction,
  accountProjectImportAction,
  accountProjectOverviewAction,
  accountProjectReadAccessAction,
  accountProjectRestoreAction,
  accountProjectSafetyScanAction,
  accountProjectSearchAction,
  accountProjectTabBuildAction,
  accountProjectTreeAction,
  accountProjectUploadAction,
  accountRevokeReadAccessAction,
  accountRewriteMainAction,
} from './projects';
import { BuilderSourceProxy, DeployApiProxy, ProjectBuilder } from './project-builder';
import { ACCOUNT_RUNTIME_SERVICE } from './protocol';

export { AccountCoordinator, BuilderSourceProxy, DeployApiProxy, ProjectBuilder };

type AccountRuntimeEnv = {
  ACCOUNT_COORDINATOR: DurableObjectNamespace<AccountCoordinator>;
  PROJECT_BUILDER: DurableObjectNamespace<ProjectBuilder>;
  ARTIFACTS: Artifacts;
  CONTROL_PLANE_SECRET: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDCHEF_CONNECTION_ID: string;
  CLOUDCHEF_CONNECTION_GENERATION: string;
  CLOUDCHEF_ACCOUNT_RUNTIME: string;
  CLOUDCHEF_CONTROL_PLANE_ENDPOINT: string;
  CLOUDCHEF_RUNTIME_VERSION: string;
};

const NO_STORE = { 'cache-control': 'no-store' } as const;
const UPGRADE_WINDOW_HOLDER_HEADER = 'cloudchef-upgrade-holder';
const upgradeWindowHolderSchema = z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/));
const upgradeWindowRequestSchema = z.strictObject({ targetVersion: z.string().check(z.regex(/^[a-f0-9]{64}$/)) });
const GIT_ROUTE = /^\/v1\/git\/([0-9a-f-]{36})\/(info\/refs|git-upload-pack|git-receive-pack)$/;

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization');
  return authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : null;
}

function isControlPlaneAuthorized(request: Request, secret: string): boolean {
  const token = bearerToken(request);
  return token !== null && secret.length >= 32 && constantTimeEqual(token, secret);
}

async function handleReadiness(request: Request, env: AccountRuntimeEnv): Promise<Response> {
  if (!isControlPlaneAuthorized(request, env.CONTROL_PLANE_SECRET)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
  }
  try {
    const coordinator = env.ACCOUNT_COORDINATOR.get(
      env.ACCOUNT_COORDINATOR.idFromName(ACCOUNT_COORDINATOR_SINGLETON_NAME),
    );
    await coordinator.ping();
    return Response.json(
      { ok: true, service: ACCOUNT_RUNTIME_SERVICE, runtimeVersion: env.CLOUDCHEF_RUNTIME_VERSION },
      { headers: NO_STORE },
    );
  } catch {
    return Response.json(
      { ok: false, service: ACCOUNT_RUNTIME_SERVICE, runtimeVersion: env.CLOUDCHEF_RUNTIME_VERSION },
      { status: 503, headers: NO_STORE },
    );
  }
}

async function handleUpgradeWindow(request: Request, env: AccountRuntimeEnv): Promise<Response> {
  if (!isControlPlaneAuthorized(request, env.CONTROL_PLANE_SECRET)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
  }
  const holder = upgradeWindowHolderSchema.safeParse(request.headers.get(UPGRADE_WINDOW_HOLDER_HEADER)).data;
  const parsed = upgradeWindowRequestSchema.safeParse(
    await readJsonBodyWithLimit(request, 1_024, 'Upgrade window request').catch(() => null),
  );
  if (!parsed.success || holder === undefined) {
    return Response.json({ error: 'Invalid upgrade window request.' }, { status: 400, headers: NO_STORE });
  }
  const coordinator = env.ACCOUNT_COORDINATOR.get(
    env.ACCOUNT_COORDINATOR.idFromName(ACCOUNT_COORDINATOR_SINGLETON_NAME),
  );
  try {
    if (request.method === 'PUT') {
      const hold = await coordinator.holdUpgradeWindow(parsed.data.targetVersion, holder, Date.now());
      return Response.json(hold, { status: hold.held ? 200 : 409, headers: NO_STORE });
    }
    if (request.method === 'DELETE') {
      await coordinator.releaseUpgradeWindow(parsed.data.targetVersion, holder);
      return Response.json({ released: true }, { headers: NO_STORE });
    }
    return Response.json(await coordinator.claimUpgradeWindow(parsed.data.targetVersion, holder, Date.now()), {
      headers: NO_STORE,
    });
  } catch {
    return Response.json({ error: 'Account runtime coordination is unavailable.' }, { status: 503, headers: NO_STORE });
  }
}

export default {
  async fetch(request: Request, env: AccountRuntimeEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/v1/readiness' && request.method === 'GET') {
      return handleReadiness(request, env);
    }
    if (url.pathname === '/v1/upgrade-window' && ['POST', 'PUT', 'DELETE'].includes(request.method)) {
      return handleUpgradeWindow(request, env);
    }
    const token = bearerToken(request);
    const origin = request.headers.get('origin');
    const capability =
      token && env.CONTROL_PLANE_SECRET
        ? await verifyRuntimeCapability(env.CONTROL_PLANE_SECRET, token, { origin })
        : null;
    if (!capability) {
      return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
    }
    const sharedSubject = readSharedCapabilitySubject(capability.subject);
    const gitMatch = GIT_ROUTE.exec(url.pathname);
    if (gitMatch) {
      const orgProjectId = gitMatch[1]!;
      const rest = gitMatch[2]!;
      if (sharedSubject) {
        if (sharedSubject.projectId !== orgProjectId || sharedSubject.role !== 'view') {
          return new Response('Forbidden\n', { status: 403 });
        }
        return handleAccountGit(request, env, ctx, {
          orgProjectId,
          rest,
          userId: sharedSubject.userId,
          readOnly: true,
        });
      }
      return handleAccountGit(request, env, ctx, {
        orgProjectId,
        rest,
        userId: capability.subject,
        readOnly: false,
      });
    }
    // Public read-only subjects can only access read-only project endpoints for their single project.
    const userId = sharedSubject ? sharedSubject.userId : capability.subject;
    const readOnly = sharedSubject !== null;
    const scopedProjectId = sharedSubject?.projectId;

    if (request.method === 'POST' && url.pathname === '/v1/projects/read-access') {
      return accountProjectReadAccessAction({ request, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/read-access/revoke') {
      return accountRevokeReadAccessAction({ request, env, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/archive') {
      return accountProjectArchiveAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/commits') {
      return accountProjectCommitsAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/tree') {
      return accountProjectTreeAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/blob') {
      return accountProjectBlobAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/blobs') {
      return accountProjectBlobsAction({ request, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/overview') {
      return accountProjectOverviewAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/search') {
      return accountProjectSearchAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/branches') {
      return accountProjectBranchesAction({ url, env, userId, readOnly, scopedProjectId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/commit-diff') {
      return accountProjectCommitDiffAction({ url, env, userId, readOnly, scopedProjectId });
    }
    // All mutating and member-only endpoints refuse public/shared subjects.
    if (readOnly) {
      return Response.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/create-empty') {
      return accountProjectCreateEmptyAction({ url, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/upload') {
      return accountProjectUploadAction({ request, url, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/commit') {
      return accountProjectCommitAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/import') {
      return accountProjectImportAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/copy') {
      return accountProjectCopyAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/rewrite-main') {
      return accountRewriteMainAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/delete-repository') {
      return accountDeleteProjectRepositoryAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/deploy') {
      return accountProjectDeployRetryAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/tab-build') {
      return accountProjectTabBuildAction({ request, url, env, userId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/deploy-log') {
      return accountProjectDeployLogAction({ url, env });
    }
    if (request.method === 'GET' && url.pathname === '/v1/projects/safety-scan') {
      return accountProjectSafetyScanAction({ url, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/restore') {
      return accountProjectRestoreAction({ request, env, userId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/projects/branches/delete') {
      return accountProjectDeleteBranchAction({ request, env, userId });
    }
    return Response.json({ error: 'Not found' }, { status: 404, headers: NO_STORE });
  },
};
