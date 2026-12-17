import * as rolldown from '@rolldown/browser';
import * as experimental from '@rolldown/browser/experimental';
import * as filter from '@rolldown/browser/filter';
import * as parseAst from '@rolldown/browser/parseAst';
import * as plugins from '@rolldown/browser/plugins';
import * as utils from '@rolldown/browser/utils';
import { fileURLToPath, nodeBuiltins } from './node-builtins.js';
import { folderOf, ownAddress } from './own-address.js';

/**
 * Runs the project's own modules in the tab: its Vite, its Vite config and its plugins. Rolldown bundles each entry with
 * everything it imports into one module, which the browser imports; what they take from Node, and the tools that are
 * native code, come from here instead (`globalThis.tabBuild.modules`).
 */

const { fs } = experimental.memfs;
const NODE_CONDITIONS = ['node', 'import', 'module-sync', 'default'];
const REQUIRE_CONDITIONS = ['node', 'require', 'module-sync', 'default'];

/** @param {{ root: string, tools: Record<string, object>, write: (text: string) => void }} options */
export function projectModules({ root, tools, write }) {
  const modules = {
    rolldown,
    'rolldown/experimental': experimental,
    'rolldown/filter': filter,
    'rolldown/parseAst': parseAst,
    'rolldown/plugins': plugins,
    'rolldown/utils': utils,
    ...tools,
  };
  const toolNames = new Set(Object.keys(modules));
  Object.assign(modules, nodeBuiltins({ root, write, createRequire }));

  /** The name a module made here goes by, or null for one of the project's. */
  const madeHere = (id) => {
    const name = id.replace(/^node:/, '');
    return Object.hasOwn(modules, name) ? name : null;
  };

  const resolvers = new Map();
  const resolve = (id, from, conditionNames) => {
    if (!resolvers.has(conditionNames)) {
      resolvers.set(
        conditionNames,
        new experimental.ResolverFactory({
          conditionNames,
          extensions: ['.js', '.mjs', '.cjs', '.json'],
          mainFields: ['module', 'main'],
        }),
      );
    }
    const { path } = resolvers.get(conditionNames).sync(folderOf(from), id);
    if (!path) {
      throw Object.assign(new Error(`Cannot find module '${id}' from ${from}`), { code: 'MODULE_NOT_FOUND' });
    }
    return path;
  };

  /** Node's `require`, for what a module asks for by a name it works out as it runs. */
  const required = new Map();
  function createRequire(address) {
    const from = address.startsWith('file:') ? fileURLToPath(address) : address;
    const find = (id) => (madeHere(id) ? id : resolve(id, from, REQUIRE_CONDITIONS));
    const require = (id) => {
      const name = madeHere(id);
      if (name) {
        return toolNames.has(name) ? modules[name] : modules[name].default;
      }
      const file = find(id);
      if (!required.has(file)) {
        const made = { exports: {}, filename: file, id: file };
        const text = fs.readFileSync(file, 'utf8');
        if (file.endsWith('.json')) {
          made.exports = JSON.parse(text);
          required.set(file, made);
        } else {
          const run = commonJs(file, text);
          required.set(file, made);
          run(made, made.exports, createRequire(file), file, folderOf(file));
        }
      }
      return required.get(file).exports;
    };
    return Object.assign(require, { cache: {}, resolve: find });
  }

  const loaded = new Map();
  /** Bundles `file` with everything it imports and runs it. */
  const load = (file) => {
    if (!loaded.has(file)) {
      loaded.set(
        file,
        bundle(file, madeHere, modules).then((code) => import(/* @vite-ignore */ scriptUrl(code))),
      );
    }
    return loaded.get(file);
  };

  globalThis.tabBuild = {
    modules,
    /** `import()` of a name only known as it runs, from the module at `address`. */
    importFrom: (address) => async (id) => {
      const name = madeHere(String(id));
      if (name) {
        return modules[name];
      }
      const from = fileURLToPath(address);
      return load(String(id).startsWith('file:') ? fileURLToPath(id) : resolve(String(id), from, NODE_CONDITIONS));
    },
    resolveFrom: (address) => (id) => `file://${resolve(id, fileURLToPath(address), NODE_CONDITIONS)}`,
  };
  return { load };
}

function commonJs(file, text) {
  try {
    return new Function('module', 'exports', 'require', '__filename', '__dirname', text);
  } catch (error) {
    // By the code Node gives for an ES module it can’t load at once, who asked knows to import it instead.
    throw Object.assign(new Error(`${file} can’t be required: ${error.message}`), { code: 'ERR_REQUIRE_ASYNC_MODULE' });
  }
}

function scriptUrl(code) {
  return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
}

async function bundle(input, madeHere, modules) {
  const build = await rolldown.rolldown({
    input,
    logLevel: 'silent',
    // Rolldown's own helpers import `node:module` when it bundles for Node.
    platform: 'neutral',
    plugins: [fromHere(madeHere, modules), ownAddress],
    resolve: {
      // All a project's `cloudflare.config.ts` takes from `cf`, which the installer leaves out.
      alias: { 'cf/config': '@cloudflare/config/public' },
      conditionNames: NODE_CONDITIONS,
      mainFields: ['module', 'main'],
    },
    shimMissingExports: true,
    treeshake: false,
  });
  const { output } = await build.generate({ codeSplitting: false, format: 'esm' });
  await build.close();
  return output[0].code;
}

const fromHere = (madeHere, modules) => ({
  name: 'tab-build:from-here',
  resolveId: {
    order: 'pre',
    handler(id) {
      const name = madeHere(id);
      return name ? `\0here:${name}` : null;
    },
  },
  load(id) {
    if (!id.startsWith('\0here:')) {
      return null;
    }
    const name = id.slice('\0here:'.length);
    const names = Object.keys(modules[name]).filter((key) => /^[A-Za-z_$][\w$]*$/.test(key) && key !== 'default');
    return [
      `const here = globalThis.tabBuild.modules[${JSON.stringify(name)}];`,
      'export default here.default ?? here;',
      ...names.map((key, index) => `const here${index} = here.${key}; export { here${index} as ${key} };`),
    ].join('\n');
  },
});
