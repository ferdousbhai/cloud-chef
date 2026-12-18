import * as z from 'zod/mini';
import { constantTimeEqual } from '~/lib/constant-time-equal';
import { bytesToBase64Url, sha256Hex } from '~/lib/hex-digest';
import {
  createCommandLineToken,
  rotateCommandLineToken,
  TooManyCommandLineTokensError,
} from './command-line-tokens.server';

const AUTH_CODE_LIFETIME_MS = 5 * 60 * 1_000;
const MCP_ACCESS_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000;
const MCP_REFRESH_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60 * 1_000;
const REFRESH_TOKEN_PREFIX = 'gbr_';
const CLIENT_SECRET_PREFIX = 'gb_mcps_';
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const ALLOWED_APP_SCHEMES = new Set([
  'antigravity:',
  'claude:',
  'codex:',
  'cursor:',
  'gemini:',
  'mcp:',
  'vscode:',
  'vscode-insiders:',
  'windsurf:',
  'zed:',
]);

const redirectUrisJsonSchema = z.array(z.string());

export type McpOAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  clientSecretHash: string | null;
  createdAt: number;
};

type McpOAuthCodeRecord = {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
  scope: string;
  expiresAt: number;
};

type ClientRow = {
  client_id: string;
  client_name: string;
  redirect_uris: string;
  token_endpoint_auth_method: string;
  client_secret_hash: string | null;
  created_at: number;
};

type CodeRow = {
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  resource: string | null;
  scope: string;
  expires_at: number;
};

type RefreshTokenRow = {
  command_line_token_id: string;
  client_id: string;
  user_id: string;
  scope: string;
  expires_at: number;
};

/** Validates a redirect URI per OAuth 2.1: HTTPS, loopback HTTP, browser extensions, or safe app custom schemes. */
export function isAllowedMcpRedirectUri(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2_048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.hash) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  if (parsed.protocol === 'http:') {
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  }
  if (parsed.protocol === 'chrome-extension:') {
    return parsed.hostname.length > 0;
  }
  return ALLOWED_APP_SCHEMES.has(parsed.protocol);
}

/** Validates an S256 PKCE code_challenge string. */
export function isValidPkceChallenge(challenge: string): boolean {
  return PKCE_CHALLENGE_PATTERN.test(challenge);
}

