import { z } from 'zod';
import { GITHUB_UNREACHABLE, IMPORT_DIALOG_ACCESS_FIX } from '~/lib/github-return-messages';
import type { GitHubApp } from '~/lib/.server/github/github-app';
import { gitHubRepositoryFromUrl, publicRepositoryDefaultBranch } from '~/lib/.server/github/public-repository';
import { foldPublishes, type PublishOutcome, type PublishState } from '~/lib/.server/cloudflare/publish-states';
import { publicOrigin } from '~/lib/.server/public-origin';
import { readJsonRequest } from '~/lib/.server/request-guards';
import { getAuthSession } from '~/lib/.server/auth';
import {
  findAccessibleProject,
  findReadableProject,
  importProject,
  latestMainChanges,
  listAccessibleProjects,
  listMainChanges,
  type Project,
  type ProjectScope,
} from '~/lib/cloudflare/data/org-projects.server';
import { listProjectPeople } from '~/lib/cloudflare/data/project-shares.server';
import { installedRepositories } from './github-projects';
import { accountRuntimeFor, readerRuntime } from './command-line';
import { signedIn } from './signed-in';
import { latestDeployments, latestProductionDeployments } from '~/lib/cloudflare/data/project-deployments.server';

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

/**
 * Projects kept in Cloudflare Artifacts: a person's own and those shared with them. GitHub is only where one may be
 * imported from: a public repository by its address, a private one through CloudChef's GitHub App.
 */
/** The projects this person may view or edit in the account they are working in now, with their role. */
export function listMyProjectsAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const projects = session.context
      ? await listAccessibleProjects(env.DB, session.context.connectionId, session.user.id)
      : [];
    const projectIds = projects.map((project) => project.id);
    // What the card says of a project: its newest deploy of main, who last changed main, who is on it, and its public screenshot.
    const [deployments, changes, people, screenshots] = await Promise.all([
      latestProductionDeployments(env.DB, projectIds),
      latestMainChanges(env.DB, projectIds),
      listProjectPeople(env.DB, projectIds),
      publicProjectScreenshots(env.DB, projectIds),
    ]);
    return Response.json(
      {
        projects: projects.map(({ id, name, repo, role, importSource, siteUrl, siteFrameable, createdAt, ...rest }) => {
          const deployment = deployments.get(id);
          const change = changes.get(id);
          return {
            id,
            name,
            repo,
            role,
            fullName: rest.fullName,
            visibility: rest.visibility,
            // Whoever runs the space may change who can see it.
            canManage: session.context?.role === 'admin',
            people: people.get(id) ?? [],
            importRepoFullName: importSource?.fullName ?? null,
            // When it was added, as a person's own app is dated by when it was made.
            createdAt: new Date(createdAt).toISOString(),
            siteUrl,
            siteFrameable,
            screenshotUrl: screenshots.get(id) ?? null,
            lastChange: change ? { by: change.by, at: new Date(change.at).toISOString() } : null,
            deployment: deployment
              ? {
                  id: deployment.id,
                  state: deployment.state,
                  failureStage: deployment.failureStage,
                  reason: deployment.reason,
                  workerName: deployment.workerName,
                  wantedWorkerName: deployment.wantedWorkerName,
                  step: deployment.step,
                  stepStartedAt: deployment.stepStartedAt,
                  updatedAt: deployment.updatedAt,
                }
              : null,
          };
        }),
      },
      { headers: NO_STORE },
    );
  });
}

/** Public posts' ready screenshots (`/media/<id>`), keyed by project id, for project cards. */
async function publicProjectScreenshots(db: D1Database, projectIds: readonly string[]): Promise<Map<string, string>> {
  const screenshots = new Map<string, string>();
  if (projectIds.length === 0) {
    return screenshots;
  }
  const placeholders = projectIds.map(() => '?').join(', ');
  const { results } = await db
    .prepare(
      `SELECT posts.project_id,
              (SELECT media.id FROM post_media AS media
               WHERE media.post_id = posts.id AND media.state = 'ready' AND media.kind = 'screenshot'
               ORDER BY media.created_at DESC LIMIT 1) AS media_id
       FROM posts
       JOIN org_projects AS projects ON projects.id = posts.project_id
       WHERE posts.project_id IN (${placeholders}) AND projects.visibility = 'public'`,
    )
    .bind(...projectIds)
    .all<{ project_id: string; media_id: string | null }>();
  for (const row of results) {
    if (row.media_id) {
      screenshots.set(row.project_id, `/media/${encodeURIComponent(row.media_id)}`);
    }
  }
  return screenshots;
}

