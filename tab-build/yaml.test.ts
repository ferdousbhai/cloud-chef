import { describe, expect, it } from 'vitest';
import { parseYaml } from './yaml';

describe('parseYaml', () => {
  it('reads what pnpm writes', () => {
    const text = `---
lockfileVersion: '9.0'
---
# the project's own
settings: {autoInstallPeers: true, nothing: }

packages:

  '@a/b@1.0.0(c@2.0.0)':
    resolution: {integrity: sha512-a+/b==}
    engines: {node: '>=8', "npm": ">=\\u0031"}
    cpu: [x64, arm64]
    deprecated: |-
      It's gone.

        Use d: instead # please
    hasBin: true # it has

  ? a-long-key
  : size: 12
    empty: {}
list:
- one
- a: 1
  b: ~
`;
    expect(parseYaml(text)).toEqual([
      { lockfileVersion: '9.0' },
      {
        settings: { autoInstallPeers: true, nothing: null },
        packages: {
          '@a/b@1.0.0(c@2.0.0)': {
            resolution: { integrity: 'sha512-a+/b==' },
            engines: { node: '>=8', npm: '>=1' },
            cpu: ['x64', 'arm64'],
            deprecated: "It's gone.\n\n  Use d: instead # please",
            hasBin: true,
          },
          'a-long-key': { size: 12, empty: {} },
        },
        list: ['one', { a: 1, b: null }],
      },
    ]);
  });

  it.each([
    ['an anchor', 'a: &x 1'],
    ['an alias', 'a: *x'],
    ['a tag', 'a: !!str 1'],
    ['a key twice', 'a: 1\na: 2'],
    ['a key twice in braces', 'a: {b: 1, b: 2}'],
    ['a key twice, once in escapes', 'ab: 1\n"a\\u0062": 2'],
    ['text over several lines', 'a: b\n  c'],
    ['folded text', 'a: >-\n  b'],
    ['a tab', 'a:\n\tb: 1'],
    ['a value after a value', 'a: "b" c'],
    ['two keys in a line', 'a: b: c'],
    ['an open bracket', 'a: [b, c'],
    ['a stray indent', 'a:\n    b: 1\n  c: 2'],
  ])('refuses %s', (_name, text) => {
    expect(() => parseYaml(text)).toThrow(/^Line \d+: /);
  });
});
