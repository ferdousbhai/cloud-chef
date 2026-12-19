import type { PromiseFsClient } from 'isomorphic-git';

type Files = Map<string, Uint8Array>;

/**
 * What isomorphic-git needs of a file system, over files held in memory by absolute path. A folder exists while
 * something has been written in it, so there is none to make first, and a repository has no symbolic links.
 */
export function memoryFs(files: Files = new Map()): PromiseFsClient {
  const folders = new Map<string, Set<string>>();
  const enter = (path: string): void => {
    const slash = path.lastIndexOf('/');
    if (slash < 0) {
      return;
    }
    const folder = path.slice(0, slash);
    const names = folders.get(folder);
    if (names) {
      names.add(path.slice(slash + 1));
    } else {
      folders.set(folder, new Set([path.slice(slash + 1)]));
      enter(folder);
    }
  };
  for (const path of files.keys()) {
    enter(path);
  }
  const found = <T>(value: T | undefined, path: string): T => {
    if (value === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or folder, '${path}'`), { code: 'ENOENT' });
    }
    return value;
  };
  const stat = async (path: string) => {
    const file = files.get(path);
    found(file ?? folders.get(path), path);
    return { isDirectory: () => !file, isFile: () => file !== undefined, isSymbolicLink: () => false };
  };
  const unsupported = async (path: string): Promise<never> => {
    throw Object.assign(new Error(`EPERM: not supported in memory, '${path}'`), { code: 'EPERM' });
  };
  return {
    promises: {
      async readFile(path: string, options?: string | { encoding?: string }) {
        const file = found(files.get(path), path);
        const encoding = options instanceof Object ? options.encoding : options;
        return encoding === 'utf8' ? new TextDecoder().decode(file) : file;
      },
      async writeFile(path: string, content: Uint8Array | string) {
        files.set(path, content instanceof Uint8Array ? content : new TextEncoder().encode(content));
        enter(path);
      },
      async unlink(path: string) {
        found(files.get(path), path);
        files.delete(path);
        folders.get(path.slice(0, path.lastIndexOf('/')))?.delete(path.slice(path.lastIndexOf('/') + 1));
      },
      readdir: async (path: string) => [...found(folders.get(path), path)],
      mkdir: async () => undefined,
      rmdir: unsupported,
      stat,
      lstat: stat,
      readlink: unsupported,
      symlink: unsupported,
    },
  };
}
