import * as z from 'zod/mini';
import type { workerSettingsSchema } from '../../app/lib/.server/cloudflare/deploy-api-policy';
import { scopeConfigResourcesForProject, type SealedWorkerConfig } from './cf-deploy';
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
  const bound = new Map(
    (args.live?.bindings ?? []).flatMap((binding) => {
      const { name = '', type } = binding;
      return LIVE_TYPES.get(args.config.env?.[name]?.type ?? '') === type ? [[name, binding]] : [];
    }),
  );
  const config = scopeConfigResourcesForProject(args.config, args.projectId, new Set(bound.keys()));
  const env: NonNullable<SealedWorkerConfig['env']> = {};
  for (const [variable, binding] of Object.entries(config.env ?? {})) {
    const now = bound.get(variable);
    const { name = '', ...settings } = binding;
    if (binding.type === 'd1' && !binding.id) {
      const id = now?.id ?? now?.database_id;
      env[variable] = { ...binding, id: id ?? (await ownId('d1', name, args.send)) };
    } else if (binding.type === 'kv' && !binding.id) {
      const id = now?.namespace_id;
      // Build Output has no place for a KV store's name.
      env[variable] = { ...settings, id: id ?? (await ownId('kv', name, args.send)) };
    } else if (binding.type === 'r2') {
      const bucket = name || (now?.bucket_name ?? '');
      env[variable] = { ...binding, name: bucket };
      if (bucket !== now?.bucket_name) {
        await makeBucket(bucket, args.send);
      }
    } else {
      env[variable] = binding;
    }
  }
  return config.env ? { ...config, env } : config;
}
