import * as z from 'zod/mini';
import type { CloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { findActiveCloudflareConnection } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import { CloudflareAuthorizationEndedError } from '~/lib/.server/cloudflare/cloudflare-credential-vault';
import { fetchAccountRuntime, getHostingProvider, isPlatformHostingAccount } from '~/lib/.server/hosting';
import {
  CloudflareAccountApiError,
  DEFAULT_WORKER_LOG_LIMIT,
  MAX_WORKER_LOG_LIMIT,
  type AccountZone,
  type WorkerCustomDomain,
  type WorkerLogEntry,
  type WorkerSecretInfo,
} from '~/lib/.server/cloudflare/user-account-api';
import { publicOrigin } from '~/lib/.server/public-origin';
import { readJsonRequest } from '~/lib/.server/request-guards';
import {
  findAccessibleProject,
  findReadableProject,
  requireManagedProject,
  type Project,
} from '~/lib/cloudflare/data/org-projects.server';
import { OrganizationError } from '~/lib/cloudflare/data/organizations.server';
import {
  addReply,
  closeThread,
  findThreadByNumber,
  listReplies,
  listThreads,
  reopenThread,
  startThreadOnProject,
} from '~/lib/cloudflare/data/post-threads.server';
import { parseThreadCursorParams } from '~/lib/showcase';
import { ShowcaseError } from '~/lib/cloudflare/data/posts.server';
import { projectWorkerNames } from '~/lib/cloudflare/data/project-deployments.server';
import {
  projectSharing,
  ProjectShareError,
  setInvitationRole,
  setPersonRole,
  shareProject,
} from '~/lib/cloudflare/data/project-shares.server';
import { accountRuntimeFor, readerRuntime, scanProjectSafety, tokenUser } from './command-line';
import { assertCanAddCollaborator, isPlatformHostConnection } from '~/lib/.server/hosting';
import { invitationLink, sendSharedEmail } from './project-shares';
import { projectIdOfPath } from './projects';
import { signedIn } from './signed-in';

const defaultOpenAccount: OpenOperationsApi = (env, connection) =>
  getHostingProvider('cloudflare').openOperations({ env, connection });

function isOperatorUser(env: Env, userId: string): boolean {
  const configured = env.OPERATOR_USER_IDS ?? '';
  return configured
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .includes(userId);
}

/**
 * Operations on a project's live Cloudflare Worker and collaboration metadata, exposed cleanly to both the browser
 * Settings tab (`/api/projects/:projectId/...`) and the local `cloudchef` CLI (`/api/command-line/...`):
 *
 * - Worker secrets (list names, set, delete) — proxied straight to the owner's Cloudflare account; values are never stored in D1.
 * - Custom domains (list, attach to an active zone in the account, detach) — scoped strictly to the project's Worker.
 * - Worker runtime logs (Cloudflare Workers Observability telemetry dry-run query).
 * - Comment threads CLI (list, view with replies, create, reply, close/reopen).
 * - Sharing CLI (list people & invitations, share/invite, remove).
 */

export const PROJECT_SECRETS_ROUTE = '/api/projects/:projectId/secrets';
export const PROJECT_SECRETS_SET_ROUTE = '/api/projects/:projectId/secrets/set';
export const PROJECT_SECRETS_DELETE_ROUTE = '/api/projects/:projectId/secrets/delete';
export const PROJECT_DOMAINS_ROUTE = '/api/projects/:projectId/domains';
export const PROJECT_DOMAINS_ADD_ROUTE = '/api/projects/:projectId/domains/add';
export const PROJECT_DOMAINS_DELETE_ROUTE = '/api/projects/:projectId/domains/delete';
export const PROJECT_LOGS_ROUTE = '/api/projects/:projectId/logs';
export const PROJECT_HEALTH_ROUTE = '/api/projects/:projectId/health';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const TSV_HEADERS = { 'Content-Type': 'text/tab-separated-values; charset=utf-8', ...NO_STORE };

const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export type ProjectOperationsApi = {
  listWorkerSecrets(scriptName: string): Promise<WorkerSecretInfo[]>;
  putWorkerSecret(scriptName: string, name: string, value: string): Promise<void>;
  deleteWorkerSecret(scriptName: string, secretName: string): Promise<void>;
  listWorkerDomains(scriptName: string): Promise<WorkerCustomDomain[]>;
  listAccountZones(): Promise<AccountZone[]>;
  attachWorkerDomain(args: {
    scriptName: string;
    hostname: string;
    zoneId: string;
    environment?: string;
  }): Promise<WorkerCustomDomain>;
  detachWorkerDomain(domainId: string): Promise<void>;
  queryWorkerLogs(args: {
    scriptName: string;
    sinceMs: number;
    limit?: number;
    level?: 'error' | 'all';
    now?: number;
  }): Promise<WorkerLogEntry[]>;
};

export type OpenOperationsApi = (
  env: Env,
  connection: Pick<CloudflareConnection, 'accountId' | 'credentialHandle'>,
) => Promise<ProjectOperationsApi>;

type HandlerArgs = { request: Request; env: Env; openAccount?: OpenOperationsApi };

function tsvCell(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .trim();
}

function tsvResponse(rows: readonly (readonly (string | number | null | undefined)[])[]): Response {
  return new Response(`${rows.map((row) => row.map(tsvCell).join('\t')).join('\n')}\n`, { headers: TSV_HEADERS });
}

function formatError(error: Error | null, fallback: string): Response {
  if (error instanceof OrganizationError || error instanceof ProjectShareError || error instanceof ShowcaseError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }
  if (error instanceof CloudflareAuthorizationEndedError) {
    return Response.json(
      { error: 'GhostBuild hosting credentials need to be refreshed. Try again shortly.' },
      { status: 503, headers: NO_STORE },
    );
  }
  if (error instanceof CloudflareAccountApiError) {
    return Response.json(
      { error: `The hosting backend refused the request: ${error.message}` },
      { status: 502, headers: NO_STORE },
    );
  }
  return Response.json({ error: fallback }, { status: 500, headers: NO_STORE });
}

async function openProjectAccount(
  env: Env,
  project: Pick<Project, 'id' | 'connectionId'>,
  openAccount: OpenOperationsApi,
  options: { requireWorker: false },
): Promise<{ api: ProjectOperationsApi; workerName: string | null; isManagedPlatform: boolean } | Response>;
async function openProjectAccount(
  env: Env,
  project: Pick<Project, 'id' | 'connectionId'>,
  openAccount: OpenOperationsApi,
  options?: { requireWorker?: true },
): Promise<{ api: ProjectOperationsApi; workerName: string; isManagedPlatform: boolean } | Response>;
async function openProjectAccount(
  env: Env,
  project: Pick<Project, 'id' | 'connectionId'>,
  openAccount: OpenOperationsApi,
  options: { requireWorker?: boolean } = { requireWorker: true },
): Promise<{ api: ProjectOperationsApi; workerName: string | null; isManagedPlatform: boolean } | Response> {
  const connection = await findActiveCloudflareConnection(env.DB, project.connectionId);
  if (!connection) {
    return Response.json(
      { error: 'This project’s hosting backend is unavailable.' },
      { status: 409, headers: NO_STORE },
    );
  }
  const [api, workerNames, isManagedPlatform] = await Promise.all([
    openAccount(env, connection),
    projectWorkerNames(env.DB, project.id),
    isPlatformHostingAccount(env.DB, connection.accountId),
  ]);
  const workerName = workerNames[0] ?? null;
  if (options.requireWorker !== false && !workerName) {
    return Response.json(
      { error: 'Ship this project first so its live deployment exists.' },
      { status: 409, headers: NO_STORE },
    );
  }
  return { api, workerName, isManagedPlatform };
}

function matchZoneForHostname(hostname: string, zones: readonly AccountZone[]): AccountZone | null {
  const normalized = hostname.toLowerCase();
  const matches = zones
    .filter((zone) => {
      const zoneName = zone.name.toLowerCase();
      return normalized === zoneName || normalized.endsWith(`.${zoneName}`);
    })
    .sort((left, right) => right.name.length - left.name.length);
  return matches[0] ?? null;
}

/** Parses a compact duration like `15m`, `1h`, `24h`, `7d` into milliseconds, clamped to [1m, 7d]. */
export function parseSinceDurationMs(input: string | null): number {
  const DEFAULT_MS = 60 * 60_000;
  const MAX_MS = 7 * 24 * 60 * 60_000;
  const MIN_MS = 60_000;
  if (!input) {
    return DEFAULT_MS;
  }
  const match = /^(\d+)\s*([mhd])$/i.exec(input.trim());
  if (!match) {
    return DEFAULT_MS;
  }
  const amount = Number.parseInt(match[1] ?? '0', 10);
  const unit = (match[2] ?? 'h').toLowerCase();
  const multiplier = unit === 'm' ? 60_000 : unit === 'd' ? 86_400_000 : 3_600_000;
  return Math.min(Math.max(amount * multiplier, MIN_MS), MAX_MS);
}

async function requireCliUser(request: Request, env: Env): Promise<string | Response> {
  const userId = await tokenUser(request, env);
  if (!userId) {
    return Response.json({ error: 'Run ghostbuild auth login.' }, { status: 401, headers: NO_STORE });
  }
  return userId;
}

async function requireCliQueryProject(
  request: Request,
  env: Env,
): Promise<{ userId: string; projectId: string } | Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const projectId = new URL(request.url).searchParams.get('project') ?? '';
  if (!z.uuid().safeParse(projectId).success) {
    return Response.json({ error: 'Name one project.' }, { status: 400, headers: NO_STORE });
  }
  return { userId, projectId };
}

