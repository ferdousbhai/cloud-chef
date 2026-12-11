import * as z from 'zod/mini';
import { publicOrigin } from '~/lib/.server/public-origin';
import { readJsonRequest } from '~/lib/.server/request-guards';
import { findAccessibleProject } from '~/lib/cloudflare/data/org-projects.server';
import { latestDeployments } from '~/lib/cloudflare/data/project-deployments.server';
import { accountRuntimeFor } from './command-line';
import { projectIdOfPath } from './projects';
import { signedIn } from './signed-in';

/**
 * Control-plane proxy for Gemini 4 Neon preview edits (`Ask Gemini`).
 *
 * Zero-key-storage invariant: the caller's AI API key is sent from their browser only for the single edit start
 * request, forwarded straight to their project's account runtime Durable Object in memory, and NEVER persisted in
 * CloudChef D1, KV, R2, or logs.
 */

export const PROJECT_AI_EDIT_STATUS_ROUTE = '/api/projects/:projectId/ai-edit';
export const PROJECT_AI_EDIT_START_ROUTE = '/api/projects/:projectId/ai-edit/start';
export const PROJECT_AI_EDIT_PUBLISH_ROUTE = '/api/projects/:projectId/ai-edit/publish';
export const PROJECT_AI_EDIT_DISCARD_ROUTE = '/api/projects/:projectId/ai-edit/discard';

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

const aiEditStartBodySchema = z.strictObject({
  prompt: z.string().check(z.trim(), z.minLength(1, 'Tell Gemini what to change.'), z.maxLength(4_000)),
  provider: z.enum(['openrouter', 'google']),
  apiKey: z.string().check(z.trim(), z.minLength(8, 'Connect your AI account first.'), z.maxLength(512)),
  branch: z.optional(z.string().check(z.regex(/^edit\/[a-z0-9-]{4,40}$/))),
});

const aiEditActionBodySchema = z.strictObject({
  editId: z.uuid(),
});

const runtimeEditSchema = z.object({
  edit: z.nullable(
    z.object({
      editId: z.uuid(),
      orgProjectId: z.uuid(),
      userId: z.string(),
      branch: z.string(),
      commit: z.nullable(z.string()),
      state: z.enum(['running', 'building_preview', 'ready', 'published', 'failed', 'discarded']),
      stepLabel: z.string(),
      summary: z.nullable(z.string()),
      changedFiles: z.array(z.string()),
      error: z.nullable(z.string()),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
  ),
});

async function requireEditableProject(request: Request, env: Env, userId: string) {
  const projectId = projectIdOfPath(new URL(request.url).pathname) ?? '';
  const project = await findAccessibleProject(env.DB, projectId, userId);
  if (!project) {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE });
  }
  if (project.role !== 'edit') {
    return Response.json({ error: 'You can view this app but not edit it.' }, { status: 403, headers: NO_STORE });
  }
  const runtime = await accountRuntimeFor(request, env, userId, project.connectionId);
  if ('refusal' in runtime) {
    return Response.json({ error: runtime.refusal }, { status: runtime.status, headers: NO_STORE });
  }
  return { project, runtime };
}

/** `POST /api/projects/:projectId/ai-edit/start`: forwards an ephemeral AI edit request to the account runtime. */
export function projectAiEditStartAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, aiEditStartBodySchema, 'Tell Gemini what you would like to change.');
    if ('response' in body) {
      return body.response;
    }
    const opened = await requireEditableProject(request, env, session.user.id);
    if (opened instanceof Response) {
      return opened;
    }
    const payload = body.data.branch
      ? {
          orgProjectId: opened.project.id,
          prompt: body.data.prompt,
          provider: body.data.provider,
          apiKey: body.data.apiKey,
          branch: body.data.branch,
        }
      : {
          orgProjectId: opened.project.id,
          prompt: body.data.prompt,
          provider: body.data.provider,
          apiKey: body.data.apiKey,
        };
    const answer = await fetch(new URL('/v1/projects/ai-edit', opened.runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${opened.runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
    });
  });
}

/**
 * `GET /api/projects/:projectId/ai-edit[?editId=<id>]`: returns the current Gemini edit run enriched with live
 * preview deployment status & URL from `project_deployments`.
 */
export function projectAiEditStatusAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const opened = await requireEditableProject(request, env, session.user.id);
    if (opened instanceof Response) {
      return opened;
    }
    const url = new URL(request.url);
    const editId = url.searchParams.get('editId');
    const target = new URL('/v1/projects/ai-edit', opened.runtime.endpoint);
    target.searchParams.set('project', opened.project.id);
    if (editId) {
      target.searchParams.set('editId', editId);
    }
    const answer = await fetch(target, {
      headers: { authorization: `Bearer ${opened.runtime.token}`, origin: publicOrigin(request) },
    });
    if (!answer.ok) {
      return new Response(answer.body, {
        status: answer.status,
        headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
      });
    }
    const parsed = runtimeEditSchema.safeParse(await answer.json().catch(() => null));
    if (!parsed.success || !parsed.data.edit) {
      return Response.json({ edit: null }, { headers: NO_STORE });
    }
    const edit = parsed.data.edit;
    let previewUrl: string | null = null;
    let state = edit.state;
    let stepLabel = edit.stepLabel;
    let error = edit.error;

    if (edit.commit && (edit.state === 'building_preview' || edit.state === 'ready')) {
      const deploys = await latestDeployments(env.DB, opened.project.id, 15);
      const run = deploys.find((item) => item.branch === edit.branch && item.commit === edit.commit);
      if (run) {
        if (run.state === 'succeeded') {
          state = 'ready';
          stepLabel = 'Preview ready';
          previewUrl = run.url;
        } else if (run.state === 'failed' || run.state === 'not_deployable') {
          state = 'failed';
          stepLabel = 'Preview build failed';
          error = run.reason ?? 'The preview could not be built.';
        } else if (run.step === 'publishing') {
          stepLabel = 'Publishing your live preview…';
        } else if (run.step === 'building') {
          stepLabel = 'Building your live preview…';
        }
      }
    }

    return Response.json(
      {
        edit: {
          ...edit,
          state,
          stepLabel,
          error,
          previewUrl,
        },
      },
      { headers: NO_STORE },
    );
  });
}

/** `POST /api/projects/:projectId/ai-edit/publish`: merges an approved preview branch into `main` and publishes live. */
export function projectAiEditPublishAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, aiEditActionBodySchema, 'Name the preview edit to publish.');
    if ('response' in body) {
      return body.response;
    }
    const opened = await requireEditableProject(request, env, session.user.id);
    if (opened instanceof Response) {
      return opened;
    }
    const answer = await fetch(new URL('/v1/projects/ai-edit/publish', opened.runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${opened.runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orgProjectId: opened.project.id, editId: body.data.editId }),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
    });
  });
}

/** `POST /api/projects/:projectId/ai-edit/discard`: deletes the preview branch without touching live `main`. */
export function projectAiEditDiscardAction({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return signedIn(request, env, async ({ session }) => {
    const body = await readJsonRequest(request, aiEditActionBodySchema, 'Name the preview edit to discard.');
    if ('response' in body) {
      return body.response;
    }
    const opened = await requireEditableProject(request, env, session.user.id);
    if (opened instanceof Response) {
      return opened;
    }
    const answer = await fetch(new URL('/v1/projects/ai-edit/discard', opened.runtime.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${opened.runtime.token}`,
        origin: publicOrigin(request),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orgProjectId: opened.project.id, editId: body.data.editId }),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', ...NO_STORE },
    });
  });
}
