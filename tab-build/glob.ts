/** `**` standing for whole folders, or for everything from there on; any other `*`s; `?`; `[a-z]`; or one character. */
const TOKEN =
  /(?<folders>(?:(?<![^/{,])\*\*\/)+)|(?<all>(?<![^/{,])\*\*(?![^},]))|\*+|\?|\[(?<not>[!^]?)(?<set>\]?[^\]/]*)\]|\\?(?<character>[^])/g;

/**
 * Whether a path, dotfiles included, matches `glob` whole. Globs are as Tailwind's sources have them: `*`, `**`, `?`,
 * `[a-z]`, `[!a-z]`, `{a,b}`, and `\` before a character meant as itself.
 */
export function globMatcher(glob: string): (path: string) => boolean {
  let depth = 0;
  let pattern = '';
  for (const { 0: token, groups = {} } of glob.matchAll(TOKEN)) {
    if (groups.folders) {
      pattern += '(?:[^/]+/)*';
    } else if (groups.all) {
      pattern += '.*';
    } else if (groups.set) {
      pattern += `(?!/)[${groups.not && '^'}${groups.set.replace(/[\\[\]^]/g, '\\$&')}]`;
    } else if (token.startsWith('*')) {
      pattern += '[^/]*';
    } else if (token === '?') {
      pattern += '[^/]';
    } else if (token === '{') {
      depth += 1;
      pattern += '(?:';
    } else if (token === '}') {
      depth -= 1;
      pattern += ')';
    } else if (token === ',' && depth > 0) {
      pattern += '|';
    } else {
      pattern += groups.character!.replace(/[\\^$.*+?()[\]{}|]/, '\\$&');
    }
  }
  const matches = new RegExp(`^(?:${pattern})$`, 's');
  return (path) => matches.test(path);
}
