import * as z from 'zod/mini';
import { ACCOUNT_RUNTIME_MAX_PATH_LENGTH } from '@cloudchef/account-runtime/protocol';
import { publicOrigin } from '~/lib/.server/public-origin';
import { isSecretFilePath } from '~/lib/.server/cloudflare/secret-scanner';
import { secretFileRefusal } from '~/lib/.server/cloudflare/git-proxy';
import { DEFAULT_WORKER_LOG_LIMIT, MAX_WORKER_LOG_LIMIT } from '~/lib/.server/cloudflare/user-account-api';
import { listWorkspaceContexts } from '~/lib/cloudflare/data/organization-access.server';
import {
  findAccessibleProject,
  findReadableProject,
  listAccessibleProjects,
  type Project,
} from '~/lib/cloudflare/data/org-projects.server';
import { listExploreProjects } from '~/lib/cloudflare/data/posts.server';
import {
  findProjectDeployment,
  KEPT_DEPLOYMENTS,
  latestDeployments,
  latestProductionDeployments,
} from '~/lib/cloudflare/data/project-deployments.server';
import { bytesToBase64Url, base64UrlToBytes } from '~/lib/hex-digest';
import type { ShowcaseCursor } from '~/lib/showcase';
import { zipStream } from '~/lib/zip-archive';
import {
  accountRuntimeFor,
  commandLineCopyProjectAction,
  commandLineCreateProjectAction,
  commandLineVisibilityAction,
  readerRuntime,
  tokenUser,
} from './command-line';
import { MCP_SCOPE, mcpCorsHeaders, mcpOptionsAction } from './mcp-oauth';
import { deleteManagedProject } from './project-deletion';
import {
  commandLineLogsAction,
  commandLineSecretsDeleteAction,
  commandLineSecretsListAction,
  commandLineSecretsSetAction,
} from './project-operations';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = {
  name: 'ghostbuild',
  title: 'GhostBuild',
  version: '1.0.0',
} as const;

const SERVER_INSTRUCTIONS = [
  'GhostBuild (https://ghostbuild.dev) stores code projects and ships web apps live automatically on https://<app>.ghostbuild.dev.',
  'Use plain everyday language with the user: say project (not repo), remix (not fork), and ship/put live (not deploy).',
  'Static HTML sites (index.html at root), JS/TS web apps (package.json with a build script), and projects with ghostbuild.json ship live automatically when you create_project with files or push_files to main.',
  'Pushing to any branch other than main creates an isolated preview URL without touching the live site.',
  'Never commit .env files, private keys, or API secrets into project files; use manage_project(action="set_secret") instead.',
  'Always ask the user for confirmation before making a project public or deleting a project.',
].join('\n');

const NO_STORE = { 'cache-control': 'no-store' } as const;

