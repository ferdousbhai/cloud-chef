import * as z from 'zod/mini';
import { getJson, postJson, RequestError } from '~/lib/json-request';

export const HISTORY_PAGE_SIZE = 30;

/** Importing copies the whole history of the source repository, which can take minutes for a large one. */
const IMPORT_TIMEOUT_MS = 35 * 60_000;
/** An upload sends the ZIP, then the account runtime unpacks it and writes the project's first version. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const commitSchema = z.object({
  hash: z.string(),
  message: z.string(),
  author: z.object({ name: z.string(), email: z.string() }),
  committedAt: z.number(),
  parents: z.array(z.string()),
});
export type ProjectCommit = z.infer<typeof commitSchema>;

const treeEntrySchema = z.object({
  path: z.string(),
  mode: z.string(),
  oid: z.string(),
});
export type ProjectTreeEntry = z.infer<typeof treeEntrySchema>;

const treeResponseSchema = z.object({
  commit: z.nullable(commitSchema),
  files: z.array(treeEntrySchema),
});
export type ProjectTree = z.infer<typeof treeResponseSchema>;

const blobResponseSchema = z.object({
  path: z.string(),
  oid: z.string(),
  size: z.number(),
  binary: z.boolean(),
  truncated: z.boolean(),
  content: z.nullable(z.string()),
});
export type ProjectBlob = z.infer<typeof blobResponseSchema>;

const deploymentRunSchema = z.object({
  id: z.string(),
  kind: z.enum(['production', 'preview']),
  branch: z.string(),
  commit: z.string(),
  state: z.enum(['queued', 'building', 'deploying', 'succeeded', 'failed', 'superseded', 'not_deployable']),
  step: z.nullish(z.enum(['preparing', 'installing', 'building', 'migrating', 'publishing'])),
  stepStartedAt: z.nullish(z.number()),
  failureStage: z.nullish(z.enum(['config', 'install', 'build', 'migrations', 'deploy', 'interrupted'])),
  reason: z.nullish(z.string()),
  url: z.nullish(z.string()),
  workerName: z.nullish(z.string()),
  wantedWorkerName: z.nullish(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectDeploymentRun = z.infer<typeof deploymentRunSchema>;

const deploymentsResponseSchema = z.object({
  deployments: z.array(deploymentRunSchema),
  canRetry: z.boolean(),
  canViewLogs: z.optional(z.boolean()),
});
export type ProjectDeploymentsResponse = z.infer<typeof deploymentsResponseSchema>;

const projectSecretsResponseSchema = z.object({
  workerName: z.nullable(z.string()),
  secrets: z.array(z.object({ name: z.string(), type: z.string() })),
});
export type ProjectSecretsResponse = z.infer<typeof projectSecretsResponseSchema>;

const projectDomainsResponseSchema = z.object({
  workerName: z.nullable(z.string()),
  domains: z.array(
    z.object({
      id: z.string(),
      hostname: z.string(),
      zoneId: z.string(),
      zoneName: z.string(),
      environment: z.string(),
    }),
  ),
  zones: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type ProjectDomainsResponse = z.infer<typeof projectDomainsResponseSchema>;

const secretFindingSchema = z.object({
  path: z.string(),
  line: z.nullable(z.int().check(z.positive())),
  kind: z.enum(['secret_file', 'secret_value']),
  label: z.string(),
});

const projectHealthResponseSchema = z.object({
  siteUrl: z.nullable(z.string()),
  siteFrameable: z.nullable(z.boolean()),
  isPublic: z.boolean(),
  workerName: z.nullable(z.string()),
  secretsCount: z.nullable(z.int().check(z.nonnegative())),
  domains: z.array(z.string()),
  safety: z.object({
    status: z.enum(['ok', 'warning', 'incomplete', 'unavailable']),
    findings: z.array(secretFindingSchema),
    skippedFiles: z.optional(z.int().check(z.nonnegative())),
  }),
  runtime: z.object({
    status: z.enum(['ok', 'errors', 'unavailable']),
    errorCount24h: z.int().check(z.nonnegative()),
    recentErrors: z.array(
      z.object({
        timestamp: z.number(),
        statusCode: z.nullable(z.number()),
        outcome: z.nullable(z.string()),
        message: z.string(),
      }),
    ),
  }),
});
export type ProjectHealthResponse = z.infer<typeof projectHealthResponseSchema>;

const branchSchema = z.object({
  name: z.string(),
  commit: z.string(),
});
export type ProjectBranch = z.infer<typeof branchSchema>;

const branchesResponseSchema = z.object({
  defaultBranch: z.string(),
  branches: z.array(branchSchema),
});
export type ProjectBranchesResponse = z.infer<typeof branchesResponseSchema>;

const commitDiffFileSchema = z.object({
  path: z.string(),
  status: z.enum(['added', 'modified', 'removed']),
  before: z.nullable(z.string()),
  after: z.nullable(z.string()),
  binary: z.boolean(),
  truncated: z.boolean(),
});
export type ProjectCommitDiffFile = z.infer<typeof commitDiffFileSchema>;

const commitDiffResponseSchema = z.object({
  commit: commitSchema,
  parent: z.nullable(z.string()),
  totalChanged: z.number(),
  files: z.array(commitDiffFileSchema),
});
export type ProjectCommitDiff = z.infer<typeof commitDiffResponseSchema>;

const createdProjectSchema = z.object({
  projectId: z.string(),
  initialId: z.optional(z.string()),
  fullName: z.nullable(z.string()),
});
export type ProjectCreatedResult = z.infer<typeof createdProjectSchema>;

const retriedSchema = z.object({ deploymentId: z.string() });
const errorBodySchema = z.object({ error: z.optional(z.string()), code: z.optional(z.string()) });

function projectApi(projectId: string, suffix: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/${suffix}`;
}

export async function loadProjectHistory(
  projectId: string,
  offset: number,
  signal?: AbortSignal,
  ref = 'main',
): Promise<ProjectCommit[]> {
  const query = new URLSearchParams({ ref, limit: String(HISTORY_PAGE_SIZE), offset: String(offset) });
  return (
    await getJson(
      `${projectApi(projectId, 'commits')}?${query}`,
      z.object({ commits: z.array(commitSchema) }),
      'History could not be loaded.',
      signal,
    )
  ).commits;
}

/** Lists all branches in the project's repository. */
export async function loadProjectBranches(projectId: string, signal?: AbortSignal): Promise<ProjectBranchesResponse> {
  return getJson(projectApi(projectId, 'branches'), branchesResponseSchema, 'Branches could not be loaded.', signal);
}

