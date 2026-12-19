import { expect, it } from 'vitest';
import { globMatcher } from './glob';

it.each<[glob: string, matches: string[], misses: string[]]>([
  ['*.ts', ['a.ts', '.a.ts'], ['a.tsx', 'a/b.ts']],
  ['**/*.{ts,tsx}', ['a.ts', 'a/b/c.tsx'], ['a.js']],
  ['src/**', ['src/a', 'src/a/b'], ['lib/a']],
  ['{src,app/lib}/**/a?.ts', ['src/ab.ts', 'app/lib/x/ac.ts'], ['app/ab.ts', 'src/a.ts']],
  ['[a-c][!d].ts', ['ab.ts'], ['ad.ts', 'db.ts', 'a/.ts']],
  ['(site)/\\*+a.ts', ['(site)/*+a.ts'], ['site/b+a.ts']],
  ['a**b/c', ['axxb/c', 'ab/c'], ['a/b/c']],
])('matches %j', (glob, matches, misses) => {
  expect([...matches, ...misses].filter(globMatcher(glob))).toEqual(matches);
});
