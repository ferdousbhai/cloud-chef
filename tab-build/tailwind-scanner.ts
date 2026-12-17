import picomatch from 'picomatch';

/**
 * Tailwind's scanner (`@tailwindcss/oxide`) for the tab. Its own file search waits on threads that wait on the tab, so
 * the files are found here and only their text goes to it, which finds the class names as it always does. Finding a
 * file too many costs nothing: what isn't a class makes no CSS.
 */

type Source = { base: string; pattern: string; negated?: boolean };
type Content = { file?: string; content?: string; extension?: string };
type Extractor = { scanFiles(files: { content: string; extension: string }[]): string[] };
export type ScannedFiles = {
  existsSync(path: string): boolean;
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
  statSync(path: string): { isDirectory(): boolean };
};

const IGNORED_FOLDERS = new Set(['node_modules', '.git', '.svelte-kit', '.vite', 'dist']);
/** Files Tailwind doesn't look in unless a source names them: styles, media, archives, lockfiles. */
const IGNORED_FILES =
  /\.(css|scss|sass|less|styl|png|jpe?g|gif|webp|avif|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp[34]|m4[av]|mov|webm|og[agv]|wav|flac|pdf|zip|gz|tgz|wasm|log|lock|lockb)$|^(package-lock\.json|pnpm-lock\.yaml)$/i;

export function tailwindScanner(fs: ScannedFiles, Extracting: new (options: { sources: Source[] }) => Extractor) {
  return class Scanner {
    readonly #sources: Source[];
    readonly #extractor = new Extracting({ sources: [] });
    readonly globs = [];
    readonly normalizedSources: { base: string; pattern: string }[];
    files: string[] = [];

    constructor({ sources = [] }: { sources?: Source[] } = {}) {
      this.#sources = sources;
      this.normalizedSources = sources
        .filter((source) => !source.negated)
        .map(({ base, pattern }) => ({ base, pattern }));
    }

    scan(): string[] {
      const found = new Set<string>();
      for (const source of this.#sources) {
        for (const file of sourceFiles(fs, source)) {
          if (source.negated) {
            found.delete(file);
          } else {
            found.add(file);
          }
        }
      }
      this.files = [...found];
      return this.scanFiles(this.files.map((file) => ({ file })));
    }

    scanFiles(files: Content[]): string[] {
      return this.#extractor.scanFiles(
        files.map(({ file = '', content, extension }) => ({
          content: content ?? fs.readFileSync(file, 'utf8'),
          extension: extension ?? file.slice(file.lastIndexOf('.') + 1),
        })),
      );
    }
  };
}

/** The files one source names: a file, a folder, or a pattern, from its base. */
function sourceFiles(fs: ScannedFiles, { base, pattern }: Source): string[] {
  let folder = pattern.startsWith('/') ? '' : base.replace(/\/+$/, '');
  const parts = pattern.split('/').filter((part) => part !== '' && part !== '.');
  while (parts[0] !== undefined && !/[*?{}[\]()!]/.test(parts[0])) {
    const part = parts.shift();
    folder = part === '..' ? folder.slice(0, Math.max(0, folder.lastIndexOf('/'))) : `${folder}/${part}`;
  }
  if (!fs.existsSync(folder || '/')) {
    return [];
  }
  if (!fs.statSync(folder || '/').isDirectory()) {
    return [folder];
  }
  const glob = parts.join('/');
  const matches = glob === '' || glob === '**/*' ? null : picomatch(glob, { dot: true });
  // A source inside an ignored folder (a package's, say) names it on purpose.
  const named = folder.split('/').some((part) => IGNORED_FOLDERS.has(part));
  const files: string[] = [];
  const walk = (within: string): void => {
    for (const name of fs.readdirSync(`${folder}/${within}`)) {
      const path = `${within}${name}`;
      if (fs.statSync(`${folder}/${path}`).isDirectory()) {
        if (named || !IGNORED_FOLDERS.has(name)) {
          walk(`${path}/`);
        }
      } else if (matches ? matches(path) : !IGNORED_FILES.test(name)) {
        files.push(`${folder}/${path}`);
      }
    }
  };
  walk('');
  return files;
}