type ToolAnnotations = {
  title: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

type JsonSchemaProperty = {
  type: 'string' | 'boolean' | 'integer' | 'array' | 'object';
  description: string;
  enum?: readonly string[];
  items?: {
    type: 'string' | 'object';
    properties?: Record<string, { type: string; description: string; enum?: readonly string[] }>;
    required?: readonly string[];
  };
};

type McpToolDefinition = {
  name: string;
  description: string;
  annotations: ToolAnnotations;
  inputSchema: {
    type: 'object';
    properties: Record<string, JsonSchemaProperty>;
    required?: readonly string[];
  };
};

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'list_projects',
    description:
      'List your GhostBuild projects (or public projects on Explore when public=true). Returns project ref (owner/slug), live URL, project page URL, git URL, visibility, and latest deploy state.',
    annotations: { title: 'List projects', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        public: {
          type: 'boolean',
          description: 'When true, lists public projects from Explore instead of your own projects.',
        },
        query: {
          type: 'string',
          description: 'Optional case-insensitive filter by project name or owner/slug.',
        },
        cursor: {
          type: 'string',
          description: 'Optional pagination cursor returned as nextCursor when listing public projects.',
        },
      },
    },
  },
  {
    name: 'create_project',
    description:
      'Create a new GhostBuild project. Pass files to commit and ship it live immediately (zero-config index.html, Vite/React/Astro/Vue/Svelte package.json, or ghostbuild.json), or omit files to create an empty project.',
    annotations: { title: 'Create project', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Project name (for example "pomodoro-timer" or "Recipe Book").',
        },
        files: {
          type: 'array',
          description: 'Optional initial files to commit to main and ship immediately.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path, such as "index.html" or "src/App.tsx".' },
              content: { type: 'string', description: 'UTF-8 text file content.' },
            },
            required: ['path', 'content'],
          },
        },
        visibility: {
          type: 'string',
          enum: ['private', 'public'],
          description: 'Defaults to "private". Ask the user before setting "public".',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_files',
    description: 'List all file paths stored in a GhostBuild project at a branch or commit (defaults to main).',
    annotations: { title: 'List project files', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        ref: {
          type: 'string',
          description: 'Optional branch name or commit SHA (defaults to main).',
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file from a GhostBuild project at a branch or commit (defaults to main).',
    annotations: { title: 'Read project file', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        path: {
          type: 'string',
          description: 'Relative path inside the project (for example "index.html" or "src/index.ts").',
        },
        ref: {
          type: 'string',
          description: 'Optional branch name or commit SHA (defaults to main).',
        },
      },
      required: ['project', 'path'],
    },
  },
  {
    name: 'push_files',
    description:
      'Commit added, updated, or deleted files to a GhostBuild project. Committing to main builds and ships live automatically; committing to another branch creates an isolated preview URL.',
    annotations: { title: 'Push files & ship', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        files: {
          type: 'array',
          description: 'Files to create or overwrite (untouched files in the project are preserved).',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path inside the project.' },
              content: {
                type: 'string',
                description: 'File content (UTF-8 by default, or base64 when encoding="base64").',
              },
              encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'Defaults to "utf8".' },
            },
            required: ['path', 'content'],
          },
        },
        deletePaths: {
          type: 'array',
          description: 'Optional relative file paths to remove from the project.',
          items: { type: 'string' },
        },
        branch: {
          type: 'string',
          description:
            'Target branch (defaults to "main" which ships to production; other branches make preview URLs).',
        },
        message: {
          type: 'string',
          description: 'Short commit summary describing what changed.',
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'get_deploy_status',
    description:
      'Check recent builds and live/preview URLs for a GhostBuild project. Pass includeLog=true to include the build log (especially helpful when a build failed).',
    annotations: { title: 'Check deploy status', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        includeLog: {
          type: 'boolean',
          description: 'When true, includes the build log of the newest (or specified) deployment.',
        },
        deploymentId: {
          type: 'string',
          description: 'Optional specific deployment UUID whose log to inspect.',
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'get_runtime_logs',
    description: 'Read recent live production runtime logs and errors for a deployed GhostBuild app.',
    annotations: { title: 'Read runtime logs', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        since: {
          type: 'string',
          description: 'Time window such as "15m", "1h", or "24h" (default "1h").',
        },
        errorsOnly: {
          type: 'boolean',
          description: 'When true, returns only error log entries.',
        },
        limit: {
          type: 'integer',
          description: `Maximum number of log lines (1-${MAX_WORKER_LOG_LIMIT}, default ${DEFAULT_WORKER_LOG_LIMIT}).`,
        },
      },
      required: ['project'],
    },
  },
  {
    name: 'manage_project',
    description:
      'Manage project lifecycle and runtime settings: remix a project, change visibility (ask user before public), manage isolated runtime secrets (list/set/delete), or permanently delete a project (ALWAYS ask user first).',
    annotations: { title: 'Manage project', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['remix', 'set_visibility', 'list_secrets', 'set_secret', 'delete_secret', 'delete_project'],
          description: 'Operation to perform.',
        },
        project: {
          type: 'string',
          description: 'Project reference: "owner/slug", unique project name, or project UUID.',
        },
        visibility: {
          type: 'string',
          enum: ['private', 'public'],
          description: 'Required for action="set_visibility".',
        },
        name: {
          type: 'string',
          description: 'Optional new project name when action="remix".',
        },
        secretName: {
          type: 'string',
          description: 'Secret name (e.g. OPENAI_API_KEY) for action="set_secret" or "delete_secret".',
        },
        secretValue: {
          type: 'string',
          description:
            'Secret value for action="set_secret" (stored directly in isolated runtime secrets, never in D1).',
        },
      },
      required: ['action', 'project'],
    },
  },
];

type JsonRpcId = string | number | null;
type JsonRpcSuccess = { jsonrpc: '2.0'; id: JsonRpcId; result: object };
type JsonRpcError = { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };
type JsonRpcReply = JsonRpcSuccess | JsonRpcError;

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

const jsonRpcIdSchema = z.nullable(z.union([z.string(), z.number()]));
const jsonRpcMessageSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.optional(jsonRpcIdSchema),
  method: z.string(),
  params: z.optional(z.looseObject({})),
});
const jsonRpcBodySchema = z.union([
  jsonRpcMessageSchema,
  z.array(jsonRpcMessageSchema).check(z.minLength(1), z.maxLength(20)),
]);

const initializeParamsSchema = z.looseObject({
  protocolVersion: z.optional(z.string()),
});

const toolCallParamsSchema = z.looseObject({
  name: z.string(),
  arguments: z.optional(z.looseObject({})),
});

