import semver from 'semver';
import { parseAllDocuments } from 'yaml';
import * as z from 'zod/mini';
import { NPM_REGISTRY } from './protocol';

/**
 * Which packages a project's build needs and where each goes under `node_modules`: exactly what its `pnpm-lock.yaml`
 * or `package-lock.json` says, or, without one, the newest versions its `package.json` allows. Packages for one
 * platform only are left out (the kernel brings its own builds of those tools), and so are the project's own
 * checkers and deploy tools, which `vite build` never runs.
 */

export type Placement = { dir: string; name: string; url: string; integrity: string | null };

type Package = {
  /** The name it is installed under, which an alias (`npm:`) makes another than the registry's. */
  name: string;
  id: string;
  url: string;
  integrity: string | null;
  dependencies: () => Package[];
};

const TOOLING =
  /^(@types\/|eslint|@eslint\/|typescript-eslint$|@typescript-eslint\/|typescript$|prettier|oxlint|@biomejs\/|vitest$|@vitest\/|jsdom$|happy-dom$|playwright|@playwright\/|husky$|lint-staged$|cf$|wrangler$)/;

/** What the kernel stands in for, wherever it is needed: Cloudflare's Vite plugin runs a Worker locally with it. */
const STOOD_IN = /^(miniflare|@cloudflare\/runtime-types)$/;

const dependenciesSchema = z.optional(z.record(z.string(), z.string()));
const manifestSchema = z.looseObject({
  dependencies: dependenciesSchema,
  devDependencies: dependenciesSchema,
  optionalDependencies: dependenciesSchema,
});
const platformSchema = z.optional(z.array(z.string()));

class InstallError extends Error {}

/** `read` gives a listing from the registry; it isn't asked for anything when there is a lockfile. */
export async function placePackages(
  files: { manifest: string; pnpmLock?: string; npmLock?: string },
  read: (url: string) => Promise<string>,
): Promise<Placement[]> {
  const manifest = manifestSchema.parse(JSON.parse(files.manifest));
  if (files.pnpmLock !== undefined) {
    return hoist(pnpmPackages(files.pnpmLock));
  }
  if (files.npmLock !== undefined) {
    return npmPlacements(files.npmLock);
  }
  return hoist(await newestPackages(manifest, read));
}

function registryUrl(name: string, version: string): string {
  return `${NPM_REGISTRY}/${name}/-/${name.split('/').at(-1)}-${version}.tgz`;
}

/** `name@version`, where a scoped name starts with an `@` of its own. */
function splitId(id: string) {
  const at = id.indexOf('@', 1);
  return { name: id.slice(0, at), version: id.slice(at + 1) };
}

const pnpmDependenciesSchema = z.optional(z.record(z.string(), z.object({ version: z.string() })));
const pnpmLockSchema = z.object({
  patchedDependencies: z.optional(z.looseObject({})),
  importers: z.record(
    z.string(),
    z.object({
      dependencies: pnpmDependenciesSchema,
      devDependencies: pnpmDependenciesSchema,
      optionalDependencies: pnpmDependenciesSchema,
    }),
  ),
  packages: z.optional(
    z.record(
      z.string(),
      z.object({
        resolution: z.looseObject({ integrity: z.optional(z.string()), tarball: z.optional(z.string()) }),
        os: platformSchema,
        cpu: platformSchema,
        libc: platformSchema,
      }),
    ),
  ),
  snapshots: z.optional(
    z.record(
      z.string(),
      z.nullable(z.object({ dependencies: dependenciesSchema, optionalDependencies: dependenciesSchema })),
    ),
  ),
});

