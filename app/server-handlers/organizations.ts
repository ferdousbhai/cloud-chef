import * as z from 'zod/mini';
import { setSessionContext } from '~/lib/.server/auth';
import { readJsonRequest } from '~/lib/.server/request-guards';
import { signedIn } from './signed-in';
import { isRecentSignIn, reauthenticationRequired } from '~/lib/.server/account-reauthentication';
import { findCloudflareConnectionForOrganization } from '~/lib/.server/cloudflare/cloudflare-connection-repository';
import {
  listOrganizations,
  prepareOrganizationDeletion,
  updateMember,
} from '~/lib/cloudflare/data/organizations.server';
import {
  listAccessibleProjects,
  listGitHubInstallations,
  listScopeProjects,
} from '~/lib/cloudflare/data/org-projects.server';
import { D1CloudflareCredentialVault } from '~/lib/.server/cloudflare/cloudflare-credential-vault';
import { deleteOrganization } from '~/lib/.server/cloudflare/account-deletion';
import { deleteOrganizationAccountRuntime } from '~/lib/.server/cloudflare/account-runtime-cleanup';

/**
 * Spaces: each is one connected Cloudflare account and the people who work in it. Other people come into one by
 * being added to one of its projects (`project-shares.ts`), and an admin may make one of them an admin too. Every
 * handler needs a session and a same-origin request; admin-only ones check the role on each call.
 */
/** Control and formatting characters, newlines among them: never part of a name. */
const CONTROL_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
/** A web address, or anything an email client may turn into a link, inside a name. */
const LINK_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*|\S*@\S+|\S*\w\.[a-z]{2,}\S*/gi;

const contextSchema = z.strictObject({ connectionId: z.string().check(z.minLength(1), z.maxLength(128)) });
const memberSchema = z.strictObject({
  orgId: z.uuid(),
  userId: z.string().check(z.minLength(1), z.maxLength(128)),
  action: z.enum(['pause', 'resume', 'remove', 'make_admin', 'make_member']),
});
const deleteSchema = z.strictObject({ orgId: z.uuid() });

export function listOrganizationsAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const organizations = await listOrganizations(env.DB, session.user.id);
    // With each, the GitHub accounts its App is installed on and its projects: all of them, with who may view or edit each, for an
    // admin; the ones they may view or edit, with their role, for a member.
    const withProjects = await Promise.all(
      organizations.map(async (organization) => {
        const admin = organization.members !== null;
        const connection = await findCloudflareConnectionForOrganization(env.DB, organization.orgId);
        const scope = connection ? { connectionId: connection.id, orgId: organization.orgId } : null;
        const [github, projects] = await Promise.all([
          scope ? listGitHubInstallations(env.DB, scope.connectionId) : [],
          !scope
            ? []
            : admin
              ? listScopeProjects(env.DB, scope)
              : listAccessibleProjects(env.DB, scope.connectionId, session.user.id).then((accessible) =>
                  accessible.map((project) => ({ ...project, access: [] })),
                ),
        ]);
        return {
          ...organization,
          github,
          projects: projects.map(({ id, name, repo, createdFrom, importSource, access }) => ({
            id,
            name,
            repo,
            createdFrom,
            importRepoFullName: importSource?.fullName ?? null,
            access,
          })),
        };
      }),
    );
    return Response.json({ organizations: withProjects }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}

/**
 * An admin pausing, resuming, removing, promoting or demoting a member, or a member leaving. Pausing or removing
 * takes effect at the person's next request.
 */
export function updateMemberAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, memberSchema, 'Choose a member and what to do.');
    if ('response' in body) {
      return body.response;
    }
    const { orgId, userId, action } = body.data;
    await updateMember(env.DB, { orgId, actorId: session.user.id, userId, action });
    return Response.json({ ok: true });
  });
}

async function revokeCloudflareGrant(env: Env, credentialHandle: string): Promise<boolean> {
  return D1CloudflareCredentialVault.fromEnv(env).revokeOAuthCredential(credentialHandle);
}

/**
 * An admin deleting their space, or its only member leaving it. The space's account runtime is deleted from its
 * Cloudflare account first (best-effort) while its authorization still works; then the connection is revoked,
 * CloudChef's grant on the account is revoked with Cloudflare unless another space still builds in that account,
 * and the space's records are deleted.
 */
export function deleteOrganizationAction({
  request,
  env,
  deleteRuntime = deleteOrganizationAccountRuntime,
  revokeGrant = revokeCloudflareGrant,
}: {
  request: Request;
  env: Env;
  deleteRuntime?: typeof deleteOrganizationAccountRuntime;
  revokeGrant?: typeof revokeCloudflareGrant;
}): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    // Irreversible for everyone in it, so only from a fresh sign-in, as erasing an account is.
    if (!isRecentSignIn(session)) {
      return reauthenticationRequired('Sign in again to confirm it is you, then delete it.');
    }
    const body = await readJsonRequest(request, deleteSchema, 'Choose a space.');
    if ('response' in body) {
      return body.response;
    }
    const { orgId } = body.data;
    await prepareOrganizationDeletion(env.DB, { orgId, actorId: session.user.id });
    const runtimeDeleted = await deleteRuntime(env, orgId).then(
      () => true,
      () => {
        console.warn('Unable to delete the account runtime of a deleted space');
        return false;
      },
    );
    const grant = await deleteOrganization(env.DB, orgId, (credentialHandle) => revokeGrant(env, credentialHandle));
    return Response.json({
      deleted: true,
      runtimeDeleted,
      // Whether Cloudflare confirmed CloudChef's access revoked; null when there was none to revoke, or it was
      // kept because another space still builds in the account.
      cloudflareAuthorizationRevoked: grant === 'kept' ? null : grant,
      cloudflareAuthorizationKept: grant === 'kept',
    });
  });
}

/** Switches the session to another Cloudflare account the person may build in. */
export function switchContextAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async () => {
    const body = await readJsonRequest(request, contextSchema, 'Choose an account to build in.');
    if ('response' in body) {
      return body.response;
    }
    if (!(await setSessionContext(env, request, body.data.connectionId))) {
      return Response.json({ error: "You can't build in that account." }, { status: 403 });
    }
    return new Response(null, { status: 204 });
  });
}

/**
 * A project's or a person's name as an email CloudChef sends shows it: one line, no control characters, and no
 * web or email address, since whoever chose the name could otherwise put their own link in an email
 * CloudChef sends.
 */
export function nameForEmail(name: string, fallback: string): string {
  const plain = name.replace(CONTROL_CHARACTERS, ' ').replace(LINK_LIKE, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return /[\p{L}\p{N}]/u.test(plain) ? plain : fallback;
}
