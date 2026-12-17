import { memfs } from '@rolldown/browser/experimental';
import { parseEnv } from './parse-env';
// Every Node builtin that has a browser version, by name (scripts/build-tab-build.mjs).
import { browserBuiltins } from 'virtual:browser-builtins';

/**
 * Node's builtins as Vite and its plugins find them in the tab: files in memory, shared with Rolldown, and the rest from
 * browser versions with what those lack. What a build never does (servers, processes, sockets) is there to import and
 * fails when used.
 */

const { fs } = memfs;
const ANSI_STYLE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** A module as both `import x` and `import { x }` see it. */
const withDefault = (exports) => ({ ...exports, default: exports });

const own = (name) => browserBuiltins[name].default ?? browserBuiltins[name];

/** @param {(text: string) => void} write where what the build prints goes */
export function nodeBuiltins({ root, write, createRequire }) {
  const output = { isTTY: false, columns: 100, write: (text) => (write(String(text)), true), on() {}, once() {} };
  const process = Object.assign(own('process'), {
    arch: 'wasm32',
    argv: ['node', `${root}/node_modules/vite/bin/vite.js`, 'build'],
    cwd: () => root,
    env: { NODE_ENV: 'production' },
    execArgv: [],
    exit(code) {
      throw new Error(`The build ended itself with code ${code ?? 0}.`);
    },
    platform: 'linux',
    stderr: output,
    stdout: output,
    version: 'v26.3.0',
    versions: { node: '26.3.0' },
  });

  fs.realpath.native ??= fs.realpath;
  fs.realpathSync.native ??= fs.realpathSync;
  const promises = Object.fromEntries(
    PROMISED.filter((name) => fs.promises[name]).map((name) => [name, fs.promises[name].bind(fs.promises)]),
  );

  const posix = { ...own('path'), toNamespacedPath: (path) => path };
  posix.posix = posix;
  posix.win32 = { ...posix, delimiter: ';', sep: '\\' };

  const { Buffer } = own('buffer');
  addBase64Url(Buffer);
  const util = own('util');
  const { createHash, ...crypto } = own('crypto');

  const builtins = {
    ...Object.fromEntries(Object.keys(browserBuiltins).map((name) => [name, withDefault(own(name))])),
    async_hooks: withDefault({ AsyncLocalStorage, AsyncResource, executionAsyncId: () => 0 }),
    crypto: withDefault({
      ...crypto,
      createHash,
      hash: (algorithm, data, encoding = 'hex') => createHash(algorithm).update(data).digest(encoding),
      randomUUID,
      webcrypto: globalThis.crypto,
    }),
    fs: withDefault(Object.assign(fs, { promises })),
    'fs/promises': withDefault({ ...promises, constants: fs.constants }),
    http2: withDefault({ constants: {} }),
    inspector: withDefault({ Session: class {} }),
    os: withDefault({
      ...own('os'),
      availableParallelism: () => 4,
      cpus: () => [],
      homedir: () => '/root',
      networkInterfaces: () => ({}),
      platform: () => 'linux',
      release: () => '',
      tmpdir: () => '/tmp',
      type: () => 'Linux',
    }),
    path: withDefault(posix),
    'path/posix': withDefault(posix),
    perf_hooks: withDefault({ performance, PerformanceObserver }),
    process: withDefault(process),
    url: withDefault({ ...own('url'), URL, URLSearchParams, fileURLToPath, pathToFileURL }),
    util: withDefault({
      ...util,
      formatWithOptions: (_options, ...values) => util.format(...values),
      isDeepStrictEqual,
      parseEnv,
      stripVTControlCharacters: (text) => text.replace(ANSI_STYLE, ''),
      styleText: (_style, text) => text,
    }),
    v8: withDefault({ getHeapStatistics: () => ({}), startupSnapshot: { isBuildingSnapshot: () => false } }),
    worker_threads: withDefault({
      isMainThread: true,
      parentPort: null,
      threadId: 0,
      Worker: NoWorker,
      workerData: null,
    }),
  };
  builtins.module = withDefault({
    builtinModules: [...Object.keys(builtins), 'module'],
    createRequire: (from) => createRequire(String(from)),
    enableCompileCache() {},
    isBuiltin: (id) => Object.hasOwn(builtins, id.replace(/^node:/, '')),
    register() {},
    registerHooks: () => ({ deregister() {} }),
  });

  Object.assign(globalThis, { Buffer, global: globalThis, process });
  for (const level of ['error', 'info', 'log', 'warn']) {
    console[level] = (...values) => write(`${util.format(...values)}\n`);
  }
  globalThis.setImmediate ??= (run, ...values) => setTimeout(run, 0, ...values);
  globalThis.clearImmediate ??= clearTimeout;
  return builtins;
}

