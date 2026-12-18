import * as z from 'zod/mini';
import { publicOrigin } from '~/lib/.server/public-origin';
import { withinAddressRateLimit } from '~/lib/.server/request-guards';
import {
  consumeMcpOAuthCode,
  createMcpOAuthCode,
  findMcpOAuthClient,
  findMcpRefreshTokenClientId,
  isAllowedMcpRedirectUri,
  issueMcpTokenPair,
  isValidPkceChallenge,
  registerMcpOAuthClient,
  rotateMcpRefreshToken,
  upsertMcpOAuthClient,
  verifyMcpClientSecret,
  verifyPkceS256,
  type McpOAuthClient,
} from '~/lib/cloudflare/data/mcp-oauth.server';
import { TooManyCommandLineTokensError } from '~/lib/cloudflare/data/command-line-tokens.server';
import { signedIn } from './signed-in';

export const MCP_SCOPE = 'ghostbuild';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export function mcpCorsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers':
      'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
    'access-control-expose-headers': 'WWW-Authenticate, Mcp-Session-Id',
  } as const;
}

type OAuthResponseBody =
  | { error: string; error_description: string }
  | {
      client_id: string;
      client_id_issued_at: number;
      client_name: string;
      redirect_uris: string[];
      grant_types: string[];
      response_types: string[];
      token_endpoint_auth_method: string;
      client_secret?: string;
      client_secret_expires_at?: number;
    }
  | {
      access_token: string;
      token_type: 'Bearer';
      expires_in: number;
      refresh_token: string;
      scope: string;
    };

function oauthJson(body: OAuthResponseBody, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      ...NO_STORE,
      ...mcpCorsHeaders(),
    },
  });
}

/** Handles browser/inspector CORS preflight for `.well-known/*`, `/oauth/*`, and `/mcp`. */
export function mcpOptionsAction(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...mcpCorsHeaders(),
      'access-control-max-age': '86400',
    },
  });
}

/**
 * `GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728).
 * Tells Antigravity Desktop, Claude Desktop, and Codex Desktop where GhostBuild's OAuth 2.1 server lives.
 */
export function oauthProtectedResourceMetadataAction({ request }: { request: Request }): Response {
  const origin = publicOrigin(request);
  return Response.json(
    {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: [MCP_SCOPE],
      resource_name: 'GhostBuild',
      resource_documentation: `${origin}/llms.txt`,
    },
    {
      headers: {
        'cache-control': 'public, max-age=300',
        ...mcpCorsHeaders(),
      },
    },
  );
}

/**
 * `GET /.well-known/oauth-authorization-server` and `GET /.well-known/openid-configuration` (RFC 8414).
 */
export function oauthAuthorizationServerMetadataAction({ request }: { request: Request }): Response {
  const origin = publicOrigin(request);
  return Response.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [MCP_SCOPE],
      client_id_metadata_document_supported: true,
    },
    {
      headers: {
        'cache-control': 'public, max-age=300',
        ...mcpCorsHeaders(),
      },
    },
  );
}

const registerBodySchema = z.looseObject({
  client_name: z.optional(z.string().check(z.trim(), z.maxLength(256))),
  redirect_uris: z.array(z.string()).check(z.minLength(1), z.maxLength(20)),
  token_endpoint_auth_method: z.optional(z.string()),
});

