import * as z from 'zod/mini';
import { getJson, postJson } from '~/lib/json-request';
import { projectPersonSchema, projectRoleSchema, type ProjectRole } from './org-projects.client';

/**
 * Sharing a project as a document is shared: a username or an email address, and Can view or Can edit. Whoever runs
 * the project shares it; someone it is shared with works on it in the project's own Cloudflare account.
 */
const sharingSchema = z.object({
  people: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      username: z.nullable(z.string()),
      image: z.nullable(z.string()),
      role: z.enum(['owner', 'view', 'edit']),
    }),
  ),
  invitations: z.array(
    z.object({ id: z.string(), email: z.string(), role: projectRoleSchema, sentAt: z.number(), expiresAt: z.number() }),
  ),
  team: z.boolean(),
  /** What the last share did: an address invited, or a person (by name) given access at once. */
  done: z.optional(z.union([z.object({ invited: z.string() }), z.object({ shared: z.string() })])),
});

export type ProjectSharing = z.infer<typeof sharingSchema>;

function sharingPath(projectId: string, rest = ''): string {
  return `/api/projects/${encodeURIComponent(projectId)}/sharing${rest}`;
}

export function loadSharing(projectId: string): Promise<ProjectSharing> {
  return getJson(sharingPath(projectId), sharingSchema, 'Sharing could not be loaded. Try again.');
}

export function shareProjectWith(projectId: string, to: string, role: ProjectRole): Promise<ProjectSharing> {
  return postJson(sharingPath(projectId, '/add'), { to, role }, sharingSchema, 'It could not be shared. Try again.');
}

export function setPersonRole(projectId: string, userId: string, role: ProjectRole | null): Promise<ProjectSharing> {
  return postJson(sharingPath(projectId, '/person'), { userId, role }, sharingSchema, 'That could not be changed.');
}

export function setInvitationRole(
  projectId: string,
  invitationId: string,
  role: ProjectRole | null,
): Promise<ProjectSharing> {
  return postJson(
    sharingPath(projectId, '/invitation'),
    { invitationId, role },
    sharingSchema,
    'That invitation could not be changed.',
  );
}

export function resendInvitation(projectId: string, invitationId: string): Promise<ProjectSharing> {
  return postJson(
    sharingPath(projectId, '/invitation'),
    { invitationId, resend: true },
    sharingSchema,
    'The invitation could not be sent again.',
  );
}

const sharedWithMeSchema = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      /** The account it is in, which opening it switches to. */
      connectionId: z.string(),
      name: z.string(),
      role: projectRoleSchema,
      ownerName: z.nullable(z.string()),
      repo: z.nullable(z.string()),
      siteUrl: z.nullish(z.url({ protocol: /^https$/ })),
      siteFrameable: z.nullish(z.boolean()),
      screenshotUrl: z.nullish(z.string()),
      fullName: z.nullish(z.string()),
      visibility: z.nullish(z.enum(['private', 'public'])),
      sharedAt: z.iso.datetime(),
      people: z.catch(z.optional(z.array(projectPersonSchema)), undefined),
    }),
  ),
});

export type SharedWithMe = z.infer<typeof sharedWithMeSchema>;

/** The projects this person was added to in other people's accounts, besides the one they are working in. */
export function loadSharedWithMe(signal?: AbortSignal): Promise<SharedWithMe> {
  return getJson('/api/projects/shared', sharedWithMeSchema, 'Shared projects could not be loaded.', signal);
}

/** What someone may do with a project, in a sentence about them. */
export function roleSentence(name: string, role: ProjectRole): string {
  return role === 'edit'
    ? `${name} can change this project and put changes live.`
    : `${name} can look through this project, its history and its code, but not change it.`;
}
