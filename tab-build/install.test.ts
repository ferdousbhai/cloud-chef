import { describe, expect, it } from 'vitest';
import { placePackages, unpack } from './install';
import { matchesIntegrity } from './integrity';

const REGISTRY = 'https://registry.npmjs.org';
const noListing = async (url: string): Promise<string> => {
  throw new Error(`${url} was not expected.`);
};

type Published = {
  cpu: string[];
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
};

/** A registry of `name@version` with what each needs. */
function registry(packages: Record<string, Record<string, string>>, extra: Record<string, Partial<Published>> = {}) {
  return async (url: string): Promise<string> => {
    const name = url.slice(`${REGISTRY}/`.length);
    const versions = Object.entries(packages)
      .filter(([id]) => id.slice(0, id.lastIndexOf('@')) === name)
      .map(([id, dependencies]) => {
        const version = id.slice(id.lastIndexOf('@') + 1);
        return [version, { dependencies, dist: { tarball: `${url}/-/${version}.tgz` }, ...extra[id] }] as const;
      });
    return JSON.stringify({ 'dist-tags': { latest: versions.at(-1)?.[0] }, versions: Object.fromEntries(versions) });
  };
}

const placed = (placements: Awaited<ReturnType<typeof placePackages>>) =>
  Object.fromEntries(placements.map(({ dir, url }) => [dir, url.slice(`${REGISTRY}/`.length)]));

describe('placePackages', () => {
  it('follows a pnpm lockfile: its versions, aliases and peers, without checkers or other platforms', async () => {
    const pnpmLock = `lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm: { specifier: 12.0.0, version: 12.0.0 }
---
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      '@a/one': { specifier: ^1.0.0, version: '1.2.0(peer@3.0.0)' }
      other: { specifier: npm:real@2, version: real@2.1.0 }
    devDependencies:
      eslint: { specifier: ^10.0.0, version: 10.0.0 }
packages:
  '@a/one@1.2.0': { resolution: { integrity: sha512-x } }
  eslint@10.0.0: { resolution: { integrity: sha512-x } }
  native@1.0.0: { resolution: { integrity: sha512-x }, os: [linux], cpu: [x64] }
  peer@3.0.0: { resolution: { integrity: sha512-x } }
  real@2.1.0: { resolution: { integrity: sha512-y } }
snapshots:
  '@a/one@1.2.0(peer@3.0.0)':
    dependencies: { peer: 3.0.0 }
    optionalDependencies: { native: 1.0.0 }
  eslint@10.0.0: {}
  native@1.0.0: {}
  peer@3.0.0: {}
  real@2.1.0: {}
`;
    const placements = await placePackages({ manifest: '{}', pnpmLock }, noListing);
    expect(placed(placements)).toEqual({
      'node_modules/@a/one': '@a/one/-/one-1.2.0.tgz',
      'node_modules/other': 'real/-/real-2.1.0.tgz',
      'node_modules/peer': 'peer/-/peer-3.0.0.tgz',
    });
    expect(placements[1]?.integrity).toBe('sha512-y');
  });

  it('takes the places a package-lock.json gives, of those the build reaches', async () => {
    const npmLock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { a: '^1' }, devDependencies: { vitest: '^5', b: '^1' } },
        'node_modules/a': { version: '1.0.0', integrity: 'sha512-a', dependencies: { c: '^2', gone: '*' } },
        'node_modules/a/node_modules/c': { version: '2.0.0', peerDependencies: { b: '*' } },
        'node_modules/b': { version: '1.0.0', dependencies: { c: '^1' }, optionalDependencies: { native: '*' } },
        'node_modules/c': { version: '1.0.0' },
        'node_modules/native': { version: '1.0.0', cpu: ['x64'] },
        'node_modules/vitest': { version: '5.0.0', dependencies: { deep: '*' } },
        'node_modules/deep': { version: '1.0.0' },
      },
    });
    expect(placed(await placePackages({ manifest: '{}', npmLock }, noListing))).toEqual({
      'node_modules/a': 'a/-/a-1.0.0.tgz',
      'node_modules/a/node_modules/c': 'c/-/c-2.0.0.tgz',
      'node_modules/b': 'b/-/b-1.0.0.tgz',
      'node_modules/c': 'c/-/c-1.0.0.tgz',
    });
  });

  it('refuses a pnpm project whose packages are patched or several', async () => {
    const lock = (rest: string) => `importers:\n  .: {}\n${rest}`;
    for (const rest of ['  packages/ui: {}\n', 'patchedDependencies:\n  a@1.0.0: abc\n']) {
      await expect(placePackages({ manifest: '{}', pnpmLock: lock(rest) }, noListing)).rejects.toThrow('build machine');
    }
  });

  it('refuses what isn’t from the npm registry', async () => {
    const packages = { '': { dependencies: { a: '*' } } };
    const entry = { version: '1.0.0', resolved: 'https://example.com/a.tgz' };
    const npmLock = JSON.stringify({ packages: { ...packages, 'node_modules/a': entry } });
    await expect(placePackages({ manifest: '{}', npmLock }, noListing)).rejects.toThrow('isn’t from the npm registry');
  });

  it('chooses the newest versions that fit when there is no lockfile', async () => {
    const manifest = JSON.stringify({
      dependencies: { a: '^1.0.0', renamed: 'npm:@s/real@^1.0.0' },
      devDependencies: { typescript: '^6.0.0' },
    });
    const read = registry(
      {
        'a@1.0.0': {},
        'a@1.4.0': { loop: '*', native: '*' },
        'a@2.0.0': {},
        'loop@1.0.0': { a: '^1.2.0' },
        'native@1.0.0': {},
        'peer@1.0.0': {},
        '@s/real@1.0.0': {},
      },
      {
        'native@1.0.0': { cpu: ['arm64'] },
        'loop@1.0.0': {
          peerDependencies: { peer: '*', absent: '*' },
          peerDependenciesMeta: { absent: { optional: true } },
        },
      },
    );
    expect(Object.keys(placed(await placePackages({ manifest }, read))).sort()).toEqual([
      'node_modules/a',
      'node_modules/loop',
      'node_modules/peer',
      'node_modules/renamed',
    ]);
  });

  it('keeps two versions apart, hiding neither from a package that needs it', async () => {
    const manifest = JSON.stringify({ dependencies: { x: '1.0.0', top: '1.0.0', mid: '2.0.0' } });
    const read = registry({
      'x@1.0.0': {},
      'x@2.0.0': {},
      'mid@1.0.0': { x: '1.0.0', deep: '1.0.0' },
      'mid@2.0.0': {},
      'top@1.0.0': { mid: '1.0.0', late: '1.0.0' },
      'late@1.0.0': {},
      'late@2.0.0': {},
      'deep@1.0.0': { x: '2.0.0' },
    });
    const places = placed(await placePackages({ manifest }, read));
    const found = (from: string, name: string): string | undefined => {
      for (let folder = from; ; folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/node_modules/')))) {
        const at = places[`${folder ? `${folder}/` : ''}node_modules/${name}`];
        if (at || !folder) {
          return at;
        }
      }
    };
    const dirOf = (tarball: string) => Object.keys(places).find((dir) => places[dir] === tarball) ?? '';
    expect(found(dirOf('mid/-/1.0.0.tgz'), 'x')).toBe('x/-/1.0.0.tgz');
    expect(found(dirOf('deep/-/1.0.0.tgz'), 'x')).toBe('x/-/2.0.0.tgz');
    expect(found('', 'x')).toBe('x/-/1.0.0.tgz');
    expect(found('', 'mid')).toBe('mid/-/2.0.0.tgz');
  });
});