/** Verifies an OAuth 2.1 PKCE S256 code_verifier against the stored code_challenge using constant-time comparison. */
export async function verifyPkceS256(codeVerifier: string, codeChallenge: string): Promise<boolean> {
  if (!PKCE_VERIFIER_PATTERN.test(codeVerifier) || !PKCE_CHALLENGE_PATTERN.test(codeChallenge)) {
    return false;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const computed = bytesToBase64Url(new Uint8Array(digest));
  return constantTimeEqual(computed, codeChallenge);
}

function normalizeAuthMethod(raw?: string): McpOAuthClient['tokenEndpointAuthMethod'] {
  if (raw === 'client_secret_post' || raw === 'client_secret_basic') {
    return raw;
  }
  return 'none';
}

/** Verifies an OAuth client's secret when the client registered as confidential (`client_secret_post`/`basic`). */
export async function verifyMcpClientSecret(
  client: Pick<McpOAuthClient, 'clientSecretHash'>,
  providedSecret: string | null | undefined,
): Promise<boolean> {
  if (!client.clientSecretHash) {
    return true;
  }
  if (!providedSecret) {
    return false;
  }
  const digest = await sha256Hex(providedSecret);
  return constantTimeEqual(digest, client.clientSecretHash);
}

/** Registers a dynamic MCP OAuth client (RFC 7591), issuing a hashed client_secret for confidential clients. */
export async function registerMcpOAuthClient(
  db: D1Database,
  input: { clientName: string; redirectUris: string[]; tokenEndpointAuthMethod?: string },
): Promise<{ client: McpOAuthClient; clientSecret: string | null }> {
  const clientId = `gb_mcp_${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)))}`;
  const clientName = input.clientName.trim().slice(0, 80) || 'MCP client';
  const authMethod = normalizeAuthMethod(input.tokenEndpointAuthMethod);
  const clientSecret =
    authMethod === 'none'
      ? null
      : `${CLIENT_SECRET_PREFIX}${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)))}`;
  const clientSecretHash = clientSecret ? await sha256Hex(clientSecret) : null;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO mcp_oauth_clients
         (client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(clientId, clientName, JSON.stringify(input.redirectUris), authMethod, clientSecretHash, now)
    .run();
  return {
    client: {
      clientId,
      clientName,
      redirectUris: input.redirectUris,
      tokenEndpointAuthMethod: authMethod,
      clientSecretHash,
      createdAt: now,
    },
    clientSecret,
  };
}

/** Caches a verified URL-based Client ID Metadata Document (MCP CIMD) in D1 so authorization codes reference it cleanly. */
export async function upsertMcpOAuthClient(
  db: D1Database,
  input: { clientId: string; clientName: string; redirectUris: string[] },
): Promise<McpOAuthClient> {
  const clientName = input.clientName.trim().slice(0, 80) || 'MCP client';
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method, created_at)
       VALUES (?, ?, ?, 'none', ?)
       ON CONFLICT(client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris = excluded.redirect_uris`,
    )
    .bind(input.clientId, clientName, JSON.stringify(input.redirectUris), now)
    .run();
  return {
    clientId: input.clientId,
    clientName,
    redirectUris: input.redirectUris,
    tokenEndpointAuthMethod: 'none',
    clientSecretHash: null,
    createdAt: now,
  };
}

/** Looks up a registered MCP OAuth client by id. */
export async function findMcpOAuthClient(db: D1Database, clientId: string): Promise<McpOAuthClient | null> {
  const row = await db
    .prepare(
      `SELECT client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash, created_at
       FROM mcp_oauth_clients WHERE client_id = ?`,
    )
    .bind(clientId)
    .first<ClientRow>();
  if (!row) {
    return null;
  }
  let redirectUris: string[] = [];
  try {
    redirectUris = redirectUrisJsonSchema.parse(JSON.parse(row.redirect_uris));
  } catch {
    return null;
  }
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    redirectUris,
    tokenEndpointAuthMethod: normalizeAuthMethod(row.token_endpoint_auth_method),
    clientSecretHash: row.client_secret_hash ?? null,
    createdAt: row.created_at,
  };
}

/** Issues a single-use, 5-minute OAuth 2.1 authorization code bound to client, user, redirect URI, and PKCE challenge. */
export async function createMcpOAuthCode(
  db: D1Database,
  input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    resource: string | null;
    scope: string;
  },
): Promise<string> {
  const now = Date.now();
  // Clean up expired authorization codes opportunistically.
  await db.prepare('DELETE FROM mcp_oauth_codes WHERE expires_at <= ?').bind(now).run();
  const rawCode = `gbc_${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const codeHash = await sha256Hex(rawCode);
  await db
    .prepare(
      `INSERT INTO mcp_oauth_codes
         (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      codeHash,
      input.clientId,
      input.userId,
      input.redirectUri,
      input.codeChallenge,
      input.resource,
      input.scope,
      now + AUTH_CODE_LIFETIME_MS,
      now,
    )
    .run();
  return rawCode;
}

/** Atomically reads and deletes an authorization code so it can never be replayed. */
export async function consumeMcpOAuthCode(db: D1Database, rawCode: string): Promise<McpOAuthCodeRecord | null> {
  const codeHash = await sha256Hex(rawCode);
  const now = Date.now();
  const row = await db
    .prepare(
      `DELETE FROM mcp_oauth_codes
       WHERE code_hash = ? AND expires_at > ?
       RETURNING client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at`,
    )
    .bind(codeHash, now)
    .first<CodeRow>();
  if (!row) {
    return null;
  }
  return {
    clientId: row.client_id,
    userId: row.user_id,
    redirectUri: row.redirect_uri,
    codeChallenge: row.code_challenge,
    resource: row.resource,
    scope: row.scope,
    expiresAt: row.expires_at,
  };
}

async function createMcpCommandLineToken(
  db: D1Database,
  userId: string,
  clientName: string,
): Promise<{ id: string; token: string; expiresAt: number }> {
  const safeName = clientName.trim().slice(0, 48) || 'MCP client';
  const label = `${safeName} (MCP)`;
  try {
    const created = await createCommandLineToken(db, userId, label, MCP_ACCESS_TOKEN_LIFETIME_MS);
    return { id: created.record.id, token: created.token, expiresAt: created.record.expiresAt };
  } catch (error) {
    if (!(error instanceof TooManyCommandLineTokensError)) {
      throw error;
    }
    // Replace the oldest MCP token with the same client label (or oldest MCP token overall) so re-connecting works.
    const existing =
      (await db
        .prepare(`SELECT id FROM command_line_tokens WHERE user_id = ? AND label = ? ORDER BY created_at ASC LIMIT 1`)
        .bind(userId, label)
        .first<{ id: string }>()) ??
      (await db
        .prepare(
          `SELECT id FROM command_line_tokens WHERE user_id = ? AND label LIKE '% (MCP)' ORDER BY created_at ASC LIMIT 1`,
        )
        .bind(userId)
        .first<{ id: string }>());
    if (!existing) {
      throw error;
    }
    await db.prepare('DELETE FROM command_line_tokens WHERE id = ? AND user_id = ?').bind(existing.id, userId).run();
    const created = await createCommandLineToken(db, userId, label, MCP_ACCESS_TOKEN_LIFETIME_MS);
    return { id: created.record.id, token: created.token, expiresAt: created.record.expiresAt };
  }
}

async function storeRefreshToken(
  db: D1Database,
  input: { commandLineTokenId: string; clientId: string; userId: string; scope: string },
): Promise<string> {
  const now = Date.now();
  const rawRefresh = `${REFRESH_TOKEN_PREFIX}${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
  await db
    .prepare(
      `INSERT INTO mcp_oauth_refresh_tokens
         (token_hash, command_line_token_id, client_id, user_id, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await sha256Hex(rawRefresh),
      input.commandLineTokenId,
      input.clientId,
      input.userId,
      input.scope,
      now + MCP_REFRESH_TOKEN_LIFETIME_MS,
      now,
    )
    .run();
  return rawRefresh;
}

export type IssuedMcpTokenPair = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  scope: string;
};

/**
 * Issues a personal Bearer access token plus a single-use rotating refresh token for an authorized MCP client.
 * The access token row appears in Settings so revoking it cascades and immediately invalidates the refresh token too.
 */
export async function issueMcpTokenPair(
  db: D1Database,
  input: { userId: string; clientId: string; clientName: string; scope: string },
): Promise<IssuedMcpTokenPair> {
  const created = await createMcpCommandLineToken(db, input.userId, input.clientName);
  const refreshToken = await storeRefreshToken(db, {
    commandLineTokenId: created.id,
    clientId: input.clientId,
    userId: input.userId,
    scope: input.scope,
  });
  return {
    accessToken: created.token,
    refreshToken,
    expiresInSeconds: Math.max(1, Math.floor((created.expiresAt - Date.now()) / 1_000)),
    scope: input.scope,
  };
}

/** Looks up a live refresh token's client owner without consuming it (used to verify confidential client secrets first). */
export async function findMcpRefreshTokenClientId(db: D1Database, rawRefreshToken: string): Promise<string | null> {
  if (!rawRefreshToken.startsWith(REFRESH_TOKEN_PREFIX)) {
    return null;
  }
  const row = await db
    .prepare('SELECT client_id FROM mcp_oauth_refresh_tokens WHERE token_hash = ? AND expires_at > ?')
    .bind(await sha256Hex(rawRefreshToken), Date.now())
    .first<{ client_id: string }>();
  return row?.client_id ?? null;
}

/**
 * Atomically consumes a rotating refresh token, rotates the linked command_line_tokens entry in place (so Settings
 * never accumulates duplicate entries), and issues a fresh access + refresh token pair.
 */
export async function rotateMcpRefreshToken(
  db: D1Database,
  input: { refreshToken: string; clientId?: string },
): Promise<IssuedMcpTokenPair | null> {
  if (!input.refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) {
    return null;
  }
  const now = Date.now();
  const hash = await sha256Hex(input.refreshToken);
  const consumed = input.clientId
    ? await db
        .prepare(
          `DELETE FROM mcp_oauth_refresh_tokens
           WHERE token_hash = ? AND client_id = ? AND expires_at > ?
           RETURNING command_line_token_id, client_id, user_id, scope, expires_at`,
        )
        .bind(hash, input.clientId, now)
        .first<RefreshTokenRow>()
    : await db
        .prepare(
          `DELETE FROM mcp_oauth_refresh_tokens
           WHERE token_hash = ? AND expires_at > ?
           RETURNING command_line_token_id, client_id, user_id, scope, expires_at`,
        )
        .bind(hash, now)
        .first<RefreshTokenRow>();
  if (!consumed) {
    return null;
  }
  const rotated = await rotateCommandLineToken(db, {
    id: consumed.command_line_token_id,
    userId: consumed.user_id,
    lifetimeMs: MCP_ACCESS_TOKEN_LIFETIME_MS,
  });
  if (!rotated) {
    return null;
  }
  const nextRefresh = await storeRefreshToken(db, {
    commandLineTokenId: consumed.command_line_token_id,
    clientId: consumed.client_id,
    userId: consumed.user_id,
    scope: consumed.scope,
  });
  return {
    accessToken: rotated.token,
    refreshToken: nextRefresh,
    expiresInSeconds: Math.max(1, Math.floor((rotated.expiresAt - Date.now()) / 1_000)),
    scope: consumed.scope,
  };
}