const PROMISED = [
  'access',
  'appendFile',
  'chmod',
  'copyFile',
  'cp',
  'link',
  'lstat',
  'mkdir',
  'mkdtemp',
  'open',
  'opendir',
  'readdir',
  'readFile',
  'readlink',
  'realpath',
  'rename',
  'rm',
  'rmdir',
  'stat',
  'symlink',
  'truncate',
  'unlink',
  'utimes',
  'writeFile',
];

export function fileURLToPath(address) {
  const url = new URL(address);
  if (url.protocol !== 'file:') {
    throw Object.assign(new TypeError('The URL must be of scheme file'), { code: 'ERR_INVALID_URL_SCHEME' });
  }
  return decodeURIComponent(url.pathname);
}

function pathToFileURL(path) {
  return new URL(`file://${encodeURI(path).replace(/[?#]/g, encodeURIComponent)}`);
}

/** The browser's own is only there on a page with an address, which the sandbox has not. */
function randomUUID() {
  const hex = globalThis.crypto.getRandomValues(new Uint8Array(16)).toHex();
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  return [hex.slice(0, 8), hex.slice(8, 12), `4${hex.slice(13, 16)}`, variant + hex.slice(17, 20), hex.slice(20)].join(
    '-',
  );
}

function isDeepStrictEqual(left, right) {
  if (Object.is(left, right)) {
    return true;
  }
  if (!(left instanceof Object) || !(right instanceof Object) || left.constructor !== right.constructor) {
    return false;
  }
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && isDeepStrictEqual(left[key], right[key]))
  );
}

/** The browser version of Buffer has every encoding but this one. */
function addBase64Url(Buffer) {
  const { from } = Buffer;
  const { toString } = Buffer.prototype;
  Buffer.from = (value, encoding, ...rest) =>
    encoding === 'base64url'
      ? from(value.replaceAll('-', '+').replaceAll('_', '/'), 'base64')
      : from(value, encoding, ...rest);
  Buffer.prototype.toString = function (encoding, ...rest) {
    return encoding === 'base64url'
      ? toString.call(this, 'base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
      : toString.call(this, encoding, ...rest);
  };
}

/** Holds its store for a call and the promise it gives; calls that overlap would see each other's. */
class AsyncLocalStorage {
  #store;

  static bind(run) {
    return run;
  }

  static snapshot() {
    return (run, ...values) => run(...values);
  }

  getStore() {
    return this.#store;
  }

  enterWith(store) {
    this.#store = store;
  }

  exit(run, ...values) {
    return this.run(undefined, run, ...values);
  }

  run(store, run, ...values) {
    const before = this.#store;
    const restore = () => {
      this.#store = before;
    };
    this.#store = store;
    let result;
    try {
      result = run(...values);
    } catch (error) {
      restore();
      throw error;
    }
    if (result instanceof Promise) {
      return result.finally(restore);
    }
    restore();
    return result;
  }
}

class AsyncResource {
  runInAsyncScope(run, self, ...values) {
    return run.apply(self, values);
  }
}

class NoWorker {
  constructor() {
    throw new Error('A browser tab has no Node worker threads.');
  }
}
