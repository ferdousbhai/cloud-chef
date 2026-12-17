import {
  getDefaultContext,
  instantiateNapiModule,
  WASI,
} from '@tailwindcss/oxide-wasm32-wasi/node_modules/@napi-rs/wasm-runtime/runtime.js';

/**
 * Loads Tailwind's own scanner (`@tailwindcss/oxide`) in the tab. The package's browser version starts its threads as
 * it first needs them, which waits for the very worker that would start them; here they start before it does.
 * Its WebAssembly only works with the runtime the package carries.
 */

const memory = new WebAssembly.Memory({ initial: 16_384, maximum: 65_536, shared: true });
const tools = globalThis.tabBuildTools;
const wasm = await (await fetch(tools['tailwind.wasm'])).arrayBuffer();

const { napiModule } = await instantiateNapiModule(wasm, {
  asyncWorkPoolSize: 0,
  beforeInit({ instance }) {
    for (const [name, register] of Object.entries(instance.exports)) {
      if (name.startsWith('__napi_register__')) {
        register();
      }
    }
  },
  context: getDefaultContext(),
  onCreateWorker: () => new Worker(tools['tailwind-thread.js']),
  overwriteImports(imports) {
    imports.env = { ...imports.env, ...imports.napi, ...imports.emnapi, memory };
    return imports;
  },
  // Its four threads, and room for the ones that start them.
  reuseWorker: { size: 6, strict: true },
  wasi: new WASI({ env: { RAYON_NUM_THREADS: '4' }, version: 'preview1' }),
});

export const { Scanner } = napiModule.exports;
