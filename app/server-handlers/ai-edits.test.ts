import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACCOUNT_RUNTIME_PROTOCOL_VERSION } from '@cloudchef/account-runtime/protocol';
import { ACCOUNT_RUNTIME_SHA256 } from '~/generated/account-runtime.generated';
import { ACCOUNT_RUNTIME_IMAGE } from '~/lib/.server/cloudflare/account-runtime-image';
import { ORG, teamFixture } from '~/test/project-fixture';
import {
  projectAiEditDiscardAction,
  projectAiEditPublishAction,
  projectAiEditStartAction,
  projectAiEditStatusAction,
} from './ai-edits';

const SITE = '44444444-4444-4444-8444-444444444444';
const EDIT_ID = '55555555-5555-4555-8555-555555555555';
const COMMIT_PREVIEW = 'b'.repeat(40);

afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup() {
  const fixture = await teamFixture();
  fixture.database.exec(`
    INSERT INTO account_runtimes (connection_id, connection_generation, worker_name, endpoint, runtime_version, image_digest, protocol_version, status, created_at, updated_at)
      VALUES ('team-connection', 2, 'cloudchef-account-test', 'https://runtime.example', '${ACCOUNT_RUNTIME_SHA256}', '${ACCOUNT_RUNTIME_IMAGE}', ${ACCOUNT_RUNTIME_PROTOCOL_VERSION}, 'ready', 1, 1);
    INSERT INTO org_projects (id, connection_id, org_id, name, slug, artifact_repo, visibility, created_from, created_by, created_at)
      VALUES ('${SITE}', 'team-connection', '${ORG}', 'Sara Site', 'sara-site', 't-sara-site', 'private', 'zip', '${fixture.admin.userId}', 1);
    INSERT INTO org_project_access (project_id, user_id, role, granted_at)
      VALUES ('${SITE}', '${fixture.sara.userId}', 'edit', 1);
    INSERT INTO project_deployments (id, project_id, kind, branch, commit_sha, state, url, worker_name, created_at, updated_at)
      VALUES ('dep-preview', '${SITE}', 'preview', 'edit/55555555', '${COMMIT_PREVIEW}', 'succeeded', 'https://edit-55555555-sara-site.example.workers.dev', 'sara-site', 20, 20);
  `);
  const browserPost = (
    cookie: string,
    path: string,
    body: { prompt?: string; provider?: string; apiKey?: string; editId?: string },
  ) =>
    new Request(`https://cloudchef.build${path}`, {
      method: 'POST',
      headers: { Origin: 'https://cloudchef.build', 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body),
    });
  const browserGet = (cookie: string, path: string) =>
    new Request(`https://cloudchef.build${path}`, {
      method: 'GET',
      headers: { Origin: 'https://cloudchef.build', cookie },
    });
  return { ...fixture, browserPost, browserGet };
}

describe('project AI edit endpoints (Ask Gemini)', () => {
  it('lets a shared Can-edit collaborator (Sara) start, poll preview URL, publish, and discard without storing keys in D1', async () => {
    const { env, database, sara, browserPost, browserGet } = await setup();
    const runtimeCalls: string[] = [];
    const ephemeralKey = 'sk-or-v1-sara-browser-only-key-9999';

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      runtimeCalls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname === '/v1/projects/ai-edit' && init?.method === 'POST') {
        const sent = JSON.parse(String(init.body));
        expect(sent.apiKey).toBe(ephemeralKey);
        return Response.json(
          {
            edit: {
              editId: EDIT_ID,
              orgProjectId: SITE,
              userId: sara.userId,
              branch: 'edit/55555555',
              commit: null,
              state: 'running',
              stepLabel: 'Preparing your app…',
              summary: null,
              changedFiles: [],
              error: null,
              createdAt: 10,
              updatedAt: 10,
            },
          },
          { status: 202 },
        );
      }
      if (url.pathname === '/v1/projects/ai-edit') {
        return Response.json({
          edit: {
            editId: EDIT_ID,
            orgProjectId: SITE,
            userId: sara.userId,
            branch: 'edit/55555555',
            commit: COMMIT_PREVIEW,
            state: 'building_preview',
            stepLabel: 'Building your live preview…',
            summary: 'Updated hero headline to Spring Retreat 2027.',
            changedFiles: ['src/routes/index.tsx'],
            error: null,
            createdAt: 10,
            updatedAt: 20,
          },
        });
      }
      if (url.pathname === '/v1/projects/ai-edit/publish') {
        return Response.json(
          {
            edit: {
              editId: EDIT_ID,
              orgProjectId: SITE,
              userId: sara.userId,
              branch: 'edit/55555555',
              commit: COMMIT_PREVIEW,
              state: 'published',
              stepLabel: 'Publishing live…',
              summary: 'Updated hero headline to Spring Retreat 2027.',
              changedFiles: ['src/routes/index.tsx'],
              error: null,
              createdAt: 10,
              updatedAt: 30,
            },
          },
          { status: 202 },
        );
      }
      return Response.json({ edit: null });
    });

    const started = await projectAiEditStartAction({
      request: browserPost(sara.cookie, `/api/projects/${SITE}/ai-edit/start`, {
        prompt: 'Update hero headline to Spring Retreat 2027',
        provider: 'openrouter',
        apiKey: ephemeralKey,
      }),
      env,
    });
    expect(started.status).toBe(202);

    const status = await projectAiEditStatusAction({
      request: browserGet(sara.cookie, `/api/projects/${SITE}/ai-edit?editId=${EDIT_ID}`),
      env,
    });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      edit: {
        editId: EDIT_ID,
        state: 'ready',
        previewUrl: 'https://edit-55555555-sara-site.example.workers.dev',
        summary: 'Updated hero headline to Spring Retreat 2027.',
      },
    });

    const published = await projectAiEditPublishAction({
      request: browserPost(sara.cookie, `/api/projects/${SITE}/ai-edit/publish`, { editId: EDIT_ID }),
      env,
    });
    expect(published.status).toBe(202);

    const discarded = await projectAiEditDiscardAction({
      request: browserPost(sara.cookie, `/api/projects/${SITE}/ai-edit/discard`, { editId: EDIT_ID }),
      env,
    });
    expect(discarded.status).toBe(200);

    expect(runtimeCalls).toEqual([
      'POST /v1/projects/ai-edit',
      'GET /v1/projects/ai-edit',
      'POST /v1/projects/ai-edit/publish',
      'POST /v1/projects/ai-edit/discard',
    ]);

    // Verify Sara's API key was NEVER written anywhere in CloudChef D1.
    const tables = z
      .array(z.object({ name: z.string() }))
      .parse(
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all(),
      );
    for (const { name } of tables) {
      const rows = database.prepare(`SELECT * FROM "${name}"`).all();
      expect(JSON.stringify(rows)).not.toContain(ephemeralKey);
    }
  });

  it('forbids view-only members from invoking Ask Gemini', async () => {
    const { env, database, sara, browserPost } = await setup();
    database.exec(
      `UPDATE org_project_access SET role = 'view' WHERE project_id = '${SITE}' AND user_id = '${sara.userId}'`,
    );

    const refused = await projectAiEditStartAction({
      request: browserPost(sara.cookie, `/api/projects/${SITE}/ai-edit/start`, {
        prompt: 'Change color',
        provider: 'openrouter',
        apiKey: 'sk-or-v1-test-key-1234',
      }),
      env,
    });
    expect(refused.status).toBe(403);
  });
});
