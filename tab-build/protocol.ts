/** What the page and the sandboxed build say to each other, over one message port. */

/** The tools the frame starts with, each a file under `/tab-build/`, which the page reads for it. */
export const TAB_BUILD_TOOLS = [
  'kernel.js',
  'rolldown.wasm',
  'rolldown-thread.js',
  'lightningcss.wasm',
  'tailwind.js',
  'tailwind.wasm',
  'tailwind-thread.js',
];

/** How often a page asks whether there is a build to do. */
export const TAB_ASKS_MS = 6_000;

/** The only place a build's packages come from. */
export const NPM_REGISTRY = 'https://registry.npmjs.org';

/** Where a server app's build leaves its Worker, files and settings (Cloudflare's Build Output), in the project. */
export const BUILD_OUTPUT = '.cloudflare/output/v1';

/** To the frame, once it has loaded. */
export type FrameStart = { tools: Record<string, Blob>; port: MessagePort };

/** A package or listing, and the digest the lockfile has for it. */
export type PackageRequest = { url: string; integrity: string | null };

export type ToBuild =
  /** A project's files as a ZIP, and where its site ends up when its settings say. */
  | { kind: 'build'; project: ArrayBuffer; outputDir: string | null }
  /** The package or package listing asked for, or null when it can't be had. */
  | { kind: 'fetched'; url: string; bytes: ArrayBuffer | null };

export type FromBuild =
  | { kind: 'log'; text: string }
  | ({ kind: 'fetch' } & PackageRequest)
  /** The site's files as a ZIP, inside one folder. */
  | { kind: 'built'; site: ArrayBuffer }
  | { kind: 'failed'; reason: string };
