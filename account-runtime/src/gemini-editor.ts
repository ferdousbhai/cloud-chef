import * as z from 'zod/mini';
import { isSecretFilePath, scanTextForSecrets } from '../../app/lib/.server/cloudflare/secret-scanner';

/**
 * Minimal, self-contained Gemini 4 Neon editor runner executed inside `ProjectBuilder` Durable Object.
 *
 * Security invariants:
 * - The user's AI key exists ONLY as a local parameter on this async call stack (never stored in D1, never stored in
 *   DO SQLite, never logged, never passed into the build container).
 * - All workspace operations go through `EditorWorkspace` (executed as the unprivileged `build` user with no
 *   Cloudflare tokens and no git write credentials).
 * - Secret file paths and hardcoded secret values are blocked before writing.
 */

export type AiProvider = 'openrouter' | 'google';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODEL = 'google/gemini-4-neon';
const GOOGLE_GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent';
const MAX_TURNS = 16;
const MAX_REPAIR_TURNS = 2;
const MAX_TOOL_OUTPUT_CHARS = 24_000;

export type EditorWorkspace = {
  listFiles(dir?: string): Promise<string[]>;
  readFile(path: string, startLine?: number, endLine?: number): Promise<string>;
  writeFile(path: string, content: string): Promise<string>;
  editFile(path: string, oldText: string, newText: string): Promise<string>;
  deleteFile(path: string): Promise<string>;
  runBuild(): Promise<{ ok: boolean; output: string }>;
};

export type GeminiEditResult = {
  summary: string;
  buildPassed: boolean;
  turns: number;
};

const toolArgsSchema = z.object({
  dir: z.optional(z.string()),
  path: z.optional(z.string()),
  startLine: z.optional(z.int().check(z.positive())),
  endLine: z.optional(z.int().check(z.positive())),
  oldText: z.optional(z.string()),
  newText: z.optional(z.string()),
  content: z.optional(z.string()),
});
type ToolArgs = z.infer<typeof toolArgsSchema>;

type ToolCall = {
  id: string;
  name: string;
  args: ToolArgs;
};

type ModelReply = {
  text: string;
  toolCalls: ToolCall[];
};

const SYSTEM_PROMPT = [
  'You are Gemini 4 Neon helping a non-technical app owner update their live Cloudflare Workers website on CloudChef.',
  'Workflow:',
  '1. Start by calling list_files and read_file on the relevant files so you understand the project structure and style.',
  '2. Make clean, minimal, well-crafted edits using edit_file (preferred for existing files) or write_file.',
  '3. Never commit secrets, API keys, or .env files. Never delete cloudflare.config.ts or package.json.',
  '4. After making edits, call run_build to verify the site builds cleanly with zero errors. If run_build fails, inspect the error and fix it.',
  '5. Once run_build passes (or if no code changes were needed), stop calling tools and reply with a short, warm, plain-English 1-2 sentence summary of what you changed (no jargon, no markdown code dumps).',
].join('\n');

const TOOL_SPECS = [
  {
    name: 'list_files',
    description:
      'List project files (excluding node_modules, .git, and build output). Optional relative directory prefix.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Optional relative folder path (e.g. "src" or "app").' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file in the project. Optionally specify 1-based startLine and endLine.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line.' },
        endLine: { type: 'integer', description: 'Optional 1-based inclusive end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text snippet inside an existing file with newText.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file.' },
        oldText: { type: 'string', description: 'Exact existing text to replace (must appear once).' },
        newText: { type: 'string', description: 'Replacement text.' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or replace the entire contents of an existing file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file.' },
        content: { type: 'string', description: 'Full file content.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file from the project.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to delete.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'run_build',
    description: 'Run the project build to verify there are no TypeScript, bundling, or syntax errors.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
] as const;

/** Normalizes and validates a relative workspace file path; throws on traversal, `.git/`, or secret files. */
export function safeRelativePath(raw: string): string {
  const cleaned = raw.trim().replace(/^\/+/, '').replace(/\\/g, '/');
  if (!cleaned || cleaned.length > 512 || cleaned.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const segments = cleaned.split('/');
  if (segments.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`Path "${raw}" is not allowed.`);
  }
  if (segments[0] === '.git' || segments[0] === 'node_modules' || segments[0] === '.cloudflare') {
    throw new Error(`Editing inside "${segments[0]}/" is not allowed.`);
  }
  if (isSecretFilePath(cleaned)) {
    throw new Error(`Reading or writing secret file "${cleaned}" is not allowed.`);
  }
  return cleaned;
}

function truncate(text: string, max = MAX_TOOL_OUTPUT_CHARS): string {
  if (text.length <= max) {
    return text;
  }
  const head = Math.floor(max * 0.4);
  const tail = max - head - 40;
  return `${text.slice(0, head)}\n...[truncated]...\n${text.slice(text.length - tail)}`;
}

function requiredString(value: string | undefined, key: string): string {
  if (value === undefined) {
    throw new Error(`Missing string argument "${key}".`);
  }
  return value;
}

const openRouterResponseSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.optional(z.nullable(z.string())),
        tool_calls: z.optional(
          z.array(
            z.object({
              id: z.string(),
              function: z.object({
                name: z.string(),
                arguments: z.string(),
              }),
            }),
          ),
        ),
      }),
    }),
  ),
});

