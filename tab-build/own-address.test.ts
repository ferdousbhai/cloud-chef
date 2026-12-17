import { describe, expect, it } from 'vitest';
import { ownAddress } from './own-address.js';
import { parseEnv } from './parse-env';

const rewrite = (code: string, id = '/app/vite.config.ts'): string => ownAddress.transform.handler(code, id) ?? code;

describe('ownAddress', () => {
  it('gives a module the address it has in the project', () => {
    expect(rewrite('const here = import.meta.url;')).toBe('const here = "file:///app/vite.config.ts";');
    expect(rewrite('join(import.meta.dirname, __dirname, __filename)')).toBe(
      'join("/app", "/app", "/app/vite.config.ts")',
    );
    expect(rewrite('import.meta.env.MODE')).toBe('import.meta.env.MODE');
  });

  it('leaves a module’s own __dirname, and words that only look like one', () => {
    const own = 'const __dirname = path.dirname(import.meta.url); use(__dirname);';
    expect(rewrite(own)).toBe('const __dirname = path.dirname("file:///app/vite.config.ts"); use(__dirname);');
    expect(rewrite('const names = { __dirname: 1 }; names.__dirname; "import.meta.url";')).toBe(
      'const names = { __dirname: 1 }; names.__dirname; "import.meta.url";',
    );
  });

  it('looks up an import whose name is only known as it runs', () => {
    expect(rewrite('await import(name); await import("./known.js");')).toBe(
      'await globalThis.tabBuild.importFrom("file:///app/vite.config.ts")(name); await import("./known.js");',
    );
  });

  it('keeps functions whose text ends up in the site as they are', () => {
    const code = 'function preload(dep) { return new URL(dep, import.meta.url); }\nemit(preload.toString());';
    expect(rewrite(code)).toBe(code);
  });
});

describe('parseEnv', () => {
  it('reads an .env file as Node does', () => {
    const text = 'A=1\nexport B = two words # note\nC="x\\ny"\nD=\'#raw\'\n# E=no\nF=\n';
    expect(parseEnv(text)).toEqual({ A: '1', B: 'two words', C: 'x\ny', D: '#raw', F: '' });
  });
});