// ---------------------------------------------------------------------------------------------------------------
// Worker Secrets (Browser + CLI)
// ---------------------------------------------------------------------------------------------------------------

const MAX_SECRET_VALUE_CHARS = 65_536;
/** Covers worst-case multi-byte UTF-8 and JSON escaping overhead for `MAX_SECRET_VALUE_CHARS` plus metadata. */
const MAX_SECRET_REQUEST_BYTES = MAX_SECRET_VALUE_CHARS * 4 + 1_024;

const secretSetBodySchema = z.strictObject({
  name: z.string().check(z.trim(), z.regex(SECRET_NAME, 'Secret names use letters, digits, and underscores.')),
  value: z.string().check(z.minLength(1, 'Provide a non-empty secret value.'), z.maxLength(MAX_SECRET_VALUE_CHARS)),
});

const cliSecretSetSchema = z.extend(secretSetBodySchema, { project: z.uuid() });

const secretDeleteBodySchema = z.strictObject({
  name: z.string().check(z.trim(), z.regex(SECRET_NAME, 'Name the secret to delete.')),
});

const cliSecretDeleteSchema = z.extend(secretDeleteBodySchema, { project: z.uuid() });

async function listSecretsFor(
  env: Env,
  userId: string,
  projectId: string,
  format: string | null,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount, { requireWorker: false });
    if (opened instanceof Response) {
      return opened;
    }
    const secrets = opened.workerName ? await opened.api.listWorkerSecrets(opened.workerName) : [];
    if (format === 'tsv') {
      return tsvResponse([['name', 'type'], ...secrets.map((secret) => [secret.name, secret.type])]);
    }
    return Response.json({ workerName: opened.workerName, secrets }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'Secrets could not be loaded.');
  }
}

