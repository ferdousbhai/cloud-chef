import { placePackages, unpack } from './install';

/** Puts a project's packages in its `node_modules`; answers how many there are. */
export async function installPackages(options: {
  root: string;
  read: (path: string) => string | undefined;
  write: (path: string, bytes: Uint8Array) => void;
  fetch: (url: string, integrity: string | null) => Promise<ArrayBuffer>;
}): Promise<number> {
  const { root, read, write, fetch } = options;
  const placements = await placePackages(
    {
      manifest: read(`${root}/package.json`) ?? '{}',
      pnpmLock: read(`${root}/pnpm-lock.yaml`),
      npmLock: read(`${root}/package-lock.json`),
    },
    async (url) => new TextDecoder().decode(await fetch(url, null)),
  );
  // The same package can be in several places.
  const places = Map.groupBy(placements, ({ url }) => url);
  await Promise.all(
    [...places].map(async ([url, all]) => {
      const [first] = all;
      const files = await unpack(await fetch(url, first?.integrity ?? null));
      for (const { dir } of all) {
        for (const { path, bytes } of files) {
          write(`${root}/${dir}/${path}`, bytes);
        }
      }
    }),
  );
  return placements.length;
}
