import { ensureManagedUserSpace } from '~/lib/.server/hosting';
import { bytesToBase64Url, sha256Hex } from '~/lib/hex-digest';
import { IdentityConflictError } from '~/lib/.server/identity-conflict-error';
import { hostCookieName, readCookie, serializeCookie } from '~/lib/.server/request-guards';
import type { OrganizationRole, WorkspaceContextOption } from '~/lib/cloudflare/data/organization-access.server';
import { suggestedUsername, usernameProblem } from '~/lib/usernames';

const SESSION_COOKIE_BASE = 'gb_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export type CloudflareAuthUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
};

/**
 * The space a session builds in: the person's own managed personal space, or a shared space they belong to.
 */
export type WorkspaceContext = WorkspaceContextOption;

export type CloudflareAuthSession = {
  session: {
    id: string;
    userId: string;
    expiresAt: number;
    createdAt: number;
  };
  /** With their username (`<username>/<project>` addresses), null until they choose one. */
  user: CloudflareAuthUser & { username: string | null };
  context: WorkspaceContext | null;
  /** Every space this person can work in, `context` among them. */
  contexts: WorkspaceContext[];
};

type SessionContextJson = {
  connectionId: string;
  accountName: string | null;
  orgId: string;
  orgName: string;
  role: OrganizationRole;
  solo: number;
  personal: number;
};

type SessionRow = {
  session_id: string;
  user_id: string;
  expires_at: number;
  created_at: number;
  name: string;
  email: string;
  image: string | null;
  username: string | null;
  context_connection_id: string | null;
  contexts_json: string | null;
};

async function readSessionRow(db: D1Database, tokenHash: string, now: number): Promise<SessionRow | null> {
  return db
    .prepare(
      `SELECT auth.id AS session_id, auth.user_id, auth.expires_at, auth.created_at, auth.context_connection_id,
              users.name, users.email, users.image, users.username,
              (SELECT json_group_array(json_object(
                 'connectionId', connections.id,
                 'accountName', connections.account_name,
                 'orgId', organizations.id,
                 'orgName', organizations.name,
                 'role', members.role,
                 'solo', (SELECT COUNT(*) FROM organization_members AS people WHERE people.org_id = organizations.id) = 1,
                 'personal', organizations.personal_user_id IS auth.user_id
               ))
               FROM organization_members AS members
               JOIN organizations ON organizations.id = members.org_id
               JOIN cloudflare_connections AS connections
                 ON connections.org_id = members.org_id AND connections.status = 'active'
               WHERE members.user_id = auth.user_id AND members.paused_at IS NULL) AS contexts_json
       FROM cloudflare_auth_sessions AS auth
       JOIN "user" AS users ON users.id = auth.user_id
       WHERE auth.token_hash = ?1 AND auth.expires_at > ?2`,
    )
    .bind(tokenHash, now)
    .first<SessionRow>();
}

function parseContexts(contextsJson: string | null): WorkspaceContext[] {
  // SAFETY: `contexts_json` is produced by the `json_group_array(json_object(...))` subquery above.
  const rawContexts: SessionContextJson[] = contextsJson ? (JSON.parse(contextsJson) as SessionContextJson[]) : [];
  return rawContexts
    .map((option) => ({
      connectionId: option.connectionId,
      accountName: option.accountName,
      orgId: option.orgId,
      orgName: option.orgName,
      role: option.role,
      solo: option.solo === 1,
      personal: option.personal === 1,
    }))
    .sort(
      (a, b) =>
        Number(b.personal) - Number(a.personal) ||
        (a.orgName < b.orgName ? -1 : a.orgName > b.orgName ? 1 : 0) ||
        (a.orgId < b.orgId ? -1 : a.orgId > b.orgId ? 1 : 0),
    );
}

/** Fast cookie-presence check (zero D1 calls) used to hint client session hydration on public SSR pages. */
export function hasAuthSessionCookie(request: Request): boolean {
  return readCookie(request, hostCookieName(SESSION_COOKIE_BASE, request)) !== null;
}