const listProjectsArgsSchema = z.looseObject({
  public: z.optional(z.boolean()),
  query: z.optional(z.string()),
  cursor: z.optional(z.string()),
});

const createProjectArgsSchema = z.looseObject({
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(80)),
  files: z.optional(
    z.array(
      z.strictObject({
        path: z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)),
        content: z.string(),
      }),
    ),
  ),
  visibility: z.optional(z.enum(['private', 'public'])),
});

const listFilesArgsSchema = z.looseObject({
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  ref: z.optional(z.string().check(z.trim(), z.maxLength(255))),
});

const readFileArgsSchema = z.looseObject({
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  path: z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)),
  ref: z.optional(z.string().check(z.trim(), z.maxLength(255))),
});

const pushFilesArgsSchema = z.looseObject({
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  files: z.optional(
    z.array(
      z.strictObject({
        path: z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH)),
        content: z.string(),
        encoding: z.optional(z.enum(['utf8', 'base64'])),
      }),
    ),
  ),
  deletePaths: z.optional(
    z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_RUNTIME_MAX_PATH_LENGTH))),
  ),
  branch: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(255))),
  message: z.optional(z.string().check(z.trim(), z.minLength(1))),
});

const deployStatusArgsSchema = z.looseObject({
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  includeLog: z.optional(z.boolean()),
  deploymentId: z.optional(z.uuid()),
});

const runtimeLogsArgsSchema = z.looseObject({
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  since: z.optional(z.string().check(z.trim(), z.maxLength(32))),
  errorsOnly: z.optional(z.boolean()),
  limit: z.optional(z.number()),
});

const manageProjectArgsSchema = z.looseObject({
  action: z.enum(['remix', 'set_visibility', 'list_secrets', 'set_secret', 'delete_secret', 'delete_project']),
  project: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  visibility: z.optional(z.enum(['private', 'public'])),
  name: z.optional(z.string().check(z.trim(), z.maxLength(80))),
  secretName: z.optional(z.string().check(z.trim(), z.maxLength(128))),
  secretValue: z.optional(z.string()),
});

const runtimeErrorSchema = z.looseObject({ error: z.optional(z.string()) });

function toolOk<T>(payload: T): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

function toolOkText(text: string): ToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

function toolError(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

function projectPageUrl(origin: string, project: Pick<Project, 'id' | 'fullName'>): string {
  return project.fullName ? `${origin}/${project.fullName}` : `${origin}/projects/${project.id}`;
}

function projectGitUrl(origin: string, project: Pick<Project, 'id' | 'fullName'>): string {
  return project.fullName ? `${origin}/${project.fullName}.git` : `${origin}/git/${project.id}.git`;
}

type ResolvedProject = Project & { role: 'edit' | 'view' | 'public' };

async function resolveProjectRef(
  db: D1Database,
  userId: string,
  rawRef: string,
): Promise<{ project: ResolvedProject } | { error: string }> {
  const ref = rawRef.trim();
  if (z.uuid().safeParse(ref).success) {
    const found = await findReadableProject(db, { id: ref }, userId);
    return found ? { project: found } : { error: `Project "${ref}" was not found or you cannot access it.` };
  }
  const slashParts = ref.split('/').filter(Boolean);
  if (slashParts.length === 2) {
    const found = await findReadableProject(
      db,
      { owner: slashParts[0]!.toLowerCase(), slug: slashParts[1]!.toLowerCase() },
      userId,
    );
    return found
      ? { project: found }
      : { error: `Project "${ref}" was not found. Call list_projects to see available projects.` };
  }
  const contexts = await listWorkspaceContexts(db, userId);
  const all = (
    await Promise.all(contexts.map((context) => listAccessibleProjects(db, context.connectionId, userId)))
  ).flat();
  const needle = ref.toLowerCase();
  const matches = all.filter(
    (item) =>
      item.name.toLowerCase() === needle ||
      (item.fullName &&
        (item.fullName.toLowerCase() === needle || item.fullName.split('/')[1]?.toLowerCase() === needle)),
  );
  if (matches.length === 1) {
    return { project: matches[0]! };
  }
  if (matches.length > 1) {
    const choices = matches.map((item) => item.fullName ?? item.id).join(', ');
    return { error: `Multiple projects match "${ref}": ${choices}. Specify "owner/slug" instead.` };
  }
  return { error: `No project matched "${ref}". Call list_projects to see your projects.` };
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  const text = await response.text().catch(() => '');
  try {
    const parsed = runtimeErrorSchema.safeParse(JSON.parse(text));
    if (parsed.success && parsed.data.error) {
      return parsed.data.error;
    }
  } catch {
    // Plain text error body
  }
  return text.trim().slice(0, 300) || fallback;
}

function bearerHeaderOf(request: Request): string {
  return request.headers.get('authorization') ?? '';
}

const exploreCursorSchema = z.strictObject({
  updatedAt: z.int().check(z.nonnegative()),
  id: z.string().check(z.minLength(1), z.maxLength(128)),
});

function encodeExploreCursor(cursor: ShowcaseCursor): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ updatedAt: cursor.updatedAt, id: cursor.id })));
}

