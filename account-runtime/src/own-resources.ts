import * as z from 'zod/mini';
import {
  isProjectScopedResourceName,
  projectResourcePrefix,
  type workerSettingsSchema,
} from '../../app/lib/.server/cloudflare/deploy-api-policy';
import type { SealedWorkerConfig } from './cf-deploy';
import { parseJson } from './parse-json';

/**
 * The databases, KV stores and buckets a Worker's settings ask for without saying which: the ones its live version
 * has, else the project's own by their scoped name, made when they aren't there yet. `cf` would make them too, but it
 * names a KV store itself, and a project's may only go by the project's own names.
 */

type Send = (path: string, init?: RequestInit) => Promise<Response>;

const PAGE = 100;
const resourceSchema = z.looseObject({
  id: z.optional(z.string()),
  uuid: z.optional(z.string()),
  name: z.optional(z.string()),
  title: z.optional(z.string()),
});
const oneSchema = z.object({ result: resourceSchema });
const listSchema = z.object({ result: z.array(resourceSchema) });

const KINDS = {
  d1: { what: 'the database', path: '/d1/database', field: 'name' },
  kv: { what: 'the KV store', path: '/storage/kv/namespaces', field: 'title' },
} as const;

/** What the live Worker's settings call each kind of resource that Build Output's do. */
const LIVE_TYPES = new Map([
  ['d1', 'd1'],
  ['kv', 'kv_namespace'],
  ['r2', 'r2_bucket'],
  ['queue', 'queue'],
  ['workflow', 'workflow'],
]);

/** `name`, or what its variable is called, as one of the project's own: under its `p-<id12>-` prefix. */
function ownName(name: string | undefined, variable: string, projectId: string): string {
  const fallback = variable.toLowerCase();
  const plain =
    (name || fallback)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback;
  const own = isProjectScopedResourceName(plain, projectId) ? plain : `${projectResourcePrefix(projectId)}${plain}`;
  return own.slice(0, 63);
}

async function answered<T>(what: string, schema: z.ZodMiniType<T>, response: Response): Promise<T> {
  const text = await response.text();
  const parsed = response.ok ? parseJson(text, schema) : undefined;
  if (parsed === undefined) {
    throw new Error(`${what} failed (${response.status}): ${text.slice(0, 1_000)}`);
  }
  return parsed;
}

const toMake = (body: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function ownId(kind: keyof typeof KINDS, name: string, send: Send): Promise<string> {
  const { what, path, field } = KINDS[kind];
  for (let page = 1; ; page += 1) {
    const listing = await send(`${path}?per_page=${PAGE}&page=${page}`);
    const { result } = await answered(`Looking for ${what} ${name}`, listSchema, listing);
    const found = result.find((resource) => resource[field] === name);
    const id = found?.uuid ?? found?.id;
    if (id) {
      return id;
    }
    if (result.length < PAGE) {
      break;
    }
  }
  const made = await answered(`Making ${what} ${name}`, oneSchema, await send(path, toMake({ [field]: name })));
  const id = made.result.uuid ?? made.result.id;
  if (!id) {
    throw new Error(`Making ${what} ${name} gave no id.`);
  }
  return id;
}

async function makeBucket(name: string, send: Send): Promise<void> {
  const there = await send(`/r2/buckets/${name}`);
  await there.body?.cancel();
  if (there.status === 404) {
    await answered(`Making the bucket ${name}`, z.looseObject({}), await send('/r2/buckets', toMake({ name })));
  }
}

/** `config` with every resource the project's own, and there; `live` is what the project's Worker uses now, if any. */
export async function withOwnResources(args: {
  config: SealedWorkerConfig;
  projectId: string;
  live: z.infer<typeof workerSettingsSchema> | null;
  send: Send;
}): Promise<SealedWorkerConfig> {
  const { config, projectId, send } = args;
  const env: NonNullable<SealedWorkerConfig['env']> = {};
  for (const [variable, binding] of Object.entries(config.env ?? {})) {
    const live = args.live?.bindings?.find(
      ({ name, type }) => name === variable && type === LIVE_TYPES.get(binding.type),
    );
    const { name, ...settings } = binding;
    // A project from before these names keeps what its live Worker has under another.
    const liveName = live?.bucket_name ?? live?.queue_name ?? live?.workflow_name;
    const own = liveName && (!name || name === liveName) ? liveName : ownName(name, variable, projectId);
    switch (binding.type) {
      case 'd1':
        env[variable] = binding.id
          ? binding
          : { ...binding, name: own, id: live?.id ?? live?.database_id ?? (await ownId('d1', own, send)) };
        break;
      case 'kv':
        // Build Output has no place for a KV store's name.
        env[variable] = { ...settings, id: binding.id ?? live?.namespace_id ?? (await ownId('kv', own, send)) };
        break;
      case 'r2':
        if (own !== liveName) {
          await makeBucket(own, send);
        }
        env[variable] = { ...binding, name: own };
        break;
      case 'queue':
      case 'workflow':
        env[variable] = { ...binding, name: own };
        break;
      default:
        env[variable] = binding;
    }
  }
  const liveWorkflows = new Set(args.live?.bindings?.map((binding) => binding.workflow_name));
  // A Workflow goes by one name where it is bound and where its class is exported.
  const exports = Object.entries(config.exports ?? {}).map(([variable, declared]) => {
    const { name, type } = declared;
    const isNew = type === 'workflow' && name && !liveWorkflows.has(name);
    return [variable, isNew ? { ...declared, name: ownName(name, variable, projectId) } : declared];
  });
  return {
    ...config,
    ...(config.env && { env }),
    ...(config.exports && { exports: Object.fromEntries(exports) }),
  };
}
