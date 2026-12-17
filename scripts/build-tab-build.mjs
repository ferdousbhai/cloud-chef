import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * Bundles the builder that runs in a browser tab (`tab-build/`) into `public/tab-build/`: the frame and the fetcher
 * the page starts, and the tools the frame starts with (`TAB_BUILD_TOOLS` in `tab-build/protocol.ts`).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'tab-build');
const output = join(root, 'public/tab-build');
const { resolve: find } = createRequire(import.meta.url);
const packageFolder = (name) => join(root, 'node_modules', name);
const rolldownFolder = join(packageFolder('@rolldown/browser'), 'dist');
const builtinsFolder = join(packageFolder('@jspm/core'), 'nodelibs/browser');

/** Node's builtins that have a browser version and that a build's tools may import. */
const BUILTINS = [
  'assert',
  'buffer',
  'child_process',
  'console',
  'constants',
  'crypto',
  'diagnostics_channel',
  'dns',
  'events',
  'http',
  'https',
  'net',
  'os',
  'path',
  'process',
  'punycode',
  'querystring',
  'readline',
  'stream',
  'stream/promises',
  'stream/web',
  'string_decoder',
  'timers',
  'timers/promises',
  'tls',
  'tty',
  'url',
  'util',
  'util/types',
  'vm',
  'zlib',
];

const browserBuiltins = {
  name: 'browser-builtins',
  setup(bundling) {
    bundling.onResolve({ filter: /^virtual:browser-builtins$/ }, () => ({ path: 'builtins', namespace: 'virtual' }));
    bundling.onLoad({ filter: /.*/, namespace: 'virtual' }, () => ({
      contents: [
        ...BUILTINS.map((name, index) => `import * as builtin${index} from 'node:${name}';`),
        `export const browserBuiltins = { ${BUILTINS.map((name, index) => `'${name}': builtin${index}`).join(', ')} };`,
      ].join('\n'),
      resolveDir: root,
    }));
    bundling.onResolve({ filter: /^(node:)?[a-z_]+(\/[a-z]+)?$/ }, ({ path }) => {
      const file = join(builtinsFolder, `${path.replace(/^node:/, '')}.js`);
      return existsSync(file) ? { path: file } : null;
    });
  },
};

/** Rolldown's loader looks for its files at the addresses the frame gives, not beside itself. */
const ROLLDOWN_ADDRESSES = [
  [
    /new URL\(\s*['"]\.\/rolldown-binding\.wasm32-wasi\.wasm['"],\s*import\.meta\.url\s*\)\.href/,
    `globalThis.tabBuildTools['rolldown.wasm']`,
  ],
  [
    /new Worker\(\s*new URL\(\s*['"]\.\/wasi-worker-browser\.mjs['"],\s*import\.meta\.url\s*\),\s*\{\s*type: ['"]module['"],?\s*\}\s*\)/,
    `new Worker(globalThis.tabBuildTools['rolldown-thread.js'])`,
  ],
];

const rolldownInFrame = {
  name: 'rolldown-in-frame',
  setup(bundling) {
    bundling.onResolve({ filter: /rolldown-binding\.wasi\.cjs$/ }, () => ({
      path: join(rolldownFolder, 'rolldown-binding.wasi-browser.js'),
    }));
    bundling.onLoad({ filter: /rolldown-binding\.wasi-browser\.js$/ }, async ({ path }) => {
      let contents = await readFile(path, 'utf8');
      for (const [pattern, address] of ROLLDOWN_ADDRESSES) {
        if (!pattern.test(contents)) {
          throw new Error(`${path} no longer has ${pattern}.`);
        }
        contents = contents.replace(pattern, address);
      }
      return { contents };
    });
  },
};

const shared = {
  bundle: true,
  conditions: ['browser', 'import', 'default'],
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'none',
  logLevel: 'error',
  mainFields: ['browser', 'module', 'main'],
  minify: true,
  platform: 'browser',
  target: 'es2024',
};

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await Promise.all([
  // Modules the frame's worker imports.
  build({
    ...shared,
    entryPoints: { kernel: join(source, 'kernel.js'), tailwind: join(source, 'tailwind.js') },
    format: 'esm',
    outdir: output,
    plugins: [rolldownInFrame, browserBuiltins],
  }),
  // Classic scripts: workers, and the frame's own.
  build({
    ...shared,
    entryPoints: {
      fetcher: join(source, 'fetcher.ts'),
      frame: join(source, 'frame.ts'),
      'rolldown-thread': join(rolldownFolder, 'wasi-worker-browser.mjs'),
      'tailwind-thread': join(source, 'tailwind-thread.js'),
    },
    format: 'iife',
    outdir: output,
    plugins: [browserBuiltins],
  }),
  copyFile(join(rolldownFolder, 'rolldown-binding.wasm32-wasi.wasm'), join(output, 'rolldown.wasm')),
  copyFile(join(packageFolder('lightningcss-wasm'), 'lightningcss_node.wasm'), join(output, 'lightningcss.wasm')),
  copyFile(find('@tailwindcss/oxide-wasm32-wasi/tailwindcss-oxide.wasm32-wasi.wasm'), join(output, 'tailwind.wasm')),
  writeFile(
    join(output, 'frame.html'),
    '<!doctype html><meta charset="utf-8"><title>Build</title><script src="frame.js"></script>\n',
  ),
]);
