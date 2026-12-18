import * as z from 'zod/mini';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const exploreArgsSchema = z.object({
  query: z.optional(z.string()),
});

const projectRefArgsSchema = z.object({
  projectId: z.string(),
  ref: z.optional(z.string()),
});

const readFileArgsSchema = z.object({
  projectId: z.string(),
  path: z.string(),
  ref: z.optional(z.string()),
});

const openPageArgsSchema = z.object({
  path: z.string(),
});

const sessionResponseSchema = z.object({
  user: z.object({ id: z.string() }),
});

function trimmed(value: string | undefined, maxLength: number): string | undefined {
  const clean = value?.trim();
  if (!clean) {
    return undefined;
  }
  return clean.length <= maxLength ? clean : undefined;
}

function validUuid(value: string): string | null {
  const clean = value.trim();
  return UUID_PATTERN.test(clean) ? clean : null;
}

function ok<T>(payload: T): WebMcpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string): WebMcpToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

async function fetchJsonText(url: string, fallbackError: string): Promise<WebMcpToolResult> {
  const response = await fetch(url, { credentials: 'same-origin' });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    return fail(text.trim().slice(0, 300) || fallbackError);
  }
  return { content: [{ type: 'text', text }] };
}

function modelContext(): WebMcpModelContext | undefined {
  return document.modelContext ?? navigator.modelContext;
}

/**
 * Registers W3C WebMCP tools (`document.modelContext` / `navigator.modelContext`) when a browser agent or extension
 * exposes the WebMCP API. Uses the tab's existing same-origin session for read-only inspection and navigation, and
 * directs write/deploy workflows to the OAuth 2.1 remote MCP endpoint (`https://ghostbuild.dev/mcp`).
 */
