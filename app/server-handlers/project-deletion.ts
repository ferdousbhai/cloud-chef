import * as z from 'zod/mini';
import type { CloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { findActiveCloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { CloudflareAuthorizationEndedError } from '~/lib/.server/cloudflare/cloudflare-credential-vault';
import { openConnectionAccountApi } from '~/lib/.server/cloudflare/connection-account-api';
import {
  deleteProjectResources,
  planProjectDeletion,
  type ProjectDeletionApi,
} from '~/lib/.server/cloudflare/project-deletion';
import { CloudflareAccountApiError, UserCloudflareAccountApi } from '~/lib/.server/cloudflare/user-account-api';
import { readPlatformHostingConfig } from '~/lib/.server/hosting';
import { deleteProjectCoverBestEffort } from '~/lib/.server/showcase/cover-media';
import { publicOrigin } from '~/lib/.server/public-origin';
import { readJsonRequest } from '~/lib/.server/request-guards';
import { deleteProjectRecord, requireManagedProject, type Project } from '~/lib/cloudflare/data/org-projects.server';
import { OrganizationError } from '~/lib/cloudflare/data/organizations.server';
import { projectWorkerNames } from '~/lib/cloudflare/data/project-deployments.server';
import { accountRuntimeFor } from './command-line';
import { connectionMatchesRuntimeAccount, readAuthenticatedRuntimeRequest } from './runtime-authentication';
import { json } from './runtime-projects';
import { signedIn } from './signed-in';

const defaultOpenDeletionAccount: OpenDeletionAccountApi = async (env, connection) => {
  const config = readPlatformHostingConfig(env);
  if (config.apiToken && (!config.accountId || config.accountId === connection.accountId)) {
    return new UserCloudflareAccountApi(connection.accountId, config.apiToken);
  }
  return openConnectionAccountApi(env, connection);
};

type OpenDeletionAccountApi = (
  env: Env,
  connection: Pick<CloudflareConnection, 'accountId' | 'credentialHandle'>,
) => Promise<ProjectDeletionApi>;

/** Deletes a project's repository in its account: through the account runtime, which holds Artifacts. */
export type DeleteProjectRepository = (args: {
  request: Request;
  env: Env;
  userId: string;
  project: Project;
}) => Promise<void>;

const previewSchema = z.strictObject({ projectId: z.uuid() });
const deleteSchema = z.strictObject({ projectId: z.uuid(), confirm: z.string().check(z.maxLength(200)) });

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * The project, if this person manages it, and what deleting it would remove from its account now. A connection
 * authorized before CloudChef asked for a permission deleting uses (its builds, queues, search indexes, database
 * connections) is asked to reauthorize first.
 */
async function readPlan(env: Env, userId: string, projectId: string, openAccount: OpenDeletionAccountApi) {
  const project = await requireManagedProject(env.DB, userId, projectId);
  const connection = await findActiveCloudflareConnection(env.DB, project.connectionId);
  if (!connection) {
    throw new OrganizationError('This project’s hosting backend is unavailable.', 409);
  }
  const workerNames = await projectWorkerNames(env.DB, project.id);
  const hasWorkers = workerNames.length > 0 || Boolean(project.deployWorkerName);
  if (!hasWorkers) {
    return {
      project,
      api: null,
      plan: {
        sites: project.siteUrl ? [project.siteUrl] : [],
        workers: [],
        resources: [],
        kept: [],
        repository: project.repo,
      },
    };
  }
  const api = await openAccount(env, connection);
  const plan = await planProjectDeletion(api, project, workerNames);
  return { project, api, plan };
}

function accountUnreadable(error: CloudflareAccountApiError): Response {
  return Response.json({ error: `The hosting backend couldn’t be read: ${error.message}` }, { status: 502 });
}

function backendCredentialsUnavailable(): Response {
  return Response.json(
    { error: 'CloudChef hosting credentials need to be refreshed. Try again shortly.' },
    { status: 503, headers: NO_STORE },
  );
}

/** `POST /api/projects/delete/preview`: what deleting a project would remove, and what it would keep. */
export function projectDeletionPreviewAction({
  request,
  env,
  openAccount = defaultOpenDeletionAccount,
}: {
  request: Request;
  env: Env;
  openAccount?: OpenDeletionAccountApi;
}): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, previewSchema, 'Choose a project.');
    if ('response' in body) {
      return body.response;
    }
    try {
      const read = await readPlan(env, session.user.id, body.data.projectId, openAccount);
      const { project, plan } = read;
      return Response.json({ name: project.name, ...plan }, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof CloudflareAuthorizationEndedError) {
        return backendCredentialsUnavailable();
      }
      if (error instanceof CloudflareAccountApiError) {
        return accountUnreadable(error);
      }
      throw error;
    }
  });
}