function decodeExploreCursor(raw: string): ShowcaseCursor | null {
  try {
    const parsed = exploreCursorSchema.safeParse(JSON.parse(new TextDecoder().decode(base64UrlToBytes(raw))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function handleListProjects(
  args: z.infer<typeof listProjectsArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const origin = publicOrigin(context.request);
  const needle = args.query?.trim().toLowerCase() ?? '';
  if (args.public) {
    const cursor = args.cursor ? decodeExploreCursor(args.cursor) : null;
    if (args.cursor && !cursor) {
      return toolError('Invalid cursor. Pass the nextCursor value returned by a previous list_projects call.');
    }
    const page = await listExploreProjects(context.env.DB, {
      sort: 'latest',
      viewerId: context.userId,
      query: args.query ?? null,
      cursor,
    });
    const listed = page.projects.map((project) => {
      const fullName = project.path.replace(/^\/+/, '');
      return {
        project: fullName || project.id,
        id: project.id,
        name: project.name,
        visibility: 'public',
        liveUrl: project.siteUrl,
        projectUrl: `${origin}${project.path}`,
        gitUrl: `${origin}${project.path}.git`,
      };
    });
    return toolOk({
      count: listed.length,
      projects: listed,
      nextCursor: page.next ? encodeExploreCursor(page.next) : null,
    });
  }

  const contexts = await listWorkspaceContexts(context.env.DB, context.userId);
  const owned = (
    await Promise.all(
      contexts.map((space) => listAccessibleProjects(context.env.DB, space.connectionId, context.userId)),
    )
  ).flat();
  const filtered = owned.filter(
    (project) =>
      !needle ||
      project.name.toLowerCase().includes(needle) ||
      (project.fullName?.toLowerCase().includes(needle) ?? false),
  );
  const deployments = await latestProductionDeployments(
    context.env.DB,
    filtered.map((project) => project.id),
  );
  const projects = filtered.map((project) => {
    const latest = deployments.get(project.id) ?? null;
    return {
      project: project.fullName ?? project.id,
      id: project.id,
      name: project.name,
      role: project.role,
      visibility: project.visibility,
      liveUrl: project.siteUrl ?? latest?.url ?? null,
      projectUrl: projectPageUrl(origin, project),
      gitUrl: projectGitUrl(origin, project),
      lastDeploy: latest
        ? {
            id: latest.id,
            state: latest.state,
            step: latest.step,
            reason: latest.reason,
            commit: latest.commit.slice(0, 7),
          }
        : null,
    };
  });
  return toolOk({ count: projects.length, projects });
}

async function handleCreateProject(
  args: z.infer<typeof createProjectArgsSchema>,
  context: { request: Request; env: Env; userId: string; ctx?: ExecutionContext },
): Promise<ToolResult> {
  const origin = publicOrigin(context.request);
  const files = args.files ?? [];
  for (const file of files) {
    if (isSecretFilePath(file.path)) {
      return toolError(secretFileRefusal(file.path));
    }
  }
  const createUrl = new URL('/api/command-line/projects/create', origin);
  createUrl.searchParams.set('name', args.name);
  let body: ReadableStream<Uint8Array> | null = null;
  const headers = new Headers({ authorization: bearerHeaderOf(context.request) });
  if (files.length === 0) {
    createUrl.searchParams.set('empty', '1');
  } else {
    headers.set('content-type', 'application/zip');
    const encoder = new TextEncoder();
    body = zipStream(
      files.map((file) => ({
        path: file.path.replace(/^\/+/, ''),
        mode: 0o644,
        read: async () => encoder.encode(file.content),
      })),
      new Date(),
    );
  }
  const createdRes = await commandLineCreateProjectAction({
    request: new Request(createUrl.toString(), { method: 'POST', headers, body }),
    env: context.env,
  });
  if (!createdRes.ok) {
    return toolError(await readErrorMessage(createdRes, 'Could not create the project.'));
  }
  const createdSchema = z.object({
    project: z.object({
      id: z.string(),
      name: z.string(),
      fullName: z.nullable(z.string()),
      gitUrl: z.string(),
    }),
  });
  const createdParsed = createdSchema.safeParse(await createdRes.json().catch(() => null));
  if (!createdParsed.success) {
    return toolError('Project was created but response could not be parsed.');
  }
  const created = createdParsed.data.project;
  let visibility: 'private' | 'public' = 'private';
  let visibilityNote: string | null = null;
  if (args.visibility === 'public') {
    const visRes = await commandLineVisibilityAction({
      request: new Request(`${origin}/api/command-line/projects/visibility`, {
        method: 'POST',
        headers: { authorization: bearerHeaderOf(context.request), 'content-type': 'application/json' },
        body: JSON.stringify({ project: created.id, visibility: 'public' }),
      }),
      env: context.env,
      ctx: context.ctx,
    });
    if (visRes.ok) {
      visibility = 'public';
    } else {
      visibilityNote = await readErrorMessage(visRes, 'Project remained private.');
    }
  }
  const fresh = await findAccessibleProject(context.env.DB, created.id, context.userId);
  return toolOk({
    project: fresh?.fullName ?? created.fullName ?? created.id,
    id: created.id,
    name: created.name,
    visibility,
    visibilityNote,
    projectUrl: projectPageUrl(origin, fresh ?? created),
    gitUrl: created.gitUrl,
    shippingStarted: files.length > 0,
    nextStep:
      files.length > 0
        ? 'Call get_deploy_status in a few seconds to get the live https://<app>.ghostbuild.dev URL.'
        : 'Call push_files to commit files and ship this project live.',
  });
}

async function handleListFiles(
  args: z.infer<typeof listFilesArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const { project } = resolved;
  const runtime = await readerRuntime(context.request, context.env, context.userId, {
    id: project.id,
    connectionId: project.connectionId,
    readsAsPublic: project.role === 'public',
  });
  if ('refusal' in runtime) {
    return toolError(runtime.refusal);
  }
  const target = new URL('/v1/projects/tree', runtime.endpoint);
  target.searchParams.set('project', project.id);
  if (args.ref) {
    target.searchParams.set('ref', args.ref);
  }
  const response = await fetch(target, {
    headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(context.request) },
  });
  if (!response.ok) {
    return toolError(await readErrorMessage(response, 'Could not list files for this project.'));
  }
  const treeSchema = z.looseObject({
    ref: z.optional(z.string()),
    files: z.array(z.looseObject({ path: z.string(), size: z.optional(z.number()) })),
  });
  const parsed = treeSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return toolError('Could not read file list.');
  }
  return toolOk({
    project: project.fullName ?? project.id,
    ref: parsed.data.ref ?? args.ref ?? project.defaultBranch,
    files: parsed.data.files.map((file) => file.path),
  });
}

async function handleReadFile(
  args: z.infer<typeof readFileArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const { project } = resolved;
  const runtime = await readerRuntime(context.request, context.env, context.userId, {
    id: project.id,
    connectionId: project.connectionId,
    readsAsPublic: project.role === 'public',
  });
  if ('refusal' in runtime) {
    return toolError(runtime.refusal);
  }
  const target = new URL('/v1/projects/blob', runtime.endpoint);
  target.searchParams.set('project', project.id);
  target.searchParams.set('path', args.path);
  if (args.ref) {
    target.searchParams.set('ref', args.ref);
  }
  const response = await fetch(target, {
    headers: { authorization: `Bearer ${runtime.token}`, origin: publicOrigin(context.request) },
  });
  if (!response.ok) {
    return toolError(await readErrorMessage(response, `Could not read "${args.path}".`));
  }
  const blobSchema = z.looseObject({
    path: z.optional(z.string()),
    binary: z.optional(z.boolean()),
    truncated: z.optional(z.boolean()),
    text: z.optional(z.nullable(z.string())),
    size: z.optional(z.number()),
  });
  const parsed = blobSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return toolError(`Could not parse "${args.path}".`);
  }
  if (parsed.data.binary) {
    return toolOk({
      project: project.fullName ?? project.id,
      path: args.path,
      binary: true,
      size: parsed.data.size ?? null,
      note: 'Binary file cannot be displayed as UTF-8 text.',
    });
  }
  return toolOk({
    project: project.fullName ?? project.id,
    path: parsed.data.path ?? args.path,
    truncated: parsed.data.truncated ?? false,
    content: parsed.data.text ?? '',
  });
}

async function handlePushFiles(
  args: z.infer<typeof pushFilesArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const { project } = resolved;
  if (project.role !== 'edit') {
    return toolError('You only have read access to this project. Remix it first with manage_project(action="remix").');
  }
  const runtime = await accountRuntimeFor(context.request, context.env, context.userId, project.connectionId);
  if ('refusal' in runtime) {
    return toolError(runtime.refusal);
  }
  const origin = publicOrigin(context.request);
  const response = await fetch(new URL('/v1/projects/commit', runtime.endpoint), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${runtime.token}`,
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      orgProjectId: project.id,
      branch: args.branch ?? 'main',
      message: args.message ?? 'Update project via GhostBuild MCP',
      files: args.files ?? [],
      deletePaths: args.deletePaths ?? [],
    }),
  });
  if (!response.ok) {
    return toolError(await readErrorMessage(response, 'Could not commit files to this project.'));
  }
  const commitSchema = z.object({
    commit: z.string(),
    branch: z.string(),
    unchanged: z.boolean(),
    deployable: z.boolean(),
  });
  const parsed = commitSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return toolError('Commit completed but response could not be parsed.');
  }
  return toolOk({
    project: project.fullName ?? project.id,
    branch: parsed.data.branch,
    commit: parsed.data.commit.slice(0, 7),
    unchanged: parsed.data.unchanged,
    shippingStarted: parsed.data.deployable,
    projectUrl: projectPageUrl(origin, project),
    nextStep: parsed.data.deployable
      ? 'Build & deploy started. Call get_deploy_status in a few seconds for the live/preview URL.'
      : parsed.data.unchanged
        ? 'No files changed compared to the current commit.'
        : 'Saved as code (add index.html, a web app build script, or ghostbuild.json to ship live).',
  });
}

async function handleGetDeployStatus(
  args: z.infer<typeof deployStatusArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const { project } = resolved;
  const origin = publicOrigin(context.request);
  const runs = await latestDeployments(context.env.DB, project.id, KEPT_DEPLOYMENTS);
  let buildLog: string | null = null;
  let logTarget = runs[0] ?? null;
  if (args.deploymentId) {
    const requested =
      runs.find((run) => run.id === args.deploymentId) ??
      (await findProjectDeployment(context.env.DB, project.id, args.deploymentId));
    if (!requested) {
      return toolError(`Deployment "${args.deploymentId}" was not found for this project.`);
    }
    logTarget = requested;
  }
  if (args.includeLog && logTarget && project.role !== 'public') {
    const runtime = await accountRuntimeFor(context.request, context.env, context.userId, project.connectionId);
    if (!('refusal' in runtime)) {
      const target = new URL('/v1/projects/deploy-log', runtime.endpoint);
      target.search = new URLSearchParams({ project: project.id, deployment: logTarget.id }).toString();
      const logRes = await fetch(target, {
        headers: { authorization: `Bearer ${runtime.token}`, origin },
      });
      if (logRes.ok) {
        buildLog = await logRes.text();
      }
    }
  }
  const deployments = runs.map((run) => ({
    id: run.id,
    kind: run.kind,
    branch: run.branch,
    commit: run.commit.slice(0, 7),
    state: run.state,
    step: run.step,
    url: run.url,
    reason: run.reason,
    updatedAt: new Date(run.updatedAt).toISOString(),
  }));
  const base = {
    project: project.fullName ?? project.id,
    projectUrl: projectPageUrl(origin, project),
    liveUrl: project.siteUrl,
    deployments,
  };
  return buildLog !== null ? toolOk({ ...base, buildLog }) : toolOk(base);
}

async function handleGetRuntimeLogs(
  args: z.infer<typeof runtimeLogsArgsSchema>,
  context: { request: Request; env: Env; userId: string },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const origin = publicOrigin(context.request);
  const logsUrl = new URL('/api/command-line/logs', origin);
  logsUrl.searchParams.set('project', resolved.project.id);
  if (args.since) {
    logsUrl.searchParams.set('since', args.since);
  }
  if (args.errorsOnly) {
    logsUrl.searchParams.set('level', 'error');
  }
  if (args.limit !== undefined) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_WORKER_LOG_LIMIT) {
      return toolError(`Limit must be an integer between 1 and ${MAX_WORKER_LOG_LIMIT}.`);
    }
    logsUrl.searchParams.set('limit', String(args.limit));
  }
  const res = await commandLineLogsAction({
    request: new Request(logsUrl.toString(), {
      headers: { authorization: bearerHeaderOf(context.request) },
    }),
    env: context.env,
  });
  if (!res.ok) {
    return toolError(await readErrorMessage(res, 'Could not fetch runtime logs.'));
  }
  return toolOkText(await res.text());
}

async function handleManageProject(
  args: z.infer<typeof manageProjectArgsSchema>,
  context: { request: Request; env: Env; userId: string; ctx?: ExecutionContext },
): Promise<ToolResult> {
  const resolved = await resolveProjectRef(context.env.DB, context.userId, args.project);
  if ('error' in resolved) {
    return toolError(resolved.error);
  }
  const { project } = resolved;
  const origin = publicOrigin(context.request);
  const auth = bearerHeaderOf(context.request);

  switch (args.action) {
    case 'remix': {
      const copyBody = args.name ? { project: project.id, name: args.name } : { project: project.id };
      const res = await commandLineCopyProjectAction({
        request: new Request(`${origin}/api/command-line/projects/copy`, {
          method: 'POST',
          headers: { authorization: auth, 'content-type': 'application/json' },
          body: JSON.stringify(copyBody),
        }),
        env: context.env,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not remix this project.'));
      }
      const copiedSchema = z.object({
        project: z.object({
          id: z.string(),
          fullName: z.nullable(z.string()),
          gitUrl: z.string(),
        }),
      });
      const parsed = copiedSchema.safeParse(await res.json().catch(() => null));
      if (!parsed.success) {
        return toolError('Project was remixed but response could not be parsed.');
      }
      const copy = parsed.data.project;
      return toolOk({
        remixedFrom: project.fullName ?? project.id,
        project: copy.fullName ?? copy.id,
        id: copy.id,
        projectUrl: projectPageUrl(origin, copy),
        gitUrl: copy.gitUrl,
      });
    }
    case 'set_visibility': {
      if (!args.visibility) {
        return toolError('Provide visibility ("public" or "private").');
      }
      const res = await commandLineVisibilityAction({
        request: new Request(`${origin}/api/command-line/projects/visibility`, {
          method: 'POST',
          headers: { authorization: auth, 'content-type': 'application/json' },
          body: JSON.stringify({ project: project.id, visibility: args.visibility }),
        }),
        env: context.env,
        ctx: context.ctx,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not update visibility.'));
      }
      return toolOk({ project: project.fullName ?? project.id, visibility: args.visibility });
    }
    case 'list_secrets': {
      const res = await commandLineSecretsListAction({
        request: new Request(`${origin}/api/command-line/secrets?project=${encodeURIComponent(project.id)}`, {
          headers: { authorization: auth },
        }),
        env: context.env,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not list runtime secrets.'));
      }
      return toolOkText(await res.text());
    }
    case 'set_secret': {
      if (!args.secretName || args.secretValue === undefined) {
        return toolError('Provide both secretName and secretValue.');
      }
      const res = await commandLineSecretsSetAction({
        request: new Request(`${origin}/api/command-line/secrets/set`, {
          method: 'POST',
          headers: { authorization: auth, 'content-type': 'application/json' },
          body: JSON.stringify({ project: project.id, name: args.secretName, value: args.secretValue }),
        }),
        env: context.env,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not save secret.'));
      }
      return toolOk({ project: project.fullName ?? project.id, savedSecret: args.secretName });
    }
    case 'delete_secret': {
      if (!args.secretName) {
        return toolError('Provide secretName to delete.');
      }
      const res = await commandLineSecretsDeleteAction({
        request: new Request(`${origin}/api/command-line/secrets/delete`, {
          method: 'POST',
          headers: { authorization: auth, 'content-type': 'application/json' },
          body: JSON.stringify({ project: project.id, name: args.secretName }),
        }),
        env: context.env,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not delete secret.'));
      }
      return toolOk({ project: project.fullName ?? project.id, deletedSecret: args.secretName });
    }
    case 'delete_project': {
      const res = await deleteManagedProject({
        request: context.request,
        env: context.env,
        userId: context.userId,
        projectId: project.id,
      });
      if (!res.ok) {
        return toolError(await readErrorMessage(res, 'Could not delete project.'));
      }
      return toolOk({ deleted: project.fullName ?? project.id, id: project.id });
    }
  }
}

type RawToolArguments = z.infer<typeof toolCallParamsSchema>['arguments'];

async function dispatchToolCall(
  name: string,
  rawArgs: RawToolArguments,
  context: { request: Request; env: Env; userId: string; ctx?: ExecutionContext },
): Promise<ToolResult> {
  const input = rawArgs ?? {};
  switch (name) {
    case 'list_projects': {
      const parsed = listProjectsArgsSchema.safeParse(input);
      return parsed.success ? handleListProjects(parsed.data, context) : toolError('Invalid list_projects arguments.');
    }
    case 'create_project': {
      const parsed = createProjectArgsSchema.safeParse(input);
      return parsed.success ? handleCreateProject(parsed.data, context) : toolError('Provide a project name.');
    }
    case 'list_files': {
      const parsed = listFilesArgsSchema.safeParse(input);
      return parsed.success ? handleListFiles(parsed.data, context) : toolError('Provide project.');
    }
    case 'read_file': {
      const parsed = readFileArgsSchema.safeParse(input);
      return parsed.success ? handleReadFile(parsed.data, context) : toolError('Provide project and path.');
    }
    case 'push_files': {
      const parsed = pushFilesArgsSchema.safeParse(input);
      return parsed.success
        ? handlePushFiles(parsed.data, context)
        : toolError('Provide project and files or deletePaths.');
    }
    case 'get_deploy_status': {
      const parsed = deployStatusArgsSchema.safeParse(input);
      return parsed.success ? handleGetDeployStatus(parsed.data, context) : toolError('Provide project.');
    }
    case 'get_runtime_logs': {
      const parsed = runtimeLogsArgsSchema.safeParse(input);
      return parsed.success ? handleGetRuntimeLogs(parsed.data, context) : toolError('Provide project.');
    }
    case 'manage_project': {
      const parsed = manageProjectArgsSchema.safeParse(input);
      return parsed.success ? handleManageProject(parsed.data, context) : toolError('Provide action and project.');
    }
    default:
      return toolError(`Unknown tool "${name}".`);
  }
}

function negotiatedProtocolVersion(requested?: string): string {
  if (requested && SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

async function handleJsonRpcMessage(
  msg: z.infer<typeof jsonRpcMessageSchema>,
  context: { request: Request; env: Env; userId: string; ctx?: ExecutionContext },
): Promise<JsonRpcReply | null> {
  // JSON-RPC notifications (no `id`) receive no response payload.
  if (msg.id === undefined) {
    return null;
  }
  const id = msg.id;
  switch (msg.method) {
    case 'initialize': {
      const parsed = initializeParamsSchema.safeParse(msg.params ?? {});
      const protocolVersion = negotiatedProtocolVersion(parsed.success ? parsed.data.protocolVersion : undefined);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        },
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    case 'prompts/list':
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    case 'tools/call': {
      const parsed = toolCallParamsSchema.safeParse(msg.params ?? null);
      if (!parsed.success) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Provide tool name and arguments.' } };
      }
      const result = await dispatchToolCall(parsed.data.name, parsed.data.arguments ?? {}, context);
      return { jsonrpc: '2.0', id, result };
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

function mcpUnauthorized(request: Request): Response {
  const origin = publicOrigin(request);
  return Response.json(
    {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: 'Authentication required. Complete OAuth sign-in or provide a Bearer token.' },
    },
    {
      status: 401,
      headers: {
        ...NO_STORE,
        ...mcpCorsHeaders(),
        'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="${MCP_SCOPE}"`,
      },
    },
  );
}

