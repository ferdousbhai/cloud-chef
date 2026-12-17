import { describe, expect, it } from 'vitest';
import { type ScannedFiles, tailwindScanner } from './tailwind-scanner';

/** Files held by path, as the scanner reads them. */
function filesOf(files: Record<string, string>): ScannedFiles {
  const paths = Object.keys(files);
  const inside = (folder: string) => paths.filter((path) => path.startsWith(`${folder.replace(/\/+$/, '')}/`));
  return {
    existsSync: (path) => path in files || inside(path).length > 0,
    readdirSync: (path) => {
      const start = path.replace(/\/+$/, '').length + 1;
      return [...new Set(inside(path).map((file) => file.slice(start).split('/', 1)[0] ?? ''))];
    },
    readFileSync: (path) => files[path] ?? '',
    statSync: (path) => ({ isDirectory: () => !(path in files) }),
  };
}

/** Says what it was given instead of finding class names. */
class Extractor {
  scanFiles(files: { content: string; extension: string }[]): string[] {
    return files.map(({ content, extension }) => `${extension}:${content}`);
  }
}

const project = filesOf({
  '/app/index.html': 'page',
  '/app/src/App.tsx': 'app',
  '/app/src/app.css': 'styles',
  '/app/src/old/Old.tsx': 'old',
  '/app/dist/out.js': 'built',
  '/app/node_modules/ui/button.js': 'button',
  '/app/node_modules/other/x.js': 'other',
  '/shared/card.vue': 'card',
});
const scan = (...sources: { base: string; pattern: string; negated?: boolean }[]) =>
  new (tailwindScanner(project, Extractor))({ sources }).scan().sort();

describe('tailwindScanner', () => {
  it('reads a project’s own files, not its packages, styles or earlier builds', () => {
    expect(scan({ base: '/app', pattern: '**/*' })).toEqual(['html:page', 'tsx:app', 'tsx:old']);
  });

  it('reads what a source names, even inside a package', () => {
    expect(scan({ base: '/app/src', pattern: '../node_modules/ui' })).toEqual(['js:button']);
    expect(scan({ base: '/app/src', pattern: '../../shared/*.vue' })).toEqual(['vue:card']);
    expect(scan({ base: '/app/src', pattern: './App.tsx' })).toEqual(['tsx:app']);
    expect(scan({ base: '/app', pattern: './missing' })).toEqual([]);
  });

  it('leaves out what a later source says not to read', () => {
    const all = { base: '/app/src', pattern: '**/*' };
    expect(scan(all, { base: '/app/src', pattern: './old', negated: true })).toEqual(['tsx:app']);
  });
});