/** Deletes a managed project and all its exclusive Cloudflare resources + Artifacts repo for `userId`. */
export async function deleteManagedProject(args: {
  request: Request;
  env: Env;
  userId: string;
  projectId: string;
  confirm?: string;
  openAccount?: OpenDeletionAccountApi;
  deleteRepository?: DeleteProjectRepository;
}): Promise<Response> {
  const openAccount = args.openAccount ?? defaultOpenDeletionAccount;
  const deleteRepository = args.deleteRepository ?? deleteRepositoryThroughRuntime;
  try {
    const read = await readPlan(args.env, args.userId, args.projectId, openAccount);
    const { project, api, plan } = read;
    if (args.confirm !== undefined && args.confirm !== project.name) {
      return Response.json({ error: `Type ${project.name} to confirm.` }, { status: 400 });
    }
    const result = api
      ? await deleteProjectResources(
          api,
          plan,
          () => deleteRepository({ request: args.request, env: args.env, userId: args.userId, project }),
          async () => undefined,
        )
      : await deleteCodeOnlyProjectResources(plan.repository, () =>
          deleteRepository({ request: args.request, env: args.env, userId: args.userId, project }),
        );
    if (result.failed) {
      return Response.json(
        {
          error: `${result.failed.step} couldn’t be deleted: ${result.failed.reason}`,
          deleted: result.deleted,
        },
        { status: 502, headers: NO_STORE },
      );
    }
    await deleteProjectRecord(args.env.DB, project.id);
    await deleteProjectCoverBestEffort(args.env, project.coverKey);
    return Response.json({ deleted: result.deleted, name: project.name }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CloudflareAuthorizationEndedError) {
      return backendCredentialsUnavailable();
    }
    if (error instanceof CloudflareAccountApiError) {
      return accountUnreadable(error);
    }
    throw error;
  }
}

async function deleteCodeOnlyProjectResources(
  repository: string | null,
  deleteRepository: () => Promise<void>,
): Promise<{ deleted: string[]; failed: { step: string; reason: string } | null }> {
  const deleted: string[] = [];
  if (repository) {
    try {
      await deleteRepository();
    } catch (error) {
      return {
        deleted,
        failed: { step: 'Code and its history', reason: error instanceof Error ? error.message : String(error) },
      };
    }
    deleted.push('Code and its history');
  }
  deleted.push('Everyone’s workspaces of it');
  return { deleted, failed: null };
}

/**
 * `POST /api/projects/delete`: deletes a project for good, with `confirm` its exact name. What it removes is read
 * again here, never taken from the browser. Its builds triggers and Workers go first, then the databases and storage only they used,
 * then its code, then every member's workspace of it, then CloudChef's record; a step that fails stops it there and the record stays, so deleting again
 * finishes the job.
 */
export function deleteProjectAction({
  request,
  env,
  openAccount = defaultOpenDeletionAccount,
  deleteRepository = deleteRepositoryThroughRuntime,
}: {
  request: Request;
  env: Env;
  openAccount?: OpenDeletionAccountApi;
  deleteRepository?: DeleteProjectRepository;
}): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, deleteSchema, 'Choose a project.');
    if ('response' in body) {
      return body.response;
    }
    return deleteManagedProject({
      request,
      env,
      userId: session.user.id,
      projectId: body.data.projectId,
      confirm: body.data.confirm,
      openAccount,
      deleteRepository,
    });
  });
}

/** Asks the deleting person's runtime in the project's account to delete its repository. */
const deleteRepositoryThroughRuntime: DeleteProjectRepository = async ({ request, env, userId, project }) => {
  const runtime = await accountRuntimeFor(request, env, userId, project.connectionId);
  if ('refusal' in runtime) {
    throw new Error(runtime.refusal);
  }
  const answer = await fetch(new URL('/v1/projects/delete-repository', runtime.endpoint), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${runtime.token}`,
      origin: publicOrigin(request),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ orgProjectId: project.id }),
  });
  if (!answer.ok) {
    const refusal = z.object({ error: z.string() }).safeParse(await answer.json().catch(() => null));
    throw new Error(refusal.data?.error ?? 'Try again.');
  }
  await answer.body?.cancel();
};

const deletableSchema = z.strictObject({ orgProjectId: z.uuid() });

/**
 * A runtime asking, before it deletes a project's repository, whether its person may delete the project (its owner,
 * or one of its team's admins) in the account the runtime is in: answers the repository, or null when it has none.
 */
export async function runtimeDeletableProjectAction(args: { request: Request; env: Env }): Promise<Response> {
  const authenticated = await readAuthenticatedRuntimeRequest(args.env, args.request, deletableSchema, {
    maxBytes: 1024,
    label: 'Workspace runtime project deletion',
    invalid: 'Invalid project deletion request.',
  });
  if (authenticated instanceof Response) {
    return authenticated;
  }
  try {
    const project = await requireManagedProject(
      args.env.DB,
      authenticated.identity.userId,
      authenticated.body.orgProjectId,
    );
    const projectConnection = await connectionMatchesRuntimeAccount(
      args.env.DB,
      authenticated.connection,
      project.connectionId,
    );
    if (!projectConnection) {
      return json({ error: 'That project isn’t in this hosting backend.' }, 403);
    }
    return json({ repo: project.repo }, 200);
  } catch (error) {
    if (error instanceof OrganizationError) {
      return json({ error: 'Only the project’s owner, or an admin of its Cloudflare account, can delete it.' }, 403);
    }
    throw error;
  }
}
