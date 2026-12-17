import {
  instantiateNapiModuleSync,
  MessageHandler,
  WASI,
} from '@tailwindcss/oxide-wasm32-wasi/node_modules/@napi-rs/wasm-runtime/runtime.js';

/** One thread of Tailwind's scanner (`tailwind.js`). */

const handler = new MessageHandler({
  onLoad: ({ wasmMemory, wasmModule }) =>
    instantiateNapiModuleSync(wasmModule, {
      childThread: true,
      overwriteImports(imports) {
        imports.env = { ...imports.env, ...imports.napi, ...imports.emnapi, memory: wasmMemory };
        return imports;
      },
      wasi: new WASI({ version: 'preview1' }),
    }),
});

globalThis.onmessage = (event) => handler.handle(event);
