/**
 * Which versions an npm range allows, as npm's own `semver` says: `^1.2`, `~1.2.3`, `1.x`, `>=1 <3`, `1 - 2`, `a || b`.
 * A prerelease is allowed only by a range that names one of the same version.
 */

type Version = { numbers: [number, number, number]; prerelease: string[] };
type Comparator = { operator: '<' | '<=' | '=' | '>' | '>='; version: Version };

const NUMBER = '0|[1-9]\\d*';
const TAG = `(?:-((?:${NUMBER}|\\d*[a-z-][\\da-z-]*)(?:\\.(?:${NUMBER}|\\d*[a-z-][\\da-z-]*))*))?(?:\\+[\\da-z-]+(?:\\.[\\da-z-]+)*)?`;
const PART = `(${NUMBER}|[x*])`;
const PARTIAL = `[v=\\s]*${PART}(?:\\.${PART}(?:\\.${PART}${TAG})?)?`;
const VERSION = new RegExp(`^v?(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})${TAG}$`, 'i');
const COMPARATOR = new RegExp(`^(\\^|~>?|[<>]?=?)${PARTIAL}$`, 'i');
const HYPHENATED = new RegExp(`^(${PARTIAL})\\s+-\\s+(${PARTIAL})$`, 'i');
/** Before every prerelease of a version, so `<2.0.0-0` leaves out `2.0.0-beta` too. */
const FIRST = ['0'];

export function satisfies(version: string, range: string): boolean {
  return maxSatisfying([version], range) !== null;
}

/** The highest of `versions` that `range` allows, or null for none. */
export function maxSatisfying(versions: readonly string[], range: string): string | null {
  const choices = parseRange(range);
  let best: { text: string; version: Version } | null = null;
  for (const text of versions) {
    const version = parseVersion(text);
    if (
      version &&
      choices?.some((comparators) => allows(comparators, version)) &&
      (!best || compare(version, best.version) > 0)
    ) {
      best = { text, version };
    }
  }
  return best?.text ?? null;
}

function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim());
  return match && versionOf(Number(match[1]), Number(match[2]), Number(match[3]), match[4]?.split('.'));
}

function versionOf(major: number, minor = 0, patch = 0, prerelease: string[] = []): Version {
  return { numbers: [major, minor, patch], prerelease };
}

/** The choices `||` separates, each the comparators a version must pass; null when it isn't a range. */
function parseRange(range: string): Comparator[][] | null {
  const choices = range.split('||').map((choice) => {
    const hyphenated = HYPHENATED.exec(choice.trim());
    const tokens = hyphenated
      ? [`>=${hyphenated[1]}`, `<=${hyphenated[6]}`]
      : choice
          .trim()
          .replace(/(\^|~>?|[<>]=?|=)\s+/g, '$1')
          .split(/\s+/);
    const comparators = tokens.map((token) => parseComparator(token || '*'));
    return comparators.includes(null) ? null : comparators.flatMap((comparator) => comparator ?? []);
  });
  return choices.includes(null) ? null : choices.flatMap((choice) => (choice ? [choice] : []));
}

function parseComparator(token: string): Comparator[] | null {
  const match = COMPARATOR.exec(token);
  if (!match) {
    return null;
  }
  const operator = match[1]!;
  const [major, minor, patch] = [match[2], match[3], match[4]].map((part) =>
    part === undefined || /[x*]/i.test(part) ? undefined : Number(part),
  );
  if (major === undefined) {
    // Nothing comes before or after every version.
    return operator === '<' || operator === '>' ? [{ operator: '<', version: versionOf(0, 0, 0, FIRST) }] : [];
  }
  const whole = minor !== undefined && patch !== undefined;
  const from = versionOf(major, minor, minor === undefined ? 0 : patch, whole ? match[5]?.split('.') : []);
  const nextMajor = versionOf(major + 1, 0, 0, FIRST);
  const nextMinor = minor === undefined ? nextMajor : versionOf(major, minor + 1, 0, FIRST);
  const between = (end: Version): Comparator[] => [
    { operator: '>=', version: from },
    { operator: '<', version: end },
  ];
  switch (operator) {
    case '^':
      return between(
        major > 0 || minor === undefined
          ? nextMajor
          : minor > 0 || patch === undefined
            ? nextMinor
            : versionOf(0, 0, patch + 1, FIRST),
      );
    case '~':
    case '~>':
      return between(nextMinor);
    case '<':
      return [{ operator, version: whole ? from : { ...from, prerelease: FIRST } }];
    case '>=':
      return [{ operator, version: from }];
    case '<=':
      return [whole ? { operator, version: from } : { operator: '<', version: nextMinor }];
    case '>':
      return [whole ? { operator, version: from } : { operator: '>=', version: { ...nextMinor, prerelease: [] } }];
    default:
      return whole ? [{ operator: '=', version: from }] : between(nextMinor);
  }
}

function allows(comparators: Comparator[], version: Version): boolean {
  return (
    comparators.every(({ operator, version: limit }) => {
      const order = compare(version, limit);
      return order === 0 ? operator.endsWith('=') : operator.startsWith(order < 0 ? '<' : '>');
    }) &&
    (version.prerelease.length === 0 ||
      comparators.some(
        ({ version: limit }) =>
          limit.prerelease.length > 0 && limit.numbers.every((number, index) => number === version.numbers[index]),
      ))
  );
}

function compare(a: Version, b: Version): number {
  for (const [index, number] of a.numbers.entries()) {
    if (number !== b.numbers[index]) {
      return number - b.numbers[index]!;
    }
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return b.prerelease.length - a.prerelease.length;
  }
  for (const [index, part] of a.prerelease.entries()) {
    const other = b.prerelease[index];
    if (other === undefined) {
      return 1;
    }
    if (part !== other) {
      const numeric = [part, other].map((text) => /^\d+$/.test(text));
      // A number comes before a word.
      return numeric[0] && numeric[1]
        ? Number(part) - Number(other)
        : numeric[0] !== numeric[1]
          ? numeric[0]
            ? -1
            : 1
          : part < other
            ? -1
            : 1;
    }
  }
  return a.prerelease.length - b.prerelease.length;
}