/** The project's own packages as a `pnpm-lock.yaml` (version 9) has them. */
function pnpmPackages(text: string): Package[] {
  // pnpm keeps the versions of itself in a document of its own, before the project's.
  const lock = pnpmLockSchema.parse(parseAllDocuments(text).at(-1)?.toJS());
  const root = lock.importers['.'];
  if (!root || Object.keys(lock.importers).length > 1) {
    throw new InstallError('A workspace of several packages needs a build machine.');
  }
  if (lock.patchedDependencies) {
    throw new InstallError('Packages the project patches need a build machine.');
  }
  const packageAt = (name: string, reference: string): Package | null => {
    // A reference is a version, or the whole id of a package installed under another name.
    const plain = `${name}@${reference}`;
    const id = Object.hasOwn(lock.snapshots ?? {}, plain) ? plain : reference;
    // The versions of its peers follow in parentheses.
    const base = id.replace(/\(.*$/, '');
    const entry = lock.packages?.[base];
    if (!entry || entry.resolution.tarball) {
      throw new InstallError(`${name} isn’t from the npm registry.`);
    }
    if (entry.os || entry.cpu || entry.libc || STOOD_IN.test(name)) {
      return null;
    }
    const registry = splitId(base);
    return {
      name,
      id,
      url: registryUrl(registry.name, registry.version),
      integrity: entry.resolution.integrity ?? null,
      dependencies: () =>
        packagesIn({ ...lock.snapshots?.[id]?.dependencies, ...lock.snapshots?.[id]?.optionalDependencies }),
    };
  };
  const packagesIn = (references: Record<string, string>) =>
    Object.entries(references).flatMap(([name, reference]) => packageAt(name, reference) ?? []);
  const direct = { ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies };
  return packagesIn(
    Object.fromEntries(
      Object.entries(direct).flatMap(([name, { version }]) => (TOOLING.test(name) ? [] : [[name, version]])),
    ),
  );
}

/** A folder's `node_modules`: the versions in it, and those something inside it found further up. */
type Place = { dir: string; holds: Map<string, string>; seesAbove: Map<string, string> };

/**
 * Where each package goes so that every one finds the versions it asked for: as high as it can, like npm, beside the
 * one that needs it when another version has that place.
 */
function hoist(direct: Package[]): Placement[] {
  const placeIn = (dir: string): Place => ({ dir, holds: new Map(), seesAbove: new Map() });
  const placements: Placement[] = [];
  const queue: { chain: Place[]; needed: Package[] }[] = [{ chain: [placeIn('')], needed: direct }];
  for (const { chain, needed } of queue) {
    for (const item of needed) {
      let at = chain.findLastIndex((place) => place.holds.has(item.name));
      if (chain[at]?.holds.get(item.name) !== item.id) {
        // Below the nearest other version, and not where it would hide one already found further up.
        at = chain.findIndex((place, index) => index > at && (place.seesAbove.get(item.name) ?? item.id) === item.id);
        const place = chain[at];
        if (!place) {
          throw new InstallError(`Two versions of ${item.name} are needed in one place.`);
        }
        place.holds.set(item.name, item.id);
        const dir = `${place.dir}node_modules/${item.name}`;
        placements.push({ dir, name: item.name, url: item.url, integrity: item.integrity });
        queue.push({ chain: [...chain.slice(0, at + 1), placeIn(`${dir}/`)], needed: item.dependencies() });
      }
      for (const place of chain.slice(at + 1)) {
        place.seesAbove.set(item.name, item.id);
      }
    }
  }
  return placements;
}

const npmEntrySchema = z.looseObject({
  name: z.optional(z.string()),
  version: z.optional(z.string()),
  resolved: z.optional(z.string()),
  integrity: z.optional(z.string()),
  link: z.optional(z.boolean()),
  dependencies: dependenciesSchema,
  devDependencies: dependenciesSchema,
  optionalDependencies: dependenciesSchema,
  peerDependencies: dependenciesSchema,
  os: platformSchema,
  cpu: platformSchema,
  libc: platformSchema,
});
const npmLockSchema = z.object({ packages: z.record(z.string(), npmEntrySchema) });

/** The places a `package-lock.json` gives, of those the build can reach. */
function npmPlacements(text: string): Placement[] {
  const parsed = npmLockSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new InstallError('package-lock.json is from an npm too old to read here.');
  }
  const entries = parsed.data.packages;
  const root = entries[''];
  const placements = new Map<string, Placement>();
  const queue = [
    {
      from: '',
      names: Object.keys({ ...root?.dependencies, ...root?.devDependencies, ...root?.optionalDependencies }).filter(
        (name) => !TOOLING.test(name),
      ),
    },
  ];
  for (const { from, names } of queue) {
    for (const name of names) {
      const dir = nearestPlace(entries, from, name);
      const entry = dir === null ? undefined : entries[dir];
      // One that isn't there is optional, or a peer nothing asked for.
      if (dir === null || !entry || placements.has(dir) || entry.os || entry.cpu || entry.libc || STOOD_IN.test(name)) {
        continue;
      }
      if (entry.link || !entry.version || (entry.resolved && !entry.resolved.startsWith(`${NPM_REGISTRY}/`))) {
        throw new InstallError(`${name} isn’t from the npm registry.`);
      }
      placements.set(dir, {
        dir,
        name,
        url: entry.resolved ?? registryUrl(entry.name ?? name, entry.version),
        integrity: entry.integrity ?? null,
      });
      queue.push({
        from: dir,
        names: Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies }),
      });
    }
  }
  return [...placements.values()];
}

/** Where `name` is found from a package's folder: in its own `node_modules`, or the nearest above. */
function nearestPlace(entries: z.infer<typeof npmLockSchema>['packages'], from: string, name: string): string | null {
  for (let folder = from; ;) {
    const dir = folder ? `${folder}/node_modules/${name}` : `node_modules/${name}`;
    if (Object.hasOwn(entries, dir)) {
      return dir;
    }
    if (!folder) {
      return null;
    }
    folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/node_modules/')));
  }
}