const googleResponseSchema = z.object({
  candidates: z.optional(
    z.array(
      z.object({
        content: z.optional(
          z.object({
            parts: z.array(
              z.object({
                text: z.optional(z.string()),
                functionCall: z.optional(
                  z.object({
                    name: z.string(),
                    args: z.optional(toolArgsSchema),
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
  ),
});

const apiErrorSchema = z.object({
  error: z.optional(z.union([z.string(), z.object({ message: z.optional(z.string()) })])),
});

async function readApiError(response: Response, provider: AiProvider): Promise<string> {
  const parsed = apiErrorSchema.safeParse(await response.json().catch(() => null));
  const rawError = parsed.success ? parsed.data.error : undefined;
  const asString = z.string().safeParse(rawError);
  const asObject = z.object({ message: z.string() }).safeParse(rawError);
  const detail = asString.success ? asString.data : asObject.success ? asObject.data.message : undefined;
  if (response.status === 401 || response.status === 403) {
    return provider === 'openrouter'
      ? 'Your OpenRouter connection was declined. Reconnect OpenRouter and try again.'
      : 'Your Google AI Studio key was declined. Check your key and billing in Google AI Studio.';
  }
  if (response.status === 402) {
    return 'Your AI account needs credits or billing enabled before Gemini 4 Neon can run.';
  }
  if (response.status === 429) {
    return 'Gemini 4 Neon is temporarily rate-limited on your account. Try again in a minute.';
  }
  return detail ? `Gemini 4 Neon error: ${detail.slice(0, 220)}` : `Gemini 4 Neon request failed (${response.status}).`;
}

type ConversationEntry =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

type OpenRouterAssistantMessage = {
  role: 'assistant';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
};

async function callOpenRouter(
  history: readonly ConversationEntry[],
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<ModelReply> {
  const messages: unknown[] = [{ role: 'system', content: SYSTEM_PROMPT }];
  for (const item of history) {
    if (item.role === 'user') {
      messages.push({ role: 'user', content: item.text });
    } else if (item.role === 'assistant') {
      const assistantMessage: OpenRouterAssistantMessage = { role: 'assistant', content: item.text || null };
      if (item.toolCalls.length > 0) {
        assistantMessage.tool_calls = item.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }));
      }
      messages.push(assistantMessage);
    } else {
      messages.push({
        role: 'tool',
        tool_call_id: item.toolCallId,
        content: item.content,
      });
    }
  }
  const response = await fetchImpl(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://cloudchef.build',
      'X-Title': 'CloudChef',
    },
    body: JSON.stringify({
      model: OPENROUTER_MODEL,
      messages,
      tools: TOOL_SPECS.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })),
    }),
  });
  if (!response.ok) {
    throw new Error(await readApiError(response, 'openrouter'));
  }
  const parsed = openRouterResponseSchema.safeParse(await response.json().catch(() => null));
  const message = parsed.success ? parsed.data.choices[0]?.message : undefined;
  if (!message) {
    throw new Error('Gemini 4 Neon returned an empty response.');
  }
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call) => {
    let args: ToolArgs = {};
    try {
      const decoded = toolArgsSchema.safeParse(JSON.parse(call.function.arguments || '{}'));
      if (decoded.success) {
        args = decoded.data;
      }
    } catch {
      args = {};
    }
    return { id: call.id, name: call.function.name, args };
  });
  return { text: message.content?.trim() ?? '', toolCalls };
}

async function callGoogleGemini(
  history: readonly ConversationEntry[],
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<ModelReply> {
  const contents: { role: 'user' | 'model'; parts: object[] }[] = [];
  for (const item of history) {
    if (item.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: item.text }] });
    } else if (item.role === 'assistant') {
      const parts: object[] = [];
      if (item.text) {
        parts.push({ text: item.text });
      }
      for (const call of item.toolCalls) {
        parts.push({ functionCall: { name: call.name, args: call.args } });
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
    } else {
      const prev = contents.at(-1);
      const responsePart = {
        functionResponse: { name: item.name, response: { result: item.content } },
      };
      if (prev?.role === 'user') {
        prev.parts.push(responsePart);
      } else {
        contents.push({ role: 'user', parts: [responsePart] });
      }
    }
  }
  const response = await fetchImpl(GOOGLE_GEMINI_URL, {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      tools: [
        {
          functionDeclarations: TOOL_SPECS.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(await readApiError(response, 'google'));
  }
  const parsed = googleResponseSchema.safeParse(await response.json().catch(() => null));
  const parts = parsed.success ? (parsed.data.candidates?.[0]?.content?.parts ?? []) : [];
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part?.text) {
      texts.push(part.text);
    }
    if (part?.functionCall) {
      toolCalls.push({
        id: `call_${i}_${part.functionCall.name}`,
        name: part.functionCall.name,
        args: part.functionCall.args ?? {},
      });
    }
  }
  return { text: texts.join('\n').trim(), toolCalls };
}

/** Runs Gemini 4 Neon on `workspace` to carry out `prompt`, verifying the build before finishing. */
export async function runGeminiEditor(args: {
  provider: AiProvider;
  apiKey: string;
  prompt: string;
  projectName: string;
  workspace: EditorWorkspace;
  onStep?: (label: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<GeminiEditResult> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const history: ConversationEntry[] = [
    {
      role: 'user',
      text: `App name: ${args.projectName}\nOwner request: ${args.prompt}`,
    },
  ];

  let editedAnyFile = false;
  let dirtySinceBuild = false;
  let buildPassed = false;
  let repairCount = 0;
  let lastSummary = '';

  for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
    args.onStep?.(turn === 1 ? 'Gemini 4 Neon is reviewing your app…' : 'Gemini 4 Neon is working on your change…');
    const reply =
      args.provider === 'openrouter'
        ? await callOpenRouter(history, args.apiKey, fetchImpl)
        : await callGoogleGemini(history, args.apiKey, fetchImpl);

    if (reply.text) {
      lastSummary = reply.text;
    }
    history.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls });

    if (reply.toolCalls.length === 0) {
      if (editedAnyFile && dirtySinceBuild) {
        args.onStep?.('Checking that your app builds cleanly…');
        const check = await args.workspace.runBuild();
        if (check.ok) {
          dirtySinceBuild = false;
          buildPassed = true;
          return {
            summary: lastSummary || 'Updated your app and verified the build.',
            buildPassed: true,
            turns: turn,
          };
        }
        repairCount += 1;
        if (repairCount > MAX_REPAIR_TURNS) {
          throw new Error(`The build failed after Gemini’s edits: ${truncate(check.output, 300)}`);
        }
        history.push({
          role: 'user',
          text: `The build failed after your edits. Please fix these errors and run run_build again:\n${truncate(check.output, 8_000)}`,
        });
        continue;
      }
      return {
        summary: lastSummary || 'Finished reviewing your app.',
        buildPassed: !editedAnyFile || buildPassed,
        turns: turn,
      };
    }

    for (const call of reply.toolCalls) {
      let output: string;
      try {
        switch (call.name) {
          case 'list_files': {
            const dir = call.args.dir?.trim() ? safeRelativePath(call.args.dir) : undefined;
            args.onStep?.(dir ? `Looking in ${dir}…` : 'Looking through your app files…');
            const files = await args.workspace.listFiles(dir);
            output = files.length > 0 ? files.join('\n') : '(no files found)';
            break;
          }
          case 'read_file': {
            const path = safeRelativePath(requiredString(call.args.path, 'path'));
            args.onStep?.(`Reading ${path}…`);
            output = await args.workspace.readFile(path, call.args.startLine, call.args.endLine);
            break;
          }
          case 'edit_file': {
            const path = safeRelativePath(requiredString(call.args.path, 'path'));
            const oldText = requiredString(call.args.oldText, 'oldText');
            const newText = requiredString(call.args.newText, 'newText');
            const secrets = scanTextForSecrets(path, newText);
            if (secrets.length > 0) {
              throw new Error(`Refused to write a secret (${secrets[0]!.label}) into ${path}.`);
            }
            args.onStep?.(`Updating ${path}…`);
            output = await args.workspace.editFile(path, oldText, newText);
            editedAnyFile = true;
            dirtySinceBuild = true;
            buildPassed = false;
            break;
          }
          case 'write_file': {
            const path = safeRelativePath(requiredString(call.args.path, 'path'));
            const content = requiredString(call.args.content, 'content');
            const secrets = scanTextForSecrets(path, content);
            if (secrets.length > 0) {
              throw new Error(`Refused to write a secret (${secrets[0]!.label}) into ${path}.`);
            }
            args.onStep?.(`Saving ${path}…`);
            output = await args.workspace.writeFile(path, content);
            editedAnyFile = true;
            dirtySinceBuild = true;
            buildPassed = false;
            break;
          }
          case 'delete_file': {
            const path = safeRelativePath(requiredString(call.args.path, 'path'));
            if (path === 'cloudflare.config.ts' || path === 'package.json') {
              throw new Error(`Deleting ${path} is not allowed.`);
            }
            args.onStep?.(`Removing ${path}…`);
            output = await args.workspace.deleteFile(path);
            editedAnyFile = true;
            dirtySinceBuild = true;
            buildPassed = false;
            break;
          }
          case 'run_build': {
            args.onStep?.('Checking that your app builds cleanly…');
            const result = await args.workspace.runBuild();
            if (result.ok) {
              dirtySinceBuild = false;
              buildPassed = true;
              output = `Build succeeded.\n${result.output}`;
            } else {
              buildPassed = false;
              output = `Build failed:\n${result.output}`;
            }
            break;
          }
          default:
            output = `Unknown tool "${call.name}".`;
        }
      } catch (error) {
        output = `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      history.push({ role: 'tool', toolCallId: call.id, name: call.name, content: truncate(output) });
    }
  }

  throw new Error('Gemini reached the step limit before finishing. Try asking for one smaller change at a time.');
}