/** What an import names: a repository by its address, and optionally the project's name. */
type GitHubImportRequest = { url: string; name?: string };

/**
 * Registers a GitHub repository as a project of `scope`, by its address: a public one, or failing that one
 * CloudChef's GitHub App reaches. It becomes a project at once; its code comes into Artifacts when the runtime
 * asking imports it.
 */
export async function registerGitHubImport(
  env: Env,
  args: {
    scope: ProjectScope;
    actorId: string;
    request: GitHubImportRequest;
    app: GitHubApp | null;
    /** How github.com is asked whether a repository is public. */
    gitRequest?: typeof fetch;
  },
): Promise<{ projectId: string } | Response> {
  const { scope, request } = args;
  const fullName = gitHubRepositoryFromUrl(request.url);
  if (!fullName) {
    return Response.json({ error: 'Paste the address of a repository on github.com.' }, { status: 400 });
  }
  let branch: string | null;
  try {
    branch = await publicRepositoryDefaultBranch(fullName, args.gitRequest ?? fetch);
  } catch {
    // github.com not answering says nothing about whether the repository is public: try again later.
    return Response.json({ error: GITHUB_UNREACHABLE }, { status: 503 });
  }
  let source: NonNullable<Project['importSource']>;
  if (branch) {
    source = { repoId: null, fullName, branch };
  } else {
    // A private repository by its address: one the App reaches, whatever case GitHub's name is given in.
    const installed = args.app ? await installedRepositories(env.DB, scope, args.app) : null;
    // GitHub failing to list them (an outage, a rate limit) is said as such; only "not connected" (409) isn't.
    if (installed instanceof Response && installed.status !== 409) {
      return installed;
    }
    const listed = installed instanceof Response ? null : installed;
    const repository = listed?.repositories.find(
      (candidate) => candidate.full_name.toLowerCase() === fullName.toLowerCase(),
    );
    if (!repository) {
      // The account that owns it couldn't be listed just now: it may be there, so this is no answer yet.
      const owner = fullName.split('/')[0].toLowerCase();
      if (listed?.unreachable.some((login) => login.toLowerCase() === owner)) {
        return Response.json({ error: GITHUB_UNREACHABLE }, { status: 503 });
      }
      return Response.json(
        {
          code: 'not_public',
          error: `${fullName} isn't a public repository with code in it. For a private one, ${IMPORT_DIALOG_ACCESS_FIX} first.`,
        },
        { status: 404 },
      );
    }
    source = { repoId: repository.id, fullName: repository.full_name, branch: repository.default_branch };
  }
  const name = request.name || source.fullName.split('/')[1];
  const projectId = await importProject(env.DB, { scope, actorId: args.actorId, name, source });
  return { projectId };
}

const PROJECT_PATH = /^\/api\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.+)$/;

/** The route pattern of a path naming one project (`/api/projects/<id>/…`), or null for any other path. */
export function projectRoute(pathname: string): string | null {
  const match = PROJECT_PATH.exec(pathname);
  return match ? `/api/projects/:projectId${match[2]}` : null;
}

/** The project a path naming one (`/api/projects/<id>/…`) names, or null for any other path. */
export function projectIdOfPath(pathname: string): string | null {
  return PROJECT_PATH.exec(pathname)?.[1] ?? null;
}

/** The route of a project's record of who changed its main. */
export const PROJECT_MAIN_CHANGES_ROUTE = '/api/projects/:projectId/main-changes';
export const PROJECT_COMMITS_ROUTE = '/api/projects/:projectId/commits';
export const PROJECT_TREE_ROUTE = '/api/projects/:projectId/tree';
export const PROJECT_BLOB_ROUTE = '/api/projects/:projectId/blob';
export const PROJECT_ARCHIVE_ROUTE = '/api/projects/:projectId/archive';
export const PROJECT_DEPLOYMENTS_ROUTE = '/api/projects/:projectId/deployments';
export const PROJECT_DEPLOY_LOG_ROUTE = '/api/projects/:projectId/deploy-log';
export const PROJECT_DEPLOY_RETRY_ROUTE = '/api/projects/:projectId/deploy-retry';
export const PROJECT_RESTORE_ROUTE = '/api/projects/:projectId/restore';