describe('unpack', () => {
  const encoder = new TextEncoder();

  /** A `.tgz` of `files`, as npm packs one. */
  async function packed(files: Record<string, string>): Promise<ArrayBuffer> {
    const blocks = Object.entries(files).flatMap(([name, text]) => {
      const header = new Uint8Array(512);
      const body = encoder.encode(text);
      header.set(encoder.encode(name));
      header.set(encoder.encode(body.length.toString(8).padStart(11, '0')), 124);
      header.set(encoder.encode('0'), 156);
      const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
      padded.set(body);
      return [header, padded];
    });
    const tar = new Blob([...blocks, new Uint8Array(1024)]);
    return new Response(tar.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  }

  it('gives a package’s files, without maps, types or documents, and none outside its folder', async () => {
    const tarball = await packed({
      'package/package.json': '{}',
      'package/dist/a.js': 'a'.repeat(700),
      'package/dist/a.js.map': '{}',
      'package/README.md': '#',
      'package/index.d.ts': '',
      'package/../../evil.js': '1',
    });
    const files = await unpack(tarball);
    expect(files.map(({ path, bytes }) => [path, bytes.length])).toEqual([
      ['package.json', 2],
      ['dist/a.js', 700],
    ]);
  });
});

describe('matchesIntegrity', () => {
  it('takes only the package its lockfile names', async () => {
    const bytes = new TextEncoder().encode('package').buffer;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
    expect(await matchesIntegrity(bytes, `sha1-old sha512-${btoa(String.fromCharCode(...digest))}`)).toBe(true);
    expect(await matchesIntegrity(bytes, `sha512-${btoa('other')}`)).toBe(false);
    expect(await matchesIntegrity(bytes, null)).toBe(true);
  });
});