/**
 * `/mcp`: Stateless Streamable HTTP MCP server (MCP 2025-03-26 / 2025-06-18) with OAuth 2.1 + Bearer auth.
 * Works natively with Antigravity Desktop, Claude Desktop, and Codex Desktop.
 */
export async function mcpAction({
  request,
  env,
  ctx,
}: {
  request: Request;
  env: Env;
  ctx?: ExecutionContext;
}): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return mcpOptionsAction();
  }
  if (request.method === 'DELETE') {
    return new Response(null, { status: 204, headers: { ...NO_STORE, ...mcpCorsHeaders() } });
  }
  const userId = await tokenUser(request, env);
  if (!userId) {
    return mcpUnauthorized(request);
  }
  if (request.method !== 'POST') {
    return new Response(null, {
      status: 405,
      headers: { ...NO_STORE, ...mcpCorsHeaders(), allow: 'POST, DELETE, OPTIONS' },
    });
  }

  let parsedBody: ReturnType<typeof jsonRpcBodySchema.safeParse>;
  try {
    parsedBody = jsonRpcBodySchema.safeParse(await request.json());
  } catch {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON.' } },
      { status: 400, headers: { ...NO_STORE, ...mcpCorsHeaders() } },
    );
  }
  if (!parsedBody.success) {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } },
      { status: 400, headers: { ...NO_STORE, ...mcpCorsHeaders() } },
    );
  }

  const context = { request, env, userId, ctx };
  if (Array.isArray(parsedBody.data)) {
    const replies = (await Promise.all(parsedBody.data.map((msg) => handleJsonRpcMessage(msg, context)))).filter(
      (reply): reply is JsonRpcReply => reply !== null,
    );
    if (replies.length === 0) {
      return new Response(null, { status: 202, headers: { ...NO_STORE, ...mcpCorsHeaders() } });
    }
    return Response.json(replies, { headers: { ...NO_STORE, ...mcpCorsHeaders() } });
  }

  const reply = await handleJsonRpcMessage(parsedBody.data, context);
  if (reply === null) {
    return new Response(null, { status: 202, headers: { ...NO_STORE, ...mcpCorsHeaders() } });
  }
  return Response.json(reply, { headers: { ...NO_STORE, ...mcpCorsHeaders() } });
}