export function registerGhostBuildWebMcp(
  options: {
    signedIn?: boolean;
    navigate?: (path: string) => void;
  } = {},
): () => void {
  const ctx = modelContext();
  if (!ctx) {
    return () => undefined;
  }
  const controller = new AbortController();
  const origin = window.location.origin;
  const navigate = options.navigate ?? ((path: string) => window.location.assign(path));
  const isSignedIn = async (): Promise<boolean> => {
    if (options.signedIn !== undefined) {
      return options.signedIn;
    }
    const response = await fetch(new URL('/api/auth/session', origin).toString(), {
      credentials: 'same-origin',
    }).catch(() => null);
    if (!response?.ok) {
      return false;
    }
    const payload = await response.json().catch(() => null);
    return sessionResponseSchema.safeParse(payload).success;
  };

  const tools: WebMcpTool[] = [
    {
      name: 'ghostbuild_how_to_use',
      title: 'How to use GhostBuild',
      description:
        'Returns how an AI agent (Gemini, Claude, Antigravity, ChatGPT/Codex, Chrome extensions, or CLI) connects to GhostBuild to inspect, edit, and ship projects live.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () =>
        ok({
          service: 'GhostBuild',
          origin,
          signedIn: await isSignedIn(),
          currentPath: window.location.pathname,
          remoteMcp: {
            url: `${origin}/mcp`,
            transport: 'streamable-http',
            auth: 'OAuth 2.1 + PKCE + Dynamic Client Registration + rotating refresh tokens (or Bearer token)',
            serverCard: `${origin}/.well-known/mcp/server-card.json`,
            tools: [
              'list_projects',
              'create_project',
              'list_files',
              'read_file',
              'search_files',
              'edit_files',
              'push_files',
              'get_deploy_status',
              'get_runtime_logs',
              'inspect_project',
              'manage_project',
            ],
          },
          guides: {
            llmsTxt: `${origin}/llms.txt`,
            skillMd: `${origin}/cli/SKILL.md`,
            setupPage: `${origin}/support#connect-your-ai-app-mcp`,
            cliInstall: `curl -fsSL ${origin}/install.sh | bash`,
          },
          quickStart: {
            gemini: `Open https://gemini.google.com/customize/connectors?mcp_url=${encodeURIComponent(`${origin}/mcp`)} (or Create custom app -> ${origin}/mcp; syncs to Gemini Android/iOS).`,
            claude: `Open https://claude.ai/directory/ghostbuild (syncs to Claude web, Mac, iOS, and Android), or: claude mcp add --transport http ghostbuild ${origin}/mcp`,
            chatgpt: `Open https://chatgpt.com/#settings/Connectors -> Developer Mode -> Create app -> ${origin}/mcp, or: codex mcp add ghostbuild --url ${origin}/mcp`,
            antigravity: `Add {"mcpServers":{"ghostbuild":{"url":"${origin}/mcp"}}} to ~/.gemini/config/mcp_config.json (shared by Antigravity desktop & agy CLI).`,
            chromeExtensions: `Connect to ${origin}/mcp (CORS + chrome-extension:// OAuth callbacks enabled) or use these in-page WebMCP tools.`,
          },
        }),
    },
    {
      name: 'ghostbuild_list_projects',
      title: 'List my GhostBuild projects',
      description:
        'List projects you own or collaborate on (requires being signed in), with live URLs and deploy states.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        if (!(await isSignedIn())) {
          return fail(
            'Not signed in. Ask the user to sign in with Google, or connect to https://ghostbuild.dev/mcp via OAuth 2.1.',
          );
        }
        return fetchJsonText(new URL('/api/org-projects', origin).toString(), 'Could not load projects.');
      },
    },
    {
      name: 'ghostbuild_explore_projects',
      title: 'Explore public GhostBuild apps',
      description: 'List or search public live apps hosted on GhostBuild.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional search query.' },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async (input) => {
        const parsed = exploreArgsSchema.safeParse(input ?? {});
        if (!parsed.success) {
          return fail('Provide an optional search query string.');
        }
        const query = trimmed(parsed.data.query, 120);
        if (parsed.data.query && parsed.data.query.trim().length > 120) {
          return fail('Provide a search query up to 120 characters.');
        }
        const url = new URL('/api/showcase/explore', origin);
        if (query) {
          url.searchParams.set('q', query);
        }
        return fetchJsonText(url.toString(), 'Could not load public projects.');
      },
    },
    {
      name: 'ghostbuild_list_files',
      title: 'List project files',
      description: 'List all file paths in a GhostBuild project by project UUID.',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project UUID.' },
          ref: { type: 'string', description: 'Optional branch or commit SHA (defaults to main).' },
        },
        required: ['projectId'],
      },
      annotations: { readOnlyHint: true },
      execute: async (input) => {
        const parsed = projectRefArgsSchema.safeParse(input ?? {});
        const projectId = parsed.success ? validUuid(parsed.data.projectId) : null;
        if (!projectId) {
          return fail('Provide projectId (UUID).');
        }
        const url = new URL(`/api/projects/${projectId}/tree`, origin);
        const ref = parsed.success ? trimmed(parsed.data.ref, 255) : undefined;
        if (ref) {
          url.searchParams.set('ref', ref);
        }
        return fetchJsonText(url.toString(), 'Could not list project files.');
      },
    },
    {
      name: 'ghostbuild_read_file',
      title: 'Read project file',
      description: 'Read a text file from a GhostBuild project by project UUID and relative path.',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project UUID.' },
          path: { type: 'string', description: 'Relative file path inside the project.' },
          ref: { type: 'string', description: 'Optional branch or commit SHA (defaults to main).' },
        },
        required: ['projectId', 'path'],
      },
      annotations: { readOnlyHint: true },
      execute: async (input) => {
        const parsed = readFileArgsSchema.safeParse(input ?? {});
        const projectId = parsed.success ? validUuid(parsed.data.projectId) : null;
        const path = parsed.success ? trimmed(parsed.data.path, 4_096) : undefined;
        if (!projectId || !path) {
          return fail('Provide projectId (UUID) and path.');
        }
        const url = new URL(`/api/projects/${projectId}/blob`, origin);
        url.searchParams.set('path', path);
        const ref = parsed.success ? trimmed(parsed.data.ref, 255) : undefined;
        if (ref) {
          url.searchParams.set('ref', ref);
        }
        return fetchJsonText(url.toString(), `Could not read "${path}".`);
      },
    },
    {
      name: 'ghostbuild_get_deploy_status',
      title: 'Check project deploys',
      description: 'List recent live and preview builds for a GhostBuild project by UUID.',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project UUID.' },
        },
        required: ['projectId'],
      },
      annotations: { readOnlyHint: true },
      execute: async (input) => {
        const parsed = projectRefArgsSchema.safeParse(input ?? {});
        const projectId = parsed.success ? validUuid(parsed.data.projectId) : null;
        if (!projectId) {
          return fail('Provide projectId (UUID).');
        }
        return fetchJsonText(
          new URL(`/api/projects/${projectId}/deployments`, origin).toString(),
          'Could not load project deployments.',
        );
      },
    },
    {
      name: 'ghostbuild_open_page',
      title: 'Open a GhostBuild page',
      description:
        'Navigate the current tab to a GhostBuild path (for example "/explore", "/settings", "/support#connect-your-ai-app-mcp", or "/owner/slug").',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path starting with "/".' },
        },
        required: ['path'],
      },
      annotations: { readOnlyHint: false },
      execute: async (input) => {
        const parsed = openPageArgsSchema.safeParse(input ?? {});
        const path = parsed.success ? trimmed(parsed.data.path, 512) : undefined;
        if (!path || !path.startsWith('/') || path.startsWith('//')) {
          return fail('Provide a relative GhostBuild path starting with "/".');
        }
        navigate(path);
        return ok({ navigatedTo: path });
      },
    },
  ];

  for (const tool of tools) {
    void Promise.resolve(ctx.registerTool(tool, { signal: controller.signal })).catch(() => undefined);
  }

  return () => {
    controller.abort();
    for (const tool of tools) {
      ctx.unregisterTool?.(tool.name);
    }
  };
}