/**
 * `GET /api/projects/<id>/main-changes[?before=<ms>&limit=<n>]`: who pushed or rewrote the project's main, from and
 * to which commit, and when, newest first (`listMainChanges`), for anyone who may read the project. The first page
 * also says what became of main's recent commits where that is known (`publishes`, by commit): which one is live,
 * which were before it, and which are publishing or didn't go live.
 */
export async function listProjectMainChangesAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const url = new URL(request.url);
  const projectId = projectIdOfPath(url.pathname) ?? '';
  const session = await getAuthSession(env, request);
  const project = await findReadableProject(env.DB, { id: projectId }, session?.user.id ?? '');
  if (!project) {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
  }
  const before = Number(url.searchParams.get('before'));
  const limit = Number(url.searchParams.get('limit'));
  const firstPage = !(Number.isInteger(before) && before > 0);
  const [changes, publishes] = await Promise.all([
    listMainChanges(env.DB, project.id, {
      limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 50,
      before: firstPage ? null : before,
    }),
    firstPage ? mainPublishStates(env, project) : new Map<string, PublishState>(),
  ]);
  return Response.json({ changes, publishes: Object.fromEntries(publishes) }, { headers: NO_STORE });
}

/** `GET /api/projects/<id>/commits?limit=30&offset=0`: commit history from the project's account runtime. */
export async function projectCommitsAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return forwardReadableProjectGet(request, env, '/v1/projects/commits', ['limit', 'offset']);
}

/** `GET /api/projects/<id>/tree[?ref=main]`: file tree at a ref from the project's account runtime. */
export async function projectTreeAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return forwardReadableProjectGet(request, env, '/v1/projects/tree', ['ref']);
}

/** `GET /api/projects/<id>/blob?path=...[&ref=main]`: read-only file content from the project's account runtime. */
export async function projectBlobAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return forwardReadableProjectGet(request, env, '/v1/projects/blob', ['ref', 'path']);
}

/** `GET /api/projects/<id>/archive[?ref=main]`: ZIP archive streamed from the project's account runtime. */
export async function projectArchiveAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const url = new URL(request.url);
  const projectId = projectIdOfPath(url.pathname) ?? '';
  const session = await getAuthSession(env, request);
  const userId = session?.user.id ?? 'anonymous';
  const project = await findReadableProject(env.DB, { id: projectId }, session?.user.id ?? '');
  if (!project) {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
  }
  const runtime = await readerRuntime(request, env, userId, {
    id: project.id,
    connectionId: project.connectionId,
    readsAsPublic: project.role === 'public',
  });
  if ('refusal' in runtime) {
    return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
  }
  const target = new URL('/v1/projects/archive', runtime.endpoint);
  target.searchParams.set('project', project.id);
  const ref = url.searchParams.get('ref');
  if (ref) {
    target.searchParams.set('ref', ref);
  }
  const answer = await fetch(target, {
    headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(request) },
  });
  const headers = new Headers(NO_STORE);
  const contentType = answer.headers.get('content-type');
  if (contentType) {
    headers.set('Content-Type', contentType);
  }
  const disposition = answer.headers.get('content-disposition');
  if (disposition) {
    headers.set('Content-Disposition', disposition);
  }
  return new Response(answer.body, { status: answer.status, headers });
}

/** `GET /api/projects/<id>/deployments`: recent production and branch preview deploys of the project. */
export async function projectDeploymentsAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const url = new URL(request.url);
  const projectId = projectIdOfPath(url.pathname) ?? '';
  const session = await getAuthSession(env, request);
  const project = await findReadableProject(env.DB, { id: projectId }, session?.user.id ?? '');
  if (!project) {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
  }
  const deployments = (await latestDeployments(env.DB, project.id, 30)).map((run) => ({
    id: run.id,
    kind: run.kind,
    branch: run.branch,
    commit: run.commit,
    state: run.state,
    step: run.step,
    stepStartedAt: run.stepStartedAt,
    failureStage: run.failureStage,
    reason: run.reason,
    url: run.url,
    workerName: run.workerName,
    wantedWorkerName: run.wantedWorkerName,
    createdAt: new Date(run.createdAt).toISOString(),
    updatedAt: new Date(run.updatedAt).toISOString(),
  }));
  return Response.json(
    {
      deployments,
      canRetry: project.role === 'edit',
      canViewLogs: project.role === 'view' || project.role === 'edit',
    },
    { headers: NO_STORE },
  );
}

