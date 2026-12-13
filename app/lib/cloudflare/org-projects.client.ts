import * as z from 'zod/mini';
import { getJson, postJson, RequestError } from '~/lib/json-request';
import type { SecretFinding } from '~/lib/safety';

export const projectRoleSchema = z.enum(['view', 'edit']);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

const deploymentSchema = z.object({
  id: z.string(),
  state: z.enum(['queued', 'building', 'deploying', 'succeeded', 'failed', 'superseded', 'not_deployable']),
  failureStage: z.nullish(z.enum(['config', 'install', 'build', 'migrations', 'deploy', 'interrupted'])),
  /** CloudChef's own short sentence on why it failed or can't be published. */
  reason: z.nullish(z.string()),
  /** The Worker it went to, and the one its config names when that one was taken and it went to another. */
  workerName: z.nullish(z.string()),
  wantedWorkerName: z.nullish(z.string()),
  /** What a running publish is doing now, and since when. */
  step: z.nullish(z.enum(['preparing', 'installing', 'building', 'migrating', 'publishing'])),
  stepStartedAt: z.nullish(z.number()),
  updatedAt: z.number(),
});

export type ProjectDeployment = z.infer<typeof deploymentSchema>;
export type ProjectDeploymentState = ProjectDeployment['state'];

const projectVisibilitySchema = z.enum(['private', 'public']);
export type ProjectVisibility = z.infer<typeof projectVisibilitySchema>;

/** Someone on a project, as its card shows them: never their email address. */
export const projectPersonSchema = z.object({
  userId: z.string(),
  name: z.string(),
  image: z.nullable(z.string()),
  role: z.enum(['owner', 'view', 'edit']),
});

const teamProjectsSchema = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.nullish(z.string()),
      role: projectRoleSchema,
      /** The project's Artifacts repository; null until imported. */
      repo: z.nullable(z.string()),
      /** The live site's address, once shipped. */
      siteUrl: z.nullish(z.url({ protocol: /^https$/ })),
      siteFrameable: z.nullish(z.boolean()),
      /** Visual cover screenshot or custom upload served from CloudChef media storage. */
      coverUrl: z.nullish(z.string()),
      /** Whether the project is pinned to the top of its creator's profile. */
      pinned: z.catch(z.optional(z.boolean()), undefined),
      /** Total public hearts on this project. */
      likeCount: z.catch(z.optional(z.number()), undefined),
      /** Open comment threads on this project. */
      openThreadCount: z.catch(z.optional(z.number()), undefined),
      /** When it was added to CloudChef. */
      createdAt: z.nullish(z.iso.datetime()),
      /** Its newest publish of main, however it went; null before the first. */
      deployment: z.nullish(deploymentSchema),
      /** Who last changed what it publishes (pushed main) and when; `by` is null for someone no longer on CloudChef. */
      lastChange: z.nullish(z.object({ by: z.nullable(z.string()), at: z.iso.datetime() })),
      /** Its address on CloudChef, `owner/slug`. */
      fullName: z.nullish(z.string()),
      /** Whether anyone can open its page and site, read its code, and copy it. */
      visibility: z.nullish(projectVisibilitySchema),
      /** Whether this person may make it public or private: a personal project's owner, or a team admin. */
      canManage: z.nullish(z.boolean()),
      /** Everyone on it, whoever runs it first. */
      people: z.catch(z.optional(z.array(projectPersonSchema)), undefined),
    }),
  ),
});

export type ProjectPerson = z.infer<typeof projectPersonSchema>;

export type TeamProject = z.infer<typeof teamProjectsSchema>['projects'][number];

/** The projects this person may view or edit in the account they are working in now. */
export async function loadTeamProjects(signal?: AbortSignal): Promise<TeamProject[]> {
  return (await getJson('/api/org-projects', teamProjectsSchema, undefined, signal)).projects;
}

const secretFindingSchema = z.object({
  path: z.string(),
  line: z.nullable(z.int().check(z.positive())),
  kind: z.enum(['secret_file', 'secret_value']),
  label: z.string(),
});

/** Thrown when switching a project from private to public is blocked because secrets were detected in its repository. */
export class VisibilityBlockedError extends RequestError {
  constructor(
    message: string,
    readonly findings: SecretFinding[],
  ) {
    super(message, 409, 'secrets_detected');
    this.name = 'VisibilityBlockedError';
  }
}

/** Makes a project public or private; refuses public when secrets or `.env` files are detected in the repo. */
export async function setProjectVisibility(
  projectId: string,
  visibility: ProjectVisibility,
): Promise<ProjectVisibility> {
  const response = await fetch('/api/projects/visibility', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, visibility }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const blocked = z
      .object({
        error: z.string(),
        code: z.literal('secrets_detected'),
        findings: z.array(secretFindingSchema),
      })
      .safeParse(body);
    if (blocked.success) {
      throw new VisibilityBlockedError(blocked.data.error, blocked.data.findings);
    }
    const failure = z.object({ error: z.optional(z.string()), code: z.optional(z.string()) }).safeParse(body);
    throw new RequestError(
      (failure.success ? failure.data.error : undefined) ?? 'Visibility could not be updated.',
      response.status,
      failure.success ? failure.data.code : undefined,
    );
  }
  return z.object({ visibility: projectVisibilitySchema }).parse(body).visibility;
}

/** Renames a project's address slug (`owner/slug`); old addresses continue to redirect. */
export async function renameProject(projectId: string, name: string): Promise<{ fullName: string }> {
  return postJson(
    '/api/projects/rename',
    { projectId, name },
    z.object({ fullName: z.string() }),
    'The project could not be renamed. Try again.',
  );
}

const copySchema = z.object({ projectId: z.string(), initialId: z.string(), fullName: z.nullable(z.string()) });

/**
 * Copies a project, with its whole history, into the account the person is working in now.
 */
export async function copyProject(projectId: string, name?: string): Promise<z.infer<typeof copySchema>> {
  return postJson('/api/projects/copy', { projectId, name }, copySchema, 'The copy could not be made. Try again.');
}

const deletionResourceSchema = z.object({
  kind: z.enum(['database', 'storage', 'keys', 'queue', 'vectors', 'connection', 'other']),
  id: z.string(),
  name: z.string(),
});
const deletionPreviewSchema = z.object({
  sites: z.array(z.string()),
  workers: z.array(z.string()),
  resources: z.array(deletionResourceSchema),
  kept: z.array(z.extend(deletionResourceSchema, { reason: z.string() })),
  repository: z.nullable(z.string()),
});
export type ProjectDeletionPreview = z.infer<typeof deletionPreviewSchema>;

/** What deleting a project would remove from its Cloudflare account, and what it would keep. */
export async function loadDeletionPreview(projectId: string): Promise<ProjectDeletionPreview> {
  return postJson(
    '/api/projects/delete/preview',
    { projectId },
    deletionPreviewSchema,
    'What it would delete couldn’t be read. Try again.',
  );
}

/** Deletes a project for good: its Workers, the resources only they used, its code and its record. */
export async function deleteProject(projectId: string, confirm: string): Promise<void> {
  await postJson(
    '/api/projects/delete',
    { projectId, confirm },
    z.object({ deleted: z.array(z.string()) }),
    'The project couldn’t be deleted. Try again.',
  );
}