async function setSecretFor(
  env: Env,
  userId: string,
  projectId: string,
  name: string,
  value: string,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount);
    if (opened instanceof Response) {
      return opened;
    }
    await opened.api.putWorkerSecret(opened.workerName, name, value);
    return Response.json({ ok: true, name, workerName: opened.workerName }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The secret could not be saved.');
  }
}

async function deleteSecretFor(
  env: Env,
  userId: string,
  projectId: string,
  name: string,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount);
    if (opened instanceof Response) {
      return opened;
    }
    await opened.api.deleteWorkerSecret(opened.workerName, name);
    return Response.json({ ok: true, name, workerName: opened.workerName }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The secret could not be deleted.');
  }
}

export function projectSecretsAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    return listSecretsFor(env, session.user.id, projectId, null, openAccount);
  });
}

export function projectSecretsSetAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    const body = await readJsonRequest(
      request,
      secretSetBodySchema,
      'Enter a valid secret name and value.',
      MAX_SECRET_REQUEST_BYTES,
    );
    if ('response' in body) {
      return body.response;
    }
    return setSecretFor(env, session.user.id, projectId, body.data.name, body.data.value, openAccount);
  });
}

export function projectSecretsDeleteAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    const body = await readJsonRequest(request, secretDeleteBodySchema, 'Name the secret to delete.');
    if ('response' in body) {
      return body.response;
    }
    return deleteSecretFor(env, session.user.id, projectId, body.data.name, openAccount);
  });
}

export async function commandLineSecretsListAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  const format = new URL(request.url).searchParams.get('format');
  return listSecretsFor(env, auth.userId, auth.projectId, format, openAccount);
}

export async function commandLineSecretsSetAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(
    request,
    cliSecretSetSchema,
    'Provide a project, secret name, and value.',
    MAX_SECRET_REQUEST_BYTES,
  );
  if ('response' in body) {
    return body.response;
  }
  return setSecretFor(env, userId, body.data.project, body.data.name, body.data.value, openAccount);
}

export async function commandLineSecretsDeleteAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliSecretDeleteSchema, 'Provide a project and secret name.');
  if ('response' in body) {
    return body.response;
  }
  return deleteSecretFor(env, userId, body.data.project, body.data.name, openAccount);
}

// ---------------------------------------------------------------------------------------------------------------
// Custom Domains (Browser + CLI)
// ---------------------------------------------------------------------------------------------------------------

const hostnameSchema = z
  .pipe(
    z.string().check(z.trim()),
    z.transform((value) =>
      value
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, ''),
    ),
  )
  .check(z.refine((value) => HOSTNAME.test(value), 'Enter a valid domain name like app.example.com.'));

const domainAddBodySchema = z.strictObject({ hostname: hostnameSchema });

const cliDomainAddSchema = z.strictObject({
  project: z.uuid(),
  hostname: hostnameSchema,
});

const domainDeleteBodySchema = z.strictObject({
  hostname: z.optional(hostnameSchema),
  domainId: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
});

const cliDomainDeleteSchema = z.extend(domainDeleteBodySchema, { project: z.uuid() });