const listingSchema = z.object({
  'dist-tags': z.record(z.string(), z.string()),
  versions: z.record(
    z.string(),
    z.looseObject({
      dependencies: dependenciesSchema,
      optionalDependencies: dependenciesSchema,
      peerDependencies: dependenciesSchema,
      peerDependenciesMeta: z.optional(z.record(z.string(), z.looseObject({ optional: z.optional(z.boolean()) }))),
      os: platformSchema,
      cpu: platformSchema,
      dist: z.looseObject({ tarball: z.string(), integrity: z.optional(z.string()) }),
    }),
  ),
});

/** The newest packages a `package.json` without a lockfile allows, as `npm install` would choose them. */
async function newestPackages(
  manifest: z.infer<typeof manifestSchema>,
  read: (url: string) => Promise<string>,
): Promise<Package[]> {
  const listings = new Map<string, Promise<z.infer<typeof listingSchema>>>();
  const listing = (name: string) => {
    const known =
      listings.get(name) ?? read(`${NPM_REGISTRY}/${name}`).then((text) => listingSchema.parse(JSON.parse(text)));
    listings.set(name, known);
    return known;
  };
  const chosen = new Map<string, { item: Package; ready: Promise<void> }>();
  const choose = async (name: string, wanted: string): Promise<Package | null> => {
    const alias = wanted.startsWith('npm:') ? splitId(wanted.slice('npm:'.length)) : null;
    const source = alias?.name ?? name;
    const range = alias?.version ?? wanted;
    const { 'dist-tags': tags, versions } = await listing(source);
    const version =
      tags[range] ??
      [tags.latest, semver.maxSatisfying(Object.keys(versions), range)].find(
        (candidate) => candidate && semver.satisfies(candidate, range),
      );
    const entry = version ? versions[version] : undefined;
    if (!entry) {
      throw new InstallError(`No version of ${source} fits ${range}.`);
    }
    if (entry.os || entry.cpu || STOOD_IN.test(name)) {
      return null;
    }
    const id = `${name}@${version}`;
    const known = chosen.get(id);
    if (known) {
      return known.item;
    }
    const peers = Object.entries(entry.peerDependencies ?? {}).filter(
      ([peer]) => !entry.peerDependenciesMeta?.[peer]?.optional,
    );
    let dependencies: Package[] = [];
    const item: Package = {
      name,
      id,
      url: entry.dist.tarball,
      integrity: entry.dist.integrity ?? null,
      dependencies: () => dependencies,
    };
    const ready = chooseAll({
      ...Object.fromEntries(peers),
      ...entry.dependencies,
      ...entry.optionalDependencies,
    }).then((all) => {
      dependencies = all;
    });
    chosen.set(id, { item, ready });
    return item;
  };
  const chooseAll = async (ranges: Record<string, string>): Promise<Package[]> => {
    const all = await Promise.all(Object.entries(ranges).map(([name, range]) => choose(name, range)));
    return all.filter((item) => item !== null);
  };
  const direct = { ...manifest.devDependencies, ...manifest.optionalDependencies, ...manifest.dependencies };
  const packages = await chooseAll(Object.fromEntries(Object.entries(direct).filter(([name]) => !TOOLING.test(name))));
  // A package can ask for one that asks for it, so what each needs is waited for here, not where it is chosen.
  for (let settled = -1; settled !== chosen.size;) {
    settled = chosen.size;
    await Promise.all([...chosen.values()].map(({ ready }) => ready));
  }
  return packages;
}

/** Never part of a build: maps, documents, types, and code for one platform. */
const NOT_UNPACKED = /\.(map|md|markdown|flow|node)$|\.d\.[cm]?ts$/i;

/** The files of a package's `.tgz`, by their path inside the package. */
export async function unpack(tarball: ArrayBuffer): Promise<{ path: string; bytes: Uint8Array<ArrayBuffer> }[]> {
  const stream = new Response(tarball).body!.pipeThrough(new DecompressionStream('gzip'));
  const tar = new Uint8Array(await new Response(stream).arrayBuffer());
  const decoder = new TextDecoder();
  const text = (start: number, length: number) =>
    decoder.decode(tar.subarray(start, start + length)).split('\0', 1)[0] ?? '';
  const files: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  let longName: string | null = null;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(text(at + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(tar[at + 156] ?? 0);
    const prefix = text(at + 345, 155);
    const name: string = longName ?? `${prefix ? `${prefix}/` : ''}${text(at, 100)}`;
    const bytes = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    longName = null;
    if (type === 'x') {
      longName = /^\d+ path=(.*)$/m.exec(decoder.decode(bytes))?.[1] ?? null;
    } else if (type === 'L') {
      longName = decoder.decode(bytes).split('\0', 1)[0] ?? null;
    } else if (type === '0' || type === '\0') {
      // Everything is in one folder, usually `package`.
      const path = name.slice(name.indexOf('/') + 1);
      if (!NOT_UNPACKED.test(path) && !path.split('/').includes('..')) {
        files.push({ path, bytes });
      }
    }
  }
  return files;
}