/** Reads changed files and bounded text snapshots for one saved version. */
export async function loadProjectCommitDiff(
  projectId: string,
  commit: string,
  signal?: AbortSignal,
): Promise<ProjectCommitDiff> {
  const query = new URLSearchParams({ commit });
  return getJson(
    `${projectApi(projectId, 'commit-diff')}?${query}`,
    commitDiffResponseSchema,
    'Changes for that version could not be loaded.',
    signal,
  );
}

/** Updates a project's short description (owner/admin only). */
export async function setProjectDescription(projectId: string, description: string): Promise<string | null> {
  return (
    await postJson(
      projectApi(projectId, 'description'),
      { description },
      z.object({ description: z.nullable(z.string()) }),
      'The description could not be saved.',
    )
  ).description;
}

/** Creates an empty project in the active Cloudflare account directly from the browser. */
export async function createProject(args: { name: string; description?: string }): Promise<ProjectCreatedResult> {
  const response = await fetch('/api/projects/create', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  return parseProjectCreatedResponse(response, 'The project could not be created. Try again.');
}

/** Reads the project's file tree at `ref` (defaults to `main`) from its account runtime. */
export async function loadProjectTree(projectId: string, ref = 'main', signal?: AbortSignal): Promise<ProjectTree> {
  const query = new URLSearchParams({ ref });
  return getJson(`${projectApi(projectId, 'tree')}?${query}`, treeResponseSchema, 'Files could not be loaded.', signal);
}

/** Reads one file's contents at `ref` (defaults to `main`) from its account runtime. */
export async function loadProjectBlob(
  projectId: string,
  path: string,
  ref = 'main',
  signal?: AbortSignal,
): Promise<ProjectBlob> {
  const query = new URLSearchParams({ ref, path });
  return getJson(
    `${projectApi(projectId, 'blob')}?${query}`,
    blobResponseSchema,
    'That file could not be loaded.',
    signal,
  );
}

/** Lists recent production and branch preview deployments for the project. */
export async function loadProjectDeployments(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectDeploymentsResponse> {
  return getJson(
    projectApi(projectId, 'deployments'),
    deploymentsResponseSchema,
    'Deployments could not be loaded.',
    signal,
  );
}

const tabBuildSchema = z.object({
  build: z.nullable(z.object({ deploymentId: z.string(), commit: z.string(), outputDir: z.nullable(z.string()) })),
});
export type TabBuild = NonNullable<z.infer<typeof tabBuildSchema>['build']>;

/** Asks whether the project has a build for this tab to do, which also says the tab is there. */
export async function askForTabBuild(projectId: string, tab: string): Promise<TabBuild | null> {
  const path = `${projectApi(projectId, 'tab-build')}?${new URLSearchParams({ tab })}`;
  return (await postJson(path, {}, tabBuildSchema)).build;
}

/** Sends what this tab made of a build: the site as a ZIP, or only the log of why there is none. */
export async function sendTabBuild(
  projectId: string,
  tab: string,
  deployment: string,
  { log, site }: { log: string; site: ArrayBuffer | null },
): Promise<void> {
  const body = new FormData();
  body.set('log', log);
  if (site) {
    body.set('site', new Blob([site], { type: 'application/zip' }));
  }
  const path = `${projectApi(projectId, 'tab-build')}?${new URLSearchParams({ tab, deployment })}`;
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', body });
  if (!response.ok) {
    throw new RequestError('The built site could not be sent.', response.status);
  }
}

/** A project's files at one commit, as a ZIP. */
export async function loadProjectArchive(projectId: string, ref: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const path = `${projectApi(projectId, 'archive')}?${new URLSearchParams({ ref })}`;
  const response = await fetch(path, { credentials: 'same-origin', signal });
  if (!response.ok) {
    throw new RequestError('The project could not be downloaded.', response.status);
  }
  return response.arrayBuffer();
}

/** Lists Worker secret names (never values) from the owner's Cloudflare account. */
export async function loadProjectSecrets(projectId: string, signal?: AbortSignal): Promise<ProjectSecretsResponse> {
  return getJson(
    projectApi(projectId, 'secrets'),
    projectSecretsResponseSchema,
    'Secrets could not be loaded.',
    signal,
  );
}

/** Sets or updates one Worker secret directly in the owner's Cloudflare account. */
export async function setProjectSecret(projectId: string, name: string, value: string): Promise<void> {
  await postJson(
    projectApi(projectId, 'secrets/set'),
    { name, value },
    z.object({ ok: z.literal(true) }),
    'The secret could not be saved.',
  );
}

/** Deletes one Worker secret directly in the owner's Cloudflare account. */
export async function deleteProjectSecret(projectId: string, name: string): Promise<void> {
  await postJson(
    projectApi(projectId, 'secrets/delete'),
    { name },
    z.object({ ok: z.literal(true) }),
    'The secret could not be deleted.',
  );
}

/** Lists attached Workers Custom Domains and active account zones. */
export async function loadProjectDomains(projectId: string, signal?: AbortSignal): Promise<ProjectDomainsResponse> {
  return getJson(
    projectApi(projectId, 'domains'),
    projectDomainsResponseSchema,
    'Custom domains could not be loaded.',
    signal,
  );
}

/** Attaches a custom domain hostname (from an active zone in the account) to the project's Worker. */
export async function addProjectDomain(projectId: string, hostname: string): Promise<void> {
  await postJson(
    projectApi(projectId, 'domains/add'),
    { hostname },
    z.object({ domain: z.object({ id: z.string(), hostname: z.string() }) }),
    'The custom domain could not be attached.',
  );
}

/** Detaches a custom domain from the project's Worker. */
export async function deleteProjectDomain(projectId: string, domainId: string): Promise<void> {
  await postJson(
    projectApi(projectId, 'domains/delete'),
    { domainId },
    z.object({ ok: z.literal(true) }),
    'The custom domain could not be removed.',
  );
}

/** Reads the plain-English Safety & Health summary for a project (secrets scan, live runtime errors, domains). */
export async function loadProjectHealth(projectId: string, signal?: AbortSignal): Promise<ProjectHealthResponse> {
  return getJson(
    projectApi(projectId, 'health'),
    projectHealthResponseSchema,
    'App health could not be loaded.',
    signal,
  );
}

/** Restores `main` to a previous commit snapshot as a new forward commit and triggers a live publish. */
export async function restoreProjectVersion(
  projectId: string,
  commit: string,
): Promise<{ oldCommit: string; newCommit: string; sourceCommit: string }> {
  return postJson(
    projectApi(projectId, 'restore'),
    { commit },
    z.object({ oldCommit: z.string(), newCommit: z.string(), sourceCommit: z.string() }),
    'That version could not be restored. Try again.',
  );
}

export async function importProject(args: { url: string; name?: string }): Promise<ProjectCreatedResult> {
  const response = await fetch('/api/projects/import', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
  });
  return parseProjectCreatedResponse(response, 'The repository could not be imported. Try again.');
}

/** Makes a new project from a ZIP of its code: the account runtime unpacks it into the project's first version. */
export async function uploadProject(file: Blob, name: string): Promise<ProjectCreatedResult> {
  const response = await fetch(`/api/projects/upload?${new URLSearchParams({ name })}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/zip' },
    body: file,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  return parseProjectCreatedResponse(response, 'The ZIP could not be uploaded. Try again.');
}

async function parseProjectCreatedResponse(response: Response, fallback: string): Promise<ProjectCreatedResult> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(body);
    throw new RequestError(
      (failure.success ? failure.data.error : undefined) ?? fallback,
      response.status,
      failure.success ? failure.data.code : undefined,
    );
  }
  return createdProjectSchema.parse(body);
}

/** Publishes a project again after its publish `deploymentId` failed. Answers the new publish's id. */
export async function retryProjectDeploy(
  projectId: string,
  deploymentId: string,
  options: { toWantedWorker?: true } = {},
): Promise<string> {
  return (
    await postJson(
      projectApi(projectId, 'deploy-retry'),
      { deploymentId, ...options },
      retriedSchema,
      'It could not be published again. Try again.',
    )
  ).deploymentId;
}

/** The last part of what happened while a project's publish ran, as plain text. */
export async function loadProjectDeployLog(
  projectId: string,
  deploymentId: string,
  signal?: AbortSignal,
): Promise<string> {
  const query = new URLSearchParams({ deployment: deploymentId });
  const response = await fetch(`${projectApi(projectId, 'deploy-log')}?${query}`, {
    credentials: 'same-origin',
    signal,
  });
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(await response.json().catch(() => null));
    throw new RequestError(
      (failure.success ? failure.data.error : undefined) ?? 'What happened could not be loaded. Try again.',
      response.status,
      failure.success ? failure.data.code : undefined,
    );
  }
  return response.text();
}

/** Whether a version of main is live now, was live before a newer one, is on its way, or didn't go live. */
const publishStateSchema = z.enum(['live', 'published', 'publishing', 'failed']);
export type PublishState = z.infer<typeof publishStateSchema>;

const mainChangesSchema = z.object({
  changes: z.array(
    z.object({
      kind: z.enum(['push', 'rewrite']),
      by: z.nullable(z.object({ id: z.string(), name: z.string() })),
      oldCommit: z.nullable(z.string()),
      newCommit: z.string(),
      at: z.number(),
    }),
  ),
  publishes: z.catch(z.record(z.string(), publishStateSchema), {}),
});

/** Who published each version of main, and when, by commit, with what became of each where known. */
export type MainPublishes = {
  by: Map<string, { name: string | null; at: number; oldCommit: string | null }>;
  states: Map<string, PublishState>;
};

export async function loadMainPublishes(projectId: string, signal?: AbortSignal): Promise<MainPublishes> {
  try {
    const answer = await getJson(
      `${projectApi(projectId, 'main-changes')}?limit=100`,
      mainChangesSchema,
      undefined,
      signal,
    );
    const by: MainPublishes['by'] = new Map();
    for (const change of answer.changes) {
      if (!by.has(change.newCommit)) {
        by.set(change.newCommit, { name: change.by?.name ?? null, at: change.at, oldCommit: change.oldCommit });
      }
    }
    return { by, states: new Map(Object.entries(answer.publishes)) };
  } catch (error) {
    if (error instanceof RequestError && error.status === 404) {
      return { by: new Map(), states: new Map() };
    }
    throw error;
  }
}

export function carriedVersions(
  hashes: readonly string[],
  publishes: MainPublishes,
): Map<string, 'live' | 'published'> {
  const carried = new Map<string, 'live' | 'published'>();
  let push: { oldCommit: string | null; wentLive: boolean } | null = null;
  for (const hash of hashes) {
    const pushed = publishes.by.get(hash);
    if (pushed) {
      const state = publishes.states.get(hash);
      push = { oldCommit: pushed.oldCommit, wentLive: state === 'live' || state === 'published' };
      continue;
    }
    if (push && hash === push.oldCommit) {
      push = null;
    }
    if (push) {
      carried.set(hash, push.wentLive ? 'live' : 'published');
    }
  }
  return carried;
}

/** The first line of a commit message, which is its title. */
export function commitTitle(message: string): string {
  return message.split('\n', 1)[0]?.trim() || 'No message';
}

export function shortCommit(hash: string): string {
  return hash.slice(0, 7);
}

/**
 * Downloads the project's files at `commit` (the newest commit on `main` when omitted) as a ZIP built
 * from the project's repository by its account runtime.
 */
export async function downloadProjectArchive(projectId: string, fallbackName: string, commit?: string): Promise<void> {
  const query = commit ? `?${new URLSearchParams({ ref: commit })}` : '';
  const response = await fetch(`${projectApi(projectId, 'archive')}${query}`, { credentials: 'same-origin' });
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(await response.json().catch(() => null));
    throw new RequestError(
      (failure.success ? failure.data.error : undefined) ?? 'The ZIP could not be downloaded. Try again.',
      response.status,
      failure.success ? failure.data.code : undefined,
    );
  }
  const archive = await response.blob();
  const name =
    attachmentName(response.headers.get('Content-Disposition')) ??
    `${fallbackName}${commit ? `-${shortCommit(commit)}` : ''}.zip`;
  const url = URL.createObjectURL(archive);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function attachmentName(disposition: string | null): string | null {
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? null;
}

/** Navigates to the project's page (`/<owner>/<slug>`) when named, or home otherwise. */
export function openProjectPage(fullName: string | null | undefined): void {
  window.location.assign(fullName ? `/${fullName}` : '/');
}

const coverResponseSchema = z.object({ coverUrl: z.string() });
const pinResponseSchema = z.object({ pinned: z.boolean() });

/** Captures a fresh live screenshot of the project's deployed site and stores it as its cover. */
export async function captureProjectCover(projectId: string): Promise<string> {
  const result = await postJson(
    projectApi(projectId, 'cover'),
    { mode: 'capture' },
    coverResponseSchema,
    'Could not capture a live screenshot right now.',
  );
  return result.coverUrl;
}

/** Uploads a custom PNG, JPEG, or WebP image (up to 4 MB) as the project's cover. */
export async function uploadProjectCoverImage(projectId: string, file: File): Promise<string> {
  const response = await fetch(projectApi(projectId, 'cover'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(payload);
    throw new RequestError(
      (failure.success ? failure.data.error : undefined) ?? 'Could not upload that cover image.',
      response.status,
      failure.success ? failure.data.code : undefined,
    );
  }
  const parsed = coverResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new RequestError('Could not upload that cover image.', 502);
  }
  return parsed.data.coverUrl;
}

/** Pins or unpins a project to the top of its creator's profile. */
export async function setProjectPinned(projectId: string, pinned: boolean): Promise<boolean> {
  const result = await postJson(
    projectApi(projectId, 'pin'),
    { pinned },
    pinResponseSchema,
    'Could not update pin status.',
  );
  return result.pinned;
}