/** `GET /api/projects/<id>/deploy-log?deployment=<id>`: plain-text build log from the project's account runtime. */
export function projectDeployLogAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const url = new URL(request.url);
    const projectId = projectIdOfPath(url.pathname) ?? '';
    const deploymentId = url.searchParams.get('deployment') ?? '';
    const project = await findAccessibleProject(env.DB, projectId, session.user.id);
    if (!project || !z.string().uuid().safeParse(deploymentId).success) {
      return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
    }
    const runtime = await accountRuntimeFor(request, env, session.user.id, project.connectionId);
    if ('refusal' in runtime) {
      return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
    }
    const target = new URL('/v1/projects/deploy-log', runtime.endpoint);
    target.search = new URLSearchParams({ project: project.id, deployment: deploymentId }).toString();
    const answer = await fetch(target, {
      headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(request) },
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: {
        'Content-Type': answer.headers.get('content-type') ?? 'text/plain; charset=utf-8',
        ...NO_STORE,
      },
    });
  });
}

const deployRetrySchema = z.strictObject({
  deploymentId: z.string().uuid(),
  toWantedWorker: z.literal(true).optional(),
});

/** `POST /api/projects/<id>/deploy-retry`: starts a failed publish again through the project's account runtime. */
export function projectDeployRetryAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const url = new URL(request.url);
    const projectId = projectIdOfPath(url.pathname) ?? '';
    const body = await readJsonRequest(request, deployRetrySchema, 'Name the publish to try again.');
    if ('response' in body) {
      return body.response;
    }
    const project = await findAccessibleProject(env.DB, projectId, session.user.id);
    if (!project) {
      return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
    }
    if (project.role !== 'edit') {
      return Response.json(
        { error: 'You can view this project but not publish it.' },
        { status: 403, headers: NO_STORE },
      );
    }
    const runtime = await accountRuntimeFor(request, env, session.user.id, project.connectionId);
    if ('refusal' in runtime) {
      return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
    }
    const retryBody = body.data.toWantedWorker
      ? { orgProjectId: project.id, deploymentId: body.data.deploymentId, toWantedWorker: true as const }
      : { orgProjectId: project.id, deploymentId: body.data.deploymentId };
    const answer = await fetch(new URL('/v1/projects/deploy', runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify(retryBody),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
    });
  });
}

const restoreVersionSchema = z.strictObject({
  commit: z.string().regex(/^[0-9a-f]{40}$/, 'Name the version to restore.'),
});

/** `POST /api/projects/<id>/restore`: restores `main` to a past commit as a new forward commit and publishes it live. */
export function projectRestoreAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const url = new URL(request.url);
    const projectId = projectIdOfPath(url.pathname) ?? '';
    const body = await readJsonRequest(request, restoreVersionSchema, 'Name the version to restore.');
    if ('response' in body) {
      return body.response;
    }
    const project = await findAccessibleProject(env.DB, projectId, session.user.id);
    if (!project) {
      return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
    }
    if (project.role !== 'edit') {
      return Response.json(
        { error: 'You can view this project but not restore versions.' },
        { status: 403, headers: NO_STORE },
      );
    }
    const runtime = await accountRuntimeFor(request, env, session.user.id, project.connectionId);
    if ('refusal' in runtime) {
      return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
    }
    const answer = await fetch(new URL('/v1/projects/restore', runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orgProjectId: project.id, commit: body.data.commit }),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
    });
  });
}

const browserImportSchema = z.strictObject({
  url: z.string().trim().min(1).max(2_048),
  name: z.string().trim().min(1).max(80).optional(),
});

/** `POST /api/projects/import`: imports a GitHub repository through the signed-in account's runtime. */
export function importProjectAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    if (!session.context) {
      return Response.json({ error: 'Connect Cloudflare first.' }, { status: 409, headers: NO_STORE });
    }
    const body = await readJsonRequest(
      request,
      browserImportSchema,
      'Paste the address of a repository on github.com.',
    );
    if ('response' in body) {
      return body.response;
    }
    const runtime = await accountRuntimeFor(request, env, session.user.id, session.context.connectionId);
    if ('refusal' in runtime) {
      return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
    }
    const answer = await fetch(new URL('/v1/projects/import', runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body.data),
    });
    return createdProjectResponse(answer, env.DB, session.user.id);
  });
}