/** `POST /oauth/register`: RFC 7591 Dynamic Client Registration for MCP clients. */
export async function oauthRegisterAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const limiter = env.MCP_OAUTH_RATE_LIMITER ?? env.SIGN_IN_RATE_LIMITER;
  if (limiter && !(await withinAddressRateLimit(limiter, request))) {
    return oauthJson(
      { error: 'too_many_requests', error_description: 'Too many registrations. Try again shortly.' },
      429,
    );
  }
  const parsed = registerBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return oauthJson(
      { error: 'invalid_client_metadata', error_description: 'Provide at least one valid redirect_uri.' },
      400,
    );
  }
  const redirectUris = [...new Set(parsed.data.redirect_uris.map((uri) => uri.trim()))];
  if (redirectUris.length === 0 || !redirectUris.every(isAllowedMcpRedirectUri)) {
    return oauthJson(
      {
        error: 'invalid_redirect_uri',
        error_description: 'Redirect URIs must use https, localhost http, chrome-extension, or a supported app scheme.',
      },
      400,
    );
  }
  const clientName = parsed.data.client_name?.trim() || inferClientName(redirectUris[0]!);
  const { client, clientSecret } = await registerMcpOAuthClient(env.DB, {
    clientName,
    redirectUris,
    tokenEndpointAuthMethod: parsed.data.token_endpoint_auth_method,
  });
  const registrationBase = {
    client_id: client.clientId,
    client_id_issued_at: Math.floor(client.createdAt / 1_000),
    client_name: client.clientName,
    redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: client.tokenEndpointAuthMethod,
  };
  return oauthJson(
    clientSecret ? { ...registrationBase, client_secret: clientSecret, client_secret_expires_at: 0 } : registrationBase,
    201,
  );
}

function inferClientName(redirectUri: string): string {
  try {
    const parsed = new URL(redirectUri);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol === 'gemini:' ||
      host.includes('gemini') ||
      host === 'googleusercontent.com' ||
      host.endsWith('.googleusercontent.com') ||
      host === 'google.com' ||
      host.endsWith('.google.com')
    ) {
      return 'Gemini';
    }
    if (parsed.protocol === 'chrome-extension:' || host.endsWith('.chromiumapp.org')) {
      return 'Chrome extension';
    }
    if (host.includes('claude') || host.includes('anthropic')) {
      return 'Claude';
    }
    if (host.includes('chatgpt')) {
      return 'ChatGPT';
    }
    if (host.includes('openai')) {
      return 'Codex';
    }
    if (parsed.protocol === 'antigravity:') {
      return 'Antigravity';
    }
    if (parsed.protocol === 'claude:') {
      return 'Claude';
    }
    if (parsed.protocol === 'codex:') {
      return 'Codex';
    }
    if (parsed.protocol === 'cursor:') {
      return 'Cursor';
    }
    return parsed.hostname || 'AI app';
  } catch {
    return 'AI app';
  }
}

const cimdSchema = z.looseObject({
  client_id: z.string(),
  client_name: z.optional(z.string().check(z.trim(), z.maxLength(80))),
  redirect_uris: z.array(z.string()).check(z.minLength(1), z.maxLength(10)),
});

function isSafeCimdUrl(raw: string): boolean {
  if (!raw.startsWith('https://') || raw.length > 512) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host.includes(':')
  ) {
    return false;
  }
  return parsed.pathname.length > 1;
}

type CimdFallbackClient = {
  clientName: string;
  redirectUris: readonly string[];
};

/**
 * Verified published Client ID Metadata Documents used only as a fallback when a client's WAF/bot protection
 * (e.g. Cloudflare-to-Cloudflare fetch from Workers to claude.ai) refuses the live metadata fetch.
 */
const KNOWN_CIMD_FALLBACKS = new Map<string, CimdFallbackClient>([
  [
    'https://claude.ai/oauth/mcp-oauth-client-metadata',
    {
      clientName: 'Claude',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
    },
  ],
  [
    'https://claude.com/oauth/mcp-oauth-client-metadata',
    {
      clientName: 'Claude',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
    },
  ],
]);