async function listDomainsFor(
  env: Env,
  userId: string,
  projectId: string,
  format: string | null,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount, { requireWorker: false });
    if (opened instanceof Response) {
      return opened;
    }
    const canManageZones = !opened.isManagedPlatform || isOperatorUser(env, userId);
    const [domains, zones] = await Promise.all([
      opened.workerName ? opened.api.listWorkerDomains(opened.workerName) : Promise.resolve([]),
      canManageZones ? opened.api.listAccountZones().catch((): AccountZone[] => []) : Promise.resolve([]),
    ]);
    if (format === 'tsv') {
      return tsvResponse([
        ['hostname', 'zone', 'id'],
        ...domains.map((domain) => [domain.hostname, domain.zoneName, domain.id]),
      ]);
    }
    return Response.json(
      {
        workerName: opened.workerName,
        domains,
        zones: zones.map((zone) => ({ id: zone.id, name: zone.name })),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'Custom domains could not be loaded.');
  }
}

async function addDomainFor(
  env: Env,
  userId: string,
  projectId: string,
  hostname: string,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount);
    if (opened instanceof Response) {
      return opened;
    }
    if (opened.isManagedPlatform && !isOperatorUser(env, userId)) {
      return Response.json(
        {
          error:
            'Custom domain verification for managed projects is coming soon. Your project already has its own live GhostBuild URL.',
        },
        { status: 403, headers: NO_STORE },
      );
    }
    const zones = await opened.api.listAccountZones();
    const zone = matchZoneForHostname(hostname, zones);
    if (!zone) {
      const available = zones.map((item) => item.name).join(', ');
      return Response.json(
        {
          error: available
            ? `${hostname} is not in an active zone on the hosting backend (available zones: ${available}).`
            : `No active zones are configured on the hosting backend.`,
        },
        { status: 400, headers: NO_STORE },
      );
    }
    const domain = await opened.api.attachWorkerDomain({
      scriptName: opened.workerName,
      hostname,
      zoneId: zone.id,
    });
    return Response.json({ domain, workerName: opened.workerName }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The custom domain could not be attached.');
  }
}

async function deleteDomainFor(
  env: Env,
  userId: string,
  projectId: string,
  target: { domainId?: string; hostname?: string },
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await requireManagedProject(env.DB, userId, projectId);
    const opened = await openProjectAccount(env, project, openAccount);
    if (opened instanceof Response) {
      return opened;
    }
    const attached = await opened.api.listWorkerDomains(opened.workerName);
    const match = attached.find(
      (record) =>
        (target.domainId !== undefined && record.id === target.domainId) ||
        (target.hostname !== undefined && record.hostname.toLowerCase() === target.hostname.toLowerCase()),
    );
    if (!match) {
      return Response.json(
        { error: 'That custom domain is not attached to this project’s Worker.' },
        { status: 404, headers: NO_STORE },
      );
    }
    await opened.api.detachWorkerDomain(match.id);
    return Response.json({ ok: true, hostname: match.hostname }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The custom domain could not be removed.');
  }
}

export function projectDomainsAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    return listDomainsFor(env, session.user.id, projectId, null, openAccount);
  });
}

export function projectDomainsAddAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    const body = await readJsonRequest(request, domainAddBodySchema, 'Enter a valid domain name like app.example.com.');
    if ('response' in body) {
      return body.response;
    }
    return addDomainFor(env, session.user.id, projectId, body.data.hostname, openAccount);
  });
}

export function projectDomainsDeleteAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    const body = await readJsonRequest(request, domainDeleteBodySchema, 'Name the custom domain to remove.');
    if ('response' in body) {
      return body.response;
    }
    return deleteDomainFor(env, session.user.id, projectId, body.data, openAccount);
  });
}

export async function commandLineDomainsListAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  const format = new URL(request.url).searchParams.get('format');
  return listDomainsFor(env, auth.userId, auth.projectId, format, openAccount);
}

export async function commandLineDomainsAddAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliDomainAddSchema, 'Provide a project and a valid hostname.');
  if ('response' in body) {
    return body.response;
  }
  return addDomainFor(env, userId, body.data.project, body.data.hostname, openAccount);
}

export async function commandLineDomainsDeleteAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliDomainDeleteSchema, 'Provide a project and hostname to remove.');
  if ('response' in body) {
    return body.response;
  }
  return deleteDomainFor(env, userId, body.data.project, body.data, openAccount);
}

// ---------------------------------------------------------------------------------------------------------------
// Worker Runtime Logs (Browser + CLI)
// ---------------------------------------------------------------------------------------------------------------