/** `POST /api/projects/upload?name=<name>`: uploads a ZIP through the signed-in account's runtime. */
export function uploadProjectAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    if (!session.context) {
      return Response.json({ error: 'Connect Cloudflare first.' }, { status: 409, headers: NO_STORE });
    }
    const url = new URL(request.url);
    const name = (url.searchParams.get('name') ?? '').trim().slice(0, 80) || 'Uploaded project';
    const runtime = await accountRuntimeFor(request, env, session.user.id, session.context.connectionId);
    if ('refusal' in runtime) {
      return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
    }
    const target = new URL('/v1/projects/upload', runtime.endpoint);
    target.searchParams.set('name', name);
    const answer = await fetch(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtime.token}`,
        origin: publicOrigin(request),
        'content-type': request.headers.get('content-type') ?? 'application/zip',
      },
      body: request.body,
    });
    return createdProjectResponse(answer, env.DB, session.user.id);
  });
}

async function createdProjectResponse(answer: Response, db: D1Database, userId: string): Promise<Response> {
  const payload: unknown = await answer.json().catch(() => null);
  const parsed = z.object({ projectId: z.string(), initialId: z.string().optional() }).safeParse(payload);
  if (!answer.ok || !parsed.success) {
    const failure = z.object({ error: z.string() }).safeParse(payload);
    return Response.json(
      { error: failure.success ? failure.data.error : 'The project could not be added. Try again.' },
      { status: answer.ok ? 502 : answer.status, headers: NO_STORE },
    );
  }
  const project = await findAccessibleProject(db, parsed.data.projectId, userId);
  return Response.json(
    {
      projectId: parsed.data.projectId,
      initialId: parsed.data.initialId ?? parsed.data.projectId,
      fullName: project?.fullName ?? null,
    },
    { status: answer.status, headers: NO_STORE },
  );
}

async function forwardReadableProjectGet(
  request: Request,
  env: Env,
  runtimePath: '/v1/projects/commits' | '/v1/projects/tree' | '/v1/projects/blob',
  allowedParams: readonly string[],
): Promise<Response> {
  const url = new URL(request.url);
  const projectId = projectIdOfPath(url.pathname) ?? '';
  const session = await getAuthSession(env, request);
  const userId = session?.user.id ?? 'anonymous';
  const project = await findReadableProject(env.DB, { id: projectId }, session?.user.id ?? '');
  if (!project) {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
  }
  const runtime = await readerRuntime(request, env, userId, {
    id: project.id,
    connectionId: project.connectionId,
    readsAsPublic: project.role === 'public',
  });
  if ('refusal' in runtime) {
    return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
  }
  const target = new URL(runtimePath, runtime.endpoint);
  target.searchParams.set('project', project.id);
  for (const param of allowedParams) {
    const value = url.searchParams.get(param);
    if (value !== null) {
      target.searchParams.set(param, value);
    }
  }
  const answer = await fetch(target, {
    headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(request) },
  });
  return new Response(answer.body, {
    status: answer.status,
    headers: {
      'Content-Type': answer.headers.get('content-type') ?? 'application/json',
      ...NO_STORE,
    },
  });
}

/** What became of main's recent commits: the project's publishes. Best effort: none when they can't be read. */
async function mainPublishStates(env: Env, project: Project): Promise<Map<string, PublishState>> {
  try {
    const deployments = (await latestDeployments(env.DB, project.id, 20)).filter(
      (deployment) => deployment.kind === 'production',
    );
    return foldPublishes(
      deployments.map((deployment) => ({ commit: deployment.commit, outcome: deploymentOutcome(deployment.state) })),
    );
  } catch (error) {
    console.warn({
      event: 'project_publishes_unreadable',
      message: error instanceof Error ? error.message : 'unknown',
    });
    return new Map();
  }
}

function deploymentOutcome(state: string): PublishOutcome {
  switch (state) {
    case 'succeeded':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'queued':
    case 'building':
    case 'deploying':
      return 'running';
    default:
      // Superseded by a newer commit before it went live, or nothing to publish.
      return 'none';
  }
}
