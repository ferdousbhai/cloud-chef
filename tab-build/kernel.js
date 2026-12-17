import initLightning, * as lightningcss from 'lightningcss-wasm';
import { memfs } from '@rolldown/browser/experimental';
import { extractZip } from '../app/lib/.server/cloudflare/zip-extract';
import { zipStream } from '../app/lib/zip-archive';
import { installPackages } from './install-packages';
import { projectModules } from './project-modules.js';
import { BUILD_OUTPUT } from './protocol';
import { tailwindScanner } from './tailwind-scanner';

/**
 * Builds a project in a browser tab, in a worker of the sandboxed frame (`frame.ts`): its files and packages go into a
 * file system in memory, and its own Vite runs on Rolldown's WebAssembly build. Nothing here reaches the network: the
 * page reads packages for it.
 */

const ROOT = '/app';
const ENTRY = `${ROOT}/.tab-build.mjs`;
/** In the order Vite looks for them. */
const CONFIGS = ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'].map((extension) => `vite.config.${extension}`);
/** What a tab can hold at once; a larger project is for a build machine. */
const PROJECT_LIMITS = { maxFiles: 5_000, maxFileBytes: 25 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024 };
/** What Cloudflare's Vite plugin runs a Worker locally with and writes its types by: imported, never used in a build. */
const CLOUDFLARE_DEV = { miniflare: {}, '@cloudflare/runtime-types': { appendRuntimeTypes: (types) => types } };
const { fs } = memfs;

/** @param {MessagePort} port to the page, in the words of `protocol.ts` */
export function run(port) {
  const send = (message, transfer = []) => port.postMessage(message, transfer);
  const asked = new Map();
  const fetchPackage = (url, integrity) =>
    new Promise((resolve, reject) => {
      asked.set(url, (bytes) =>
        bytes
          ? resolve(bytes)
          : reject(new Error(`${url} couldn’t be downloaded, or isn’t the package the lockfile names.`)),
      );
      send({ kind: 'fetch', url, integrity });
    });
  port.onmessage = ({ data }) => {
    if (data.kind === 'fetched') {
      asked.get(data.url)?.(data.bytes);
      asked.delete(data.url);
    } else {
      build(data, fetchPackage, (text) => send({ kind: 'log', text })).then(
        (site) => send({ kind: 'built', site }, [site]),
        (error) => send({ kind: 'failed', reason: describe(error) }),
      );
    }
  };
}

async function build({ project, outputDir }, fetchPackage, log) {
  let since = performance.now();
  const step = (name) => {
    const now = performance.now();
    log(`[${name}: ${((now - since) / 1000).toFixed(1)}s]\n`);
    since = now;
  };
  fs.mkdirSync('/tmp', { recursive: true });
  for (const { path, bytes } of await extractZip(new Uint8Array(project), PROJECT_LIMITS)) {
    writeFile(`${ROOT}/${path}`, bytes);
  }
  const count = await installPackages({ root: ROOT, read: readText, write: writeFile, fetch: fetchPackage });
  step(`${count} packages`);
  if (JSON.parse(readText(`${ROOT}/package.json`)).scripts.build.includes('tsc')) {
    log('Type checks are left out of a build in a browser tab.\n');
  }

  await initLightning(globalThis.tabBuildTools['lightningcss.wasm']);
  const tools = { lightningcss, ...CLOUDFLARE_DEV };
  if (fs.existsSync(`${ROOT}/node_modules/@tailwindcss/oxide`)) {
    const { Scanner } = await import(/* @vite-ignore */ globalThis.tabBuildTools['tailwind.js']);
    tools['@tailwindcss/oxide'] = { Scanner: tailwindScanner(fs, Scanner) };
  }
  const { load } = projectModules({ root: ROOT, tools, write: log });
  const config = CONFIGS.find((name) => fs.existsSync(`${ROOT}/${name}`));
  fs.writeFileSync(
    ENTRY,
    `export * as vite from 'vite';\n${config ? `export { default as config } from './${config}';` : 'export const config = {};'}`,
  );
  const { config: exported, vite } = await load(ENTRY);
  fs.unlinkSync(ENTRY);
  const env = { command: 'build', isPreview: false, isSsrBuild: false, mode: 'production' };
  const settings = await (exported instanceof Function ? exported(env) : exported);
  // As Vite's own command does: null builds the site alone unless the config asks for more.
  const builder = await vite.createBuilder({ ...settings, configFile: false, root: settings.root ?? ROOT }, null);
  if (outputDir !== BUILD_OUTPUT && Object.keys(builder.environments).some((name) => name !== 'client')) {
    throw new Error('It has a server part, which needs a build machine.');
  }
  step('vite started');
  await builder.buildApp();
  step('vite build');
  const { root, build: output } = builder.config;
  return zipped(outputDir ? `${ROOT}/${outputDir}` : absolute(root, output.outDir));
}

function absolute(root, folder) {
  return folder.startsWith('/') ? folder : `${root}/${folder}`;
}

function readText(path) {
  return fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : undefined;
}

function writeFile(path, bytes) {
  fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(path, bytes);
}

function zipped(folder) {
  const entries = [];
  const walk = (within) => {
    for (const name of fs.readdirSync(`${folder}/${within}`)) {
      const path = `${within}${name}`;
      if (fs.statSync(`${folder}/${path}`).isDirectory()) {
        walk(`${path}/`);
      } else {
        const read = async () => Uint8Array.from(fs.readFileSync(`${folder}/${path}`));
        entries.push({ path: `site/${path}`, mode: 0o644, read });
      }
    }
  };
  walk('');
  return new Response(zipStream(entries, new Date())).arrayBuffer();
}

function describe(error) {
  // Rolldown's own say in their message where in the project the mistake is.
  return String(error?.errors ? error.message : (error?.stack ?? error));
}