async function readLogsFor(
  request: Request,
  env: Env,
  userId: string,
  projectId: string,
  openAccount: OpenOperationsApi,
): Promise<Response> {
  try {
    const project = await findAccessibleProject(env.DB, projectId, userId);
    if (!project) {
      return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
    }
    const opened = await openProjectAccount(env, project, openAccount);
    if (opened instanceof Response) {
      return opened;
    }
    const url = new URL(request.url);
    const sinceMs = parseSinceDurationMs(url.searchParams.get('since'));
    const rawLimit = url.searchParams.get('limit');
    let limit = DEFAULT_WORKER_LOG_LIMIT;
    if (rawLimit !== null) {
      if (!/^\d+$/.test(rawLimit)) {
        return Response.json(
          { error: `Limit must be an integer between 1 and ${MAX_WORKER_LOG_LIMIT}.` },
          { status: 400, headers: NO_STORE },
        );
      }
      const parsedLimit = Number.parseInt(rawLimit, 10);
      if (parsedLimit < 1 || parsedLimit > MAX_WORKER_LOG_LIMIT) {
        return Response.json(
          { error: `Limit must be an integer between 1 and ${MAX_WORKER_LOG_LIMIT}.` },
          { status: 400, headers: NO_STORE },
        );
      }
      limit = parsedLimit;
    }
    const level = url.searchParams.get('level') === 'error' ? 'error' : 'all';
    const logs = await opened.api.queryWorkerLogs({
      scriptName: opened.workerName,
      sinceMs,
      limit,
      level,
    });
    if (url.searchParams.get('format') === 'tsv') {
      return tsvResponse([
        ['time', 'level', 'outcome', 'status', 'message'],
        ...logs.map((entry) => [
          entry.timestamp > 0 ? new Date(entry.timestamp).toISOString() : '',
          entry.level,
          entry.outcome ?? '',
          entry.statusCode ?? '',
          entry.message,
        ]),
      ]);
    }
    return Response.json({ workerName: opened.workerName, logs }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'Worker logs could not be loaded.');
  }
}

export function projectLogsAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    return readLogsFor(request, env, session.user.id, projectId, openAccount);
  });
}

export async function commandLineLogsAction({
  request,
  env,
  openAccount = defaultOpenAccount,
}: HandlerArgs): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  return readLogsFor(request, env, auth.userId, auth.projectId, openAccount);
}

// ---------------------------------------------------------------------------------------------------------------
// Safety & Health Summary (Browser)
// ---------------------------------------------------------------------------------------------------------------