/** Lightweight session user-id lookup (no space provisioning side effects) for optional telemetry attribution. */
export async function getSessionUserId(env: Env, request: Request): Promise<string | null> {
  const token = readCookie(request, hostCookieName(SESSION_COOKIE_BASE, request));
  if (!token) {
    return null;
  }
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT user_id FROM cloudflare_auth_sessions WHERE token_hash = ?1 AND expires_at > ?2',
  )
    .bind(tokenHash, Date.now())
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

export async function getAuthSession(env: Env, request: Request): Promise<CloudflareAuthSession | null> {
  const token = readCookie(request, hostCookieName(SESSION_COOKIE_BASE, request));
  if (!token) {
    return null;
  }
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  let row = await readSessionRow(env.DB, tokenHash, now);
  if (!row) {
    return null;
  }
  let contexts = parseContexts(row.contexts_json);
  if (!contexts.some((option) => option.personal)) {
    const ensured = await ensureManagedUserSpace(env.DB, env, row.user_id).catch(() => null);
    if (ensured) {
      const refreshed = await readSessionRow(env.DB, tokenHash, now);
      if (refreshed) {
        row = refreshed;
        contexts = parseContexts(row.contexts_json);
      }
    }
  }
  return {
    session: { id: row.session_id, userId: row.user_id, expiresAt: row.expires_at, createdAt: row.created_at },
    user: { id: row.user_id, name: row.name, email: row.email, image: row.image, username: row.username },
    // Prefer the person's active chosen context, falling back to their personal space first.
    context: contexts.find((option) => option.connectionId === row.context_connection_id) ?? contexts.at(0) ?? null,
    contexts,
  };
}

/**
 * Switches the session to another space this person may build in. False, and nothing changed, when
 * the session is gone or the space isn't one of theirs.
 */
export async function setSessionContext(env: Env, request: Request, connectionId: string): Promise<boolean> {
  const session = await getAuthSession(env, request);
  if (!session?.contexts.some((option) => option.connectionId === connectionId)) {
    return false;
  }
  await env.DB.prepare('UPDATE cloudflare_auth_sessions SET context_connection_id = ?, updated_at = ? WHERE id = ?')
    .bind(connectionId, Date.now(), session.session.id)
    .run();
  return true;
}