/** Resolves a registered DCR client OR fetches & caches a verified HTTPS Client ID Metadata Document (MCP CIMD). */
async function resolveClientForAuthorize(db: D1Database, clientId: string): Promise<McpOAuthClient | null> {
  const existing = await findMcpOAuthClient(db, clientId);
  if (existing) {
    return existing;
  }
  if (!isSafeCimdUrl(clientId)) {
    return null;
  }
  try {
    const response = await fetch(clientId, {
      headers: {
        accept: 'application/json',
        'user-agent': 'GhostBuild-MCP-OAuth/1.0 (+https://ghostbuild.dev)',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(4_000),
    });
    if (response.ok) {
      const text = await response.text();
      if (text.length <= 32_768) {
        const parsed = cimdSchema.safeParse(JSON.parse(text));
        if (parsed.success && parsed.data.client_id === clientId) {
          const redirectUris = [...new Set(parsed.data.redirect_uris.map((uri) => uri.trim()))];
          if (redirectUris.every(isAllowedMcpRedirectUri)) {
            return upsertMcpOAuthClient(db, {
              clientId,
              clientName: parsed.data.client_name?.trim() || new URL(clientId).hostname,
              redirectUris,
            });
          }
        }
      }
    } else {
      console.warn({ event: 'mcp_cimd_fetch_non_ok', status: response.status });
    }
  } catch (error) {
    console.warn({
      event: 'mcp_cimd_fetch_failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }

  const fallback = KNOWN_CIMD_FALLBACKS.get(clientId);
  if (fallback) {
    return upsertMcpOAuthClient(db, {
      clientId,
      clientName: fallback.clientName,
      redirectUris: [...fallback.redirectUris],
    });
  }
  return null;
}

type ValidatedAuthorizeRequest = {
  client: McpOAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scope: string;
  resource: string | null;
};

async function validateAuthorizeParams(
  db: D1Database,
  params: {
    clientId: string;
    redirectUri: string;
    responseType: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    state: string | null;
    scope: string | null;
    resource: string | null;
  },
): Promise<{ ok: ValidatedAuthorizeRequest } | { error: string }> {
  if (params.responseType !== 'code') {
    return { error: 'This connection link isn’t valid. Try connecting again from your AI app.' };
  }
  if (params.codeChallengeMethod !== 'S256' || !isValidPkceChallenge(params.codeChallenge)) {
    return { error: 'This connection link isn’t valid. Try connecting again from your AI app.' };
  }
  const client = await resolveClientForAuthorize(db, params.clientId);
  if (!client) {
    return { error: 'This app is not registered with GhostBuild yet. Try connecting again from your app.' };
  }
  if (!client.redirectUris.includes(params.redirectUri) || !isAllowedMcpRedirectUri(params.redirectUri)) {
    return { error: 'This connection link doesn’t match the app that requested it.' };
  }
  return {
    ok: {
      client,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scope: params.scope?.trim() || MCP_SCOPE,
      resource: params.resource?.trim() || null,
    },
  };
}

function redirectDisplayHost(redirectUri: string): string {
  try {
    const parsed = new URL(redirectUri);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.host
      : parsed.protocol.replace(/:$/, '');
  } catch {
    return redirectUri;
  }
}

/** `GET /api/oauth/authorize/describe`: validates OAuth query parameters and describes the requesting app to the UI. */
export async function oauthDescribeAuthorizeAction({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const url = new URL(request.url);
  const result = await validateAuthorizeParams(env.DB, {
    clientId: url.searchParams.get('client_id') ?? '',
    redirectUri: url.searchParams.get('redirect_uri') ?? '',
    responseType: url.searchParams.get('response_type') ?? '',
    codeChallenge: url.searchParams.get('code_challenge') ?? '',
    codeChallengeMethod: url.searchParams.get('code_challenge_method') ?? '',
    state: url.searchParams.get('state'),
    scope: url.searchParams.get('scope'),
    resource: url.searchParams.get('resource'),
  });
  if ('error' in result) {
    return Response.json({ error: result.error }, { status: 400, headers: NO_STORE });
  }
  return Response.json(
    {
      clientName: result.ok.client.clientName,
      redirectHost: redirectDisplayHost(result.ok.redirectUri),
      scope: result.ok.scope,
    },
    { headers: NO_STORE },
  );
}

const approveBodySchema = z.strictObject({
  client_id: z.string().check(z.minLength(1), z.maxLength(512)),
  redirect_uri: z.string().check(z.minLength(1), z.maxLength(2_048)),
  response_type: z.literal('code'),
  code_challenge: z.string().check(z.minLength(43), z.maxLength(128)),
  code_challenge_method: z.literal('S256'),
  state: z.optional(z.nullable(z.string().check(z.maxLength(8_192)))),
  scope: z.optional(z.nullable(z.string().check(z.maxLength(512)))),
  resource: z.optional(z.nullable(z.string().check(z.maxLength(1_024)))),
  decision: z.enum(['allow', 'deny']),
});

/** `POST /api/oauth/authorize/approve`: signed-in user approves or denies the MCP app connection. */
export async function oauthApproveAuthorizeAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const parsed = approveBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: 'This connection link isn’t valid. Try again from your AI app.' },
        { status: 400, headers: NO_STORE },
      );
    }
    const validated = await validateAuthorizeParams(env.DB, {
      clientId: parsed.data.client_id,
      redirectUri: parsed.data.redirect_uri,
      responseType: parsed.data.response_type,
      codeChallenge: parsed.data.code_challenge,
      codeChallengeMethod: parsed.data.code_challenge_method,
      state: parsed.data.state ?? null,
      scope: parsed.data.scope ?? null,
      resource: parsed.data.resource ?? null,
    });
    if ('error' in validated) {
      return Response.json({ error: validated.error }, { status: 400, headers: NO_STORE });
    }
    const target = new URL(validated.ok.redirectUri);
    if (parsed.data.decision === 'deny') {
      target.searchParams.set('error', 'access_denied');
      if (validated.ok.state) {
        target.searchParams.set('state', validated.ok.state);
      }
      return Response.json({ redirectTo: target.toString() }, { headers: NO_STORE });
    }
    const code = await createMcpOAuthCode(env.DB, {
      clientId: validated.ok.client.clientId,
      userId: session.user.id,
      redirectUri: validated.ok.redirectUri,
      codeChallenge: validated.ok.codeChallenge,
      resource: validated.ok.resource,
      scope: validated.ok.scope,
    });
    target.searchParams.set('code', code);
    if (validated.ok.state) {
      target.searchParams.set('state', validated.ok.state);
    }
    return Response.json({ redirectTo: target.toString() }, { headers: NO_STORE });
  });
}