/** Shared safety and live health summary for a project member (used by browser Settings and remote MCP). */
export async function readProjectHealth({
  request,
  env,
  userId,
  projectId,
  openAccount = defaultOpenAccount,
}: {
  request: Request;
  env: Env;
  userId: string;
  projectId: string;
  openAccount?: OpenOperationsApi;
}): Promise<Response> {
  try {
    const project = await findAccessibleProject(env.DB, projectId, userId);
    if (!project) {
      return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
    }
    const canManage = await requireManagedProject(env.DB, userId, project.id)
      .then(() => true)
      .catch(() => false);
    const [safety, opened] = await Promise.all([
      scanProjectSafety(request, env, userId, project),
      openProjectAccount(env, project, openAccount, { requireWorker: false }).catch(() => null),
    ]);
    const workerName = opened && !(opened instanceof Response) ? opened.workerName : null;
    const api = opened && !(opened instanceof Response) ? opened.api : null;

    let secretsCount: number | null = null;
    let domains: string[] = [];
    let runtimeStatus: 'ok' | 'errors' | 'unavailable' = 'unavailable';
    let errorCount24h = 0;
    let recentErrors: { timestamp: number; statusCode: number | null; outcome: string | null; message: string }[] = [];

    if (api && workerName) {
      const [errorsResult, secretsResult, domainsResult] = await Promise.all([
        api
          .queryWorkerLogs({ scriptName: workerName, sinceMs: 24 * 3_600_000, limit: 20, level: 'error' })
          .catch(() => null),
        canManage ? api.listWorkerSecrets(workerName).catch(() => null) : Promise.resolve(null),
        canManage ? api.listWorkerDomains(workerName).catch(() => null) : Promise.resolve(null),
      ]);
      if (errorsResult !== null) {
        errorCount24h = errorsResult.length;
        runtimeStatus = errorCount24h > 0 ? 'errors' : 'ok';
        recentErrors = errorsResult.slice(0, 5).map((entry) => ({
          timestamp: entry.timestamp,
          statusCode: entry.statusCode,
          outcome: entry.outcome,
          message: entry.message,
        }));
      }
      if (secretsResult !== null) {
        secretsCount = secretsResult.length;
      }
      if (domainsResult !== null) {
        domains = domainsResult.map((domain) => domain.hostname);
      }
    }

    return Response.json(
      {
        siteUrl: project.siteUrl,
        siteFrameable: project.siteFrameable,
        isPublic: project.visibility === 'public',
        workerName,
        secretsCount,
        domains,
        safety,
        runtime: {
          status: runtimeStatus,
          errorCount24h,
          recentErrors,
        },
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'App health could not be loaded.');
  }
}

/**
 * `GET /api/projects/:projectId/health`: plain-English safety and live health summary for project members — combines
 * the repository secret/file scan, HTTPS/embed status, Worker secrets count & custom domains (for managers), and
 * last-24h runtime errors from Cloudflare Workers Observability.
 */
export function projectHealthAction({ request, env, openAccount = defaultOpenAccount }: HandlerArgs) {
  return signedIn(request, env, async ({ session }) => {
    const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
    return readProjectHealth({ request, env, userId: session.user.id, projectId, openAccount });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Comment Threads CLI
// ---------------------------------------------------------------------------------------------------------------

async function postIdForProject(db: D1Database, projectId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT id FROM posts WHERE project_id = ? AND status = 'visible' LIMIT 1")
    .bind(projectId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

const MAX_THREAD_BODY_CHARS = 4_000;
/** Covers worst-case multi-byte UTF-8 and JSON escaping overhead for `MAX_THREAD_BODY_CHARS` plus metadata. */
const MAX_THREAD_REQUEST_BYTES = MAX_THREAD_BODY_CHARS * 4 + 1_024;

const cliThreadCreateSchema = z.strictObject({
  project: z.uuid(),
  body: z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_THREAD_BODY_CHARS)),
});

const cliThreadReplySchema = z.strictObject({
  project: z.uuid(),
  number: z.int().check(z.positive()),
  body: z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_THREAD_BODY_CHARS)),
});

const cliThreadStateSchema = z.strictObject({
  project: z.uuid(),
  number: z.int().check(z.positive()),
  action: z.enum(['close', 'reopen']),
  reason: z.optional(z.enum(['changed', 'done', 'not_planned', 'duplicate'])),
  sameAs: z.optional(z.nullable(z.int().check(z.positive()))),
});

async function findProjectThread(
  db: D1Database,
  userId: string,
  projectId: string,
  number: number,
): Promise<{ id: string } | Response> {
  const project = await findReadableProject(db, { id: projectId }, userId);
  if (!project) {
    return Response.json({ error: 'No such project.' }, { status: 404, headers: NO_STORE });
  }
  const postId = await postIdForProject(db, project.id);
  if (!postId) {
    return Response.json({ error: 'This project has no threads yet.' }, { status: 404, headers: NO_STORE });
  }
  const thread = await findThreadByNumber(db, postId, number, userId);
  if (!thread) {
    return Response.json({ error: `Thread #${number} not found.` }, { status: 404, headers: NO_STORE });
  }
  return thread;
}

export async function commandLineThreadsAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  const { userId, projectId } = auth;
  const project = await findReadableProject(env.DB, { id: projectId }, userId);
  if (!project) {
    return Response.json({ error: 'No such project.' }, { status: 404, headers: NO_STORE });
  }
  const postId = await postIdForProject(env.DB, project.id);
  const url = new URL(request.url);
  const format = url.searchParams.get('format');
  const numberParam = url.searchParams.get('number');
  if (!postId) {
    if (numberParam) {
      return Response.json({ error: 'This project has no threads yet.' }, { status: 404, headers: NO_STORE });
    }
    if (format === 'tsv') {
      return tsvResponse([['number', 'state', 'author', 'replies', 'body']]);
    }
    return Response.json({ threads: [], open: 0, next: null }, { headers: NO_STORE });
  }
  if (numberParam) {
    const wanted = /^\d+$/.test(numberParam) ? Number.parseInt(numberParam, 10) : Number.NaN;
    const thread =
      Number.isSafeInteger(wanted) && wanted > 0 ? await findThreadByNumber(env.DB, postId, wanted, userId) : null;
    if (!thread) {
      return Response.json({ error: `Thread #${numberParam} not found.` }, { status: 404, headers: NO_STORE });
    }
    const replies = await listReplies(env.DB, thread.id);
    if (format === 'tsv') {
      return tsvResponse([
        ['kind', 'author', 'created_at', 'state', 'body'],
        [
          'thread',
          thread.first.author.username ?? thread.first.author.name,
          new Date(thread.first.createdAt).toISOString(),
          thread.state,
          thread.first.body,
        ],
        ...replies.map((reply) => [
          'reply',
          reply.author.username ?? reply.author.name,
          new Date(reply.createdAt).toISOString(),
          '',
          reply.body,
        ]),
      ]);
    }
    return Response.json({ thread, replies }, { headers: NO_STORE });
  }
  const limitRaw = url.searchParams.get('limit');
  const parsedLimit = limitRaw && /^\d+$/.test(limitRaw) ? Number.parseInt(limitRaw, 10) : undefined;
  const listed = await listThreads(env.DB, postId, userId, {
    cursor: parseThreadCursorParams(url.searchParams),
    limit: parsedLimit,
  });
  if (format === 'tsv') {
    return tsvResponse([
      ['number', 'state', 'author', 'replies', 'body'],
      ...listed.threads.map((thread) => [
        `#${thread.number}`,
        thread.state,
        thread.first.author.username ?? thread.first.author.name,
        thread.replyCount,
        thread.first.body.slice(0, 120),
      ]),
    ]);
  }
  return Response.json(listed, { headers: NO_STORE });
}

export async function commandLineThreadCreateAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(
    request,
    cliThreadCreateSchema,
    'Provide a project and thread text.',
    MAX_THREAD_REQUEST_BYTES,
  );
  if ('response' in body) {
    return body.response;
  }
  const project = await findReadableProject(env.DB, { id: body.data.project }, userId);
  if (!project) {
    return Response.json({ error: 'No such project.' }, { status: 404, headers: NO_STORE });
  }
  try {
    const created = await startThreadOnProject(env.DB, { userId, projectId: project.id, body: body.data.body });
    return Response.json({ thread: created.thread }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The thread could not be created.');
  }
}

export async function commandLineThreadReplyAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(
    request,
    cliThreadReplySchema,
    'Provide a project, thread number, and reply.',
    MAX_THREAD_REQUEST_BYTES,
  );
  if ('response' in body) {
    return body.response;
  }
  const thread = await findProjectThread(env.DB, userId, body.data.project, body.data.number);
  if (thread instanceof Response) {
    return thread;
  }
  try {
    const comment = await addReply(env.DB, { userId, threadId: thread.id, body: body.data.body });
    return Response.json({ comment }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The reply could not be posted.');
  }
}

export async function commandLineThreadStateAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliThreadStateSchema, 'Provide a project, thread number, and action.');
  if ('response' in body) {
    return body.response;
  }
  const thread = await findProjectThread(env.DB, userId, body.data.project, body.data.number);
  if (thread instanceof Response) {
    return thread;
  }
  try {
    const closeReason = body.data.reason === 'done' || !body.data.reason ? 'changed' : body.data.reason;
    const updated =
      body.data.action === 'close'
        ? await closeThread(env.DB, {
            userId,
            threadId: thread.id,
            reason: closeReason,
            sameAs: body.data.sameAs ?? null,
          })
        : await reopenThread(env.DB, { userId, threadId: thread.id });
    return Response.json({ thread: updated }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The thread could not be updated.');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Sharing CLI
// ---------------------------------------------------------------------------------------------------------------

const cliShareAddSchema = z.strictObject({
  project: z.uuid(),
  to: z.string().check(z.trim(), z.minLength(1), z.maxLength(320)),
  role: z.enum(['view', 'edit']),
});

const cliShareRemoveSchema = z.strictObject({
  project: z.uuid(),
  target: z.string().check(z.trim(), z.minLength(1), z.maxLength(320)),
});

export async function commandLineSharesAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const project = await requireManagedProject(env.DB, auth.userId, auth.projectId);
    const sharing = await projectSharing(env.DB, project);
    if (new URL(request.url).searchParams.get('format') === 'tsv') {
      return tsvResponse([
        ['kind', 'who', 'role', 'name'],
        ...sharing.people.map((person) => ['member', person.username ?? person.userId, person.role, person.name]),
        ...sharing.invitations.map((invite) => ['invited', invite.email, invite.role, 'Pending invitation']),
      ]);
    }
    return Response.json(sharing, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'Project sharing could not be loaded.');
  }
}

