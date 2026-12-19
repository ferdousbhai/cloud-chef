import { describe, expect, it } from 'vitest';
import { maxSatisfying, satisfies } from './semver';

/** Each range with versions it allows and versions it doesn't, as npm's `semver` answers. */
const RANGES: [range: string, allowed: string[], refused: string[]][] = [
  ['^1.2.3', ['1.2.3', '1.9.0', '1.2.3+build'], ['1.2.2', '2.0.0', '2.0.0-beta', '1.3.0-beta']],
  ['^0.2.3', ['0.2.9'], ['0.3.0']],
  ['^0.0.3', ['0.0.3'], ['0.0.4']],
  ['^0.x', ['0.9.0'], ['1.0.0']],
  ['~1.2', ['1.2.0', '1.2.9'], ['1.3.0']],
  ['~1', ['1.9.9'], ['2.0.0']],
  ['1.x || >=3.1 <3.3', ['1.0.0', '3.2.9'], ['2.0.0', '3.0.9', '3.3.0']],
  ['1.2 - 2', ['1.2.0', '2.9.9'], ['1.1.9', '3.0.0']],
  ['> 1.2', ['1.3.0'], ['1.2.9']],
  ['<=1.2', ['1.2.9'], ['1.3.0']],
  ['<2', ['1.9.9'], ['2.0.0', '2.0.0-beta']],
  ['=v1.0.0', ['1.0.0'], ['1.0.1']],
  ['^1.0.0-beta.2', ['1.0.0-beta.10', '1.0.0-rc.0', '1.0.0', '1.1.0'], ['1.0.0-beta.1', '1.0.0-alpha', '1.1.0-beta']],
  ['', ['1.0.0'], ['1.0.0-beta']],
  ['workspace:*', [], ['1.0.0']],
];

describe('npm version ranges', () => {
  it.each(RANGES)('reads %j', (range, allowed, refused) => {
    expect(allowed.filter((version) => !satisfies(version, range))).toEqual([]);
    expect(refused.filter((version) => satisfies(version, range))).toEqual([]);
  });

  it('gives the newest version a range allows', () => {
    expect(maxSatisfying(['1.9.0', '1.10.0', '1.2.0', '2.0.0', 'latest'], '^1.0.0')).toBe('1.10.0');
    expect(maxSatisfying(['1.0.0'], '^2.0.0')).toBeNull();
  });
});