const tokenParamsSchema = z.looseObject({
  grant_type: z.optional(z.string()),
  code: z.optional(z.string()),
  redirect_uri: z.optional(z.string()),
  client_id: z.optional(z.string()),
  client_secret: z.optional(z.string()),
  code_verifier: z.optional(z.string()),
  refresh_token: z.optional(z.string()),
  resource: z.optional(z.string()),
});

async function readTokenParams(request: Request): Promise<z.infer<typeof tokenParamsSchema> | null> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json')) {
    const parsed = tokenParamsSchema.safeParse(await request.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  }
  const text = await request.text().catch(() => '');
  const form = new URLSearchParams(text);
  return {
    grant_type: form.get('grant_type') ?? undefined,
    code: form.get('code') ?? undefined,
    redirect_uri: form.get('redirect_uri') ?? undefined,
    client_id: form.get('client_id') ?? undefined,
    client_secret: form.get('client_secret') ?? undefined,
    code_verifier: form.get('code_verifier') ?? undefined,
    refresh_token: form.get('refresh_token') ?? undefined,
    resource: form.get('resource') ?? undefined,
  };
}

function parseBasicAuth(request: Request): { clientId: string; clientSecret: string } | null {
  const header = request.headers.get('authorization');
  if (!header || !header.toLowerCase().startsWith('basic ')) {
    return null;
  }
  try {
    const decoded = atob(header.slice('basic '.length).trim());
    const idx = decoded.indexOf(':');
    if (idx < 0) {
      return null;
    }
    const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, '%20'));
    return {
      clientId: decode(decoded.slice(0, idx)),
      clientSecret: decode(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

/** `POST /oauth/token`: exchanges a single-use PKCE auth code or rotating refresh token for a Bearer token pair. */
export async function oauthTokenAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const limiter = env.MCP_OAUTH_RATE_LIMITER ?? env.SIGN_IN_RATE_LIMITER;
  if (limiter && !(await withinAddressRateLimit(limiter, request))) {
    return oauthJson(
      { error: 'too_many_requests', error_description: 'Too many token requests. Try again shortly.' },
      429,
    );
  }
  const params = await readTokenParams(request);
  if (!params) {
    return oauthJson({ error: 'invalid_request', error_description: 'Could not read token request.' }, 400);
  }
  const basic = parseBasicAuth(request);
  const clientId = params.client_id?.trim() || basic?.clientId || '';
  const clientSecret = params.client_secret?.trim() || basic?.clientSecret || null;

  const declaredClient = clientId ? await findMcpOAuthClient(env.DB, clientId) : null;
  if (declaredClient && !(await verifyMcpClientSecret(declaredClient, clientSecret))) {
    return oauthJson({ error: 'invalid_client', error_description: 'Invalid client credentials.' }, 401);
  }

  if (params.grant_type === 'refresh_token') {
    const refreshToken = params.refresh_token?.trim() ?? '';
    if (!refreshToken) {
      return oauthJson({ error: 'invalid_request', error_description: 'refresh_token is required.' }, 400);
    }
    const ownerClientId = await findMcpRefreshTokenClientId(env.DB, refreshToken);
    if (!ownerClientId || (clientId && ownerClientId !== clientId)) {
      return oauthJson({ error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.' }, 400);
    }
    const ownerClient =
      declaredClient?.clientId === ownerClientId ? declaredClient : await findMcpOAuthClient(env.DB, ownerClientId);
    if (ownerClient && !(await verifyMcpClientSecret(ownerClient, clientSecret))) {
      return oauthJson({ error: 'invalid_client', error_description: 'Invalid client credentials.' }, 401);
    }
    const rotated = await rotateMcpRefreshToken(env.DB, {
      refreshToken,
      clientId: clientId || ownerClientId,
    });
    if (!rotated) {
      return oauthJson({ error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.' }, 400);
    }
    return oauthJson({
      access_token: rotated.accessToken,
      token_type: 'Bearer',
      expires_in: rotated.expiresInSeconds,
      refresh_token: rotated.refreshToken,
      scope: rotated.scope,
    });
  }

  if (params.grant_type !== 'authorization_code') {
    return oauthJson(
      { error: 'unsupported_grant_type', error_description: 'Use authorization_code or refresh_token.' },
      400,
    );
  }
  const code = params.code?.trim() ?? '';
  const redirectUri = params.redirect_uri?.trim() ?? '';
  const codeVerifier = params.code_verifier?.trim() ?? '';
  if (!code || !redirectUri || !codeVerifier) {
    return oauthJson(
      { error: 'invalid_request', error_description: 'code, redirect_uri, and code_verifier are required.' },
      400,
    );
  }
  const record = await consumeMcpOAuthCode(env.DB, code);
  if (!record) {
    return oauthJson({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' }, 400);
  }
  if ((clientId && record.clientId !== clientId) || record.redirectUri !== redirectUri) {
    return oauthJson({ error: 'invalid_grant', error_description: 'Authorization code mismatch.' }, 400);
  }
  const client =
    declaredClient?.clientId === record.clientId ? declaredClient : await findMcpOAuthClient(env.DB, record.clientId);
  if (client && !(await verifyMcpClientSecret(client, clientSecret))) {
    return oauthJson({ error: 'invalid_client', error_description: 'Invalid client credentials.' }, 401);
  }
  const pkceOk = await verifyPkceS256(codeVerifier, record.codeChallenge);
  if (!pkceOk) {
    return oauthJson({ error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' }, 400);
  }
  try {
    const issued = await issueMcpTokenPair(env.DB, {
      userId: record.userId,
      clientId: record.clientId,
      clientName: client?.clientName ?? 'MCP client',
      scope: record.scope,
    });
    return oauthJson({
      access_token: issued.accessToken,
      token_type: 'Bearer',
      expires_in: issued.expiresInSeconds,
      refresh_token: issued.refreshToken,
      scope: issued.scope,
    });
  } catch (error) {
    if (error instanceof TooManyCommandLineTokensError) {
      return oauthJson({ error: 'invalid_request', error_description: error.message }, 400);
    }
    throw error;
  }
}