export async function commandLineSharesAddAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliShareAddSchema, 'Provide a project, username or email, and role.');
  if ('response' in body) {
    return body.response;
  }
  const to = body.data.to;
  if (to.includes('@') && !to.startsWith('@') && !z.email().safeParse(to).success) {
    return Response.json({ error: 'That email address doesn’t look right.' }, { status: 400, headers: NO_STORE });
  }
  try {
    const project = await requireManagedProject(env.DB, userId, body.data.project);
    const { success } = await env.SIGN_IN_RATE_LIMITER.limit({ key: `share:${userId}` });
    if (!success) {
      return Response.json(
        { error: 'Too many shares at once. Try again in a minute.' },
        { status: 429, headers: NO_STORE },
      );
    }
    if (await isPlatformHostConnection(env.DB, project.connectionId)) {
      const gate = await assertCanAddCollaborator(env.DB, env, project.id, userId);
      if (!gate.allowed) {
        return Response.json({ error: gate.error, code: gate.code }, { status: gate.status, headers: NO_STORE });
      }
    }
    const actor = await env.DB.prepare('SELECT name, username FROM "user" WHERE id = ?')
      .bind(userId)
      .first<{ name: string | null; username: string | null }>();
    const sharer = actor?.name || actor?.username || 'Someone';
    const outcome = await shareProject(env.DB, {
      project,
      actorId: userId,
      to,
      role: body.data.role,
    });
    if (outcome.kind === 'invited') {
      const link = invitationLink(request, outcome.token);
      await sendSharedEmail(env, { to: outcome.email, sharer, project, role: body.data.role, link, invitation: true });
      return Response.json({ invited: outcome.email, role: body.data.role }, { headers: NO_STORE });
    }
    if (outcome.email) {
      await sendSharedEmail(env, {
        to: outcome.email,
        sharer,
        project,
        role: body.data.role,
        link: new URL('/', publicOrigin(request)),
        invitation: false,
      });
    }
    return Response.json({ shared: outcome.name, role: body.data.role }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'The project could not be shared.');
  }
}