/** Starts a session for `userId`: the new session's id, and the cookie that carries it. */
export async function createAuthSession(
  env: Env,
  userId: string,
  request: Request,
): Promise<{ id: string; cookie: string }> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const token = randomToken();
  await env.DB.prepare(
    `INSERT INTO cloudflare_auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, await sha256Hex(token), now + SESSION_MAX_AGE_SECONDS * 1_000, now, now)
    .run();
  return { id, cookie: serializeSessionCookie(token, SESSION_MAX_AGE_SECONDS, request) };
}

export async function deleteAuthSession(env: Env, request: Request): Promise<void> {
  const token = readCookie(request, hostCookieName(SESSION_COOKIE_BASE, request));
  if (!token) {
    return;
  }
  await env.DB.prepare('DELETE FROM cloudflare_auth_sessions WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .run();
}

export function clearAuthSessionCookie(request: Request): string {
  return serializeSessionCookie('', 0, request);
}

/**
 * Finds or creates the CloudChef user for a verified Google OAuth identity.
 * Matches by Google subject first (surviving email changes at Google), then by verified email so existing
 * accounts link seamlessly on their first Google sign-in.
 */
export async function upsertVerifiedEmailUser(
  db: D1Database,
  identity: { email: string; name?: string | null; image?: string | null; googleSubject?: string | null },
): Promise<CloudflareAuthUser & { created?: true }> {
  const now = Date.now();
  const email = normalizeEmail(identity.email);
  const googleSubject = identity.googleSubject ?? null;
  if (googleSubject) {
    const byGoogle = await db
      .prepare('SELECT id, name, email, image, username FROM "user" WHERE google_subject = ?')
      .bind(googleSubject)
      .first<CloudflareAuthUser & { username: string | null }>();
    if (byGoogle) {
      const nextName = identity.name?.trim() || byGoogle.name;
      const nextImage = identity.image ?? byGoogle.image;
      if (nextName !== byGoogle.name || nextImage !== byGoogle.image) {
        await db
          .prepare('UPDATE "user" SET name = ?, image = ?, updatedAt = ? WHERE id = ?')
          .bind(nextName, nextImage, now, byGoogle.id)
          .run();
      }
      if (!byGoogle.username) {
        await assignMissingUsername(db, byGoogle.id, { email: byGoogle.email, name: nextName });
      }
      return { id: byGoogle.id, name: nextName, email: byGoogle.email, image: nextImage };
    }
  }
  const byEmail = await db
    .prepare('SELECT id, name, email, image, google_subject, username FROM "user" WHERE email = ? COLLATE NOCASE')
    .bind(email)
    .first<CloudflareAuthUser & { google_subject: string | null; username: string | null }>();
  if (byEmail) {
    if (googleSubject && byEmail.google_subject !== null && byEmail.google_subject !== googleSubject) {
      throw new IdentityConflictError('This email is already linked to a different Google account.');
    }
    const nextName = byEmail.name || identity.name?.trim() || identity.email.trim().split('@')[0];
    const nextImage = identity.image ?? byEmail.image;
    await db
      .prepare(
        `UPDATE "user" SET emailVerified = 1, email_proven_at = ?, google_subject = COALESCE(google_subject, ?),
           name = ?, image = ?, updatedAt = ?
         WHERE id = ?`,
      )
      .bind(now, googleSubject, nextName, nextImage, now, byEmail.id)
      .run();
    if (!byEmail.username) {
      await assignMissingUsername(db, byEmail.id, { email: byEmail.email, name: nextName });
    }
    return { id: byEmail.id, name: nextName, email: byEmail.email, image: nextImage };
  }
  const id = crypto.randomUUID();
  const name = identity.name?.trim() || identity.email.trim().split('@')[0];
  const image = identity.image ?? null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const username = await pickAvailableUsername(db, { email, name }, attempt > 0);
    try {
      await db
        .prepare(
          `INSERT INTO "user" (id, name, email, emailVerified, image, username, createdAt, updatedAt, google_subject, email_proven_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, name, email, image, username, now, now, googleSubject, now)
        .run();
      return { id, name, email, image, created: true };
    } catch (error) {
      const raced = await db
        .prepare('SELECT id, name, email, image FROM "user" WHERE email = ? COLLATE NOCASE')
        .bind(email)
        .first<CloudflareAuthUser>();
      if (raced) {
        return raced;
      }
      if (!String(error).includes('UNIQUE') || attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error('Unable to create user account.');
}

async function assignMissingUsername(
  db: D1Database,
  userId: string,
  identity: { email: string; name: string },
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const username = await pickAvailableUsername(db, identity, attempt > 0);
    try {
      await db.prepare('UPDATE "user" SET username = ? WHERE id = ? AND username IS NULL').bind(username, userId).run();
      return;
    } catch (error) {
      if (!String(error).includes('UNIQUE')) {
        return;
      }
    }
  }
}

async function pickAvailableUsername(
  db: D1Database,
  identity: { email: string; name?: string | null },
  forceSuffix = false,
): Promise<string> {
  const candidates = [suggestedUsername(identity.email), suggestedUsername(identity.name ?? ''), 'maker'];
  const validBase = candidates.find((candidate) => candidate && usernameProblem(candidate) === null) ?? 'maker';
  const base = validBase.slice(0, 32).replace(/-+$/, '') || 'maker';

  if (!forceSuffix) {
    const taken = await db.prepare('SELECT 1 FROM "user" WHERE username = ?').bind(validBase).first();
    if (!taken) {
      return validBase;
    }
    for (let suffix = 2; suffix <= 9; suffix++) {
      const numbered = `${base}-${suffix}`;
      if (usernameProblem(numbered) === null) {
        const exists = await db.prepare('SELECT 1 FROM "user" WHERE username = ?').bind(numbered).first();
        if (!exists) {
          return numbered;
        }
      }
    }
  }
  const randomSuffix = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(4)))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 6)
    .padEnd(4, '0');
  return `${base}-${randomSuffix}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function serializeSessionCookie(token: string, maxAge: number, request: Request): string {
  return serializeCookie({
    name: hostCookieName(SESSION_COOKIE_BASE, request),
    value: token,
    path: '/',
    maxAge,
    request,
  });
}

function randomToken(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