export async function commandLineSharesRemoveAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliShareRemoveSchema, 'Provide a project and person or email to remove.');
  if ('response' in body) {
    return body.response;
  }
  try {
    const project = await requireManagedProject(env.DB, userId, body.data.project);
    const sharing = await projectSharing(env.DB, project);
    const needle = body.data.target.replace(/^@/, '').toLowerCase();
    const invitation = sharing.invitations.find(
      (item) => item.id === body.data.target || item.email.toLowerCase() === needle,
    );
    if (invitation) {
      await setInvitationRole(env.DB, { projectId: project.id, invitationId: invitation.id, role: null });
      return Response.json({ removed: invitation.email, kind: 'invitation' }, { headers: NO_STORE });
    }
    const person = sharing.people.find(
      (item) => item.userId === body.data.target || (item.username?.toLowerCase() ?? '') === needle,
    );
    if (!person) {
      return Response.json(
        { error: `${body.data.target} is not on this project.` },
        { status: 404, headers: NO_STORE },
      );
    }
    await setPersonRole(env.DB, { project, actorId: userId, userId: person.userId, role: null });
    return Response.json({ removed: person.username ?? person.name, kind: 'member' }, { headers: NO_STORE });
  } catch (error) {
    return formatError(error instanceof Error ? error : null, 'Access could not be removed.');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Branches CLI
// ---------------------------------------------------------------------------------------------------------------

const cliBranchDeleteSchema = z.strictObject({
  project: z.uuid(),
  branch: z.string().check(z.trim(), z.minLength(1), z.maxLength(255)),
});

/** `GET /api/command-line/branches?project=<id>[&format=tsv]`: lists branches in the project's repository. */
export async function commandLineBranchesAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const auth = await requireCliQueryProject(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  const project = await findReadableProject(env.DB, { id: auth.projectId }, auth.userId);
  if (!project) {
    return Response.json({ error: 'No such project.' }, { status: 404, headers: NO_STORE });
  }
  const runtime = await readerRuntime(request, env, auth.userId, {
    id: project.id,
    connectionId: project.connectionId,
    readsAsPublic: project.role === 'public',
  });
  if ('refusal' in runtime) {
    return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
  }
  const target = new URL('/v1/projects/branches', runtime.endpoint);
  target.searchParams.set('project', project.id);
  const answer = await fetchAccountRuntime(env, runtime, target, {
    headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(request) },
  });
  const payload = z
    .object({
      defaultBranch: z.string(),
      branches: z.array(z.object({ name: z.string(), commit: z.string() })),
    })
    .safeParse(await answer.json().catch(() => null));
  if (!answer.ok || !payload.success) {
    return Response.json({ error: 'Branches could not be loaded.' }, { status: answer.ok ? 502 : answer.status });
  }
  if (new URL(request.url).searchParams.get('format') === 'tsv') {
    return tsvResponse([
      ['branch', 'commit', 'default'],
      ...payload.data.branches.map((branch) => [
        branch.name,
        branch.commit.slice(0, 7),
        branch.name === payload.data.defaultBranch ? 'yes' : '',
      ]),
    ]);
  }
  return Response.json(payload.data, { headers: NO_STORE });
}

/** `POST /api/command-line/branches/delete`: removes a non-main branch for a project editor. */
export async function commandLineBranchDeleteAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const userId = await requireCliUser(request, env);
  if (userId instanceof Response) {
    return userId;
  }
  const body = await readJsonRequest(request, cliBranchDeleteSchema, 'Provide a project and branch to delete.');
  if ('response' in body) {
    return body.response;
  }
  const project = await findAccessibleProject(env.DB, body.data.project, userId);
  if (!project) {
    return Response.json({ error: 'No such project.' }, { status: 404, headers: NO_STORE });
  }
  if (project.role !== 'edit') {
    return Response.json({ error: 'You can view this project but not change it.' }, { status: 403, headers: NO_STORE });
  }
  const runtime = await accountRuntimeFor(request, env, userId, project.connectionId);
  if ('refusal' in runtime) {
    return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
  }
  const answer = await fetchAccountRuntime(env, runtime, new URL('/v1/projects/branches/delete', runtime.endpoint), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${runtime.token}`,
      origin: publicOrigin(request),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ orgProjectId: project.id, branch: body.data.branch }),
  });
  return new Response(answer.body, {
    status: answer.status,
    headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
  });
}
