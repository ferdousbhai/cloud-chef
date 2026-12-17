/** `.env` files as `node:util` reads them. */
export function parseEnv(text: string) {
  const line =
    /^\s*(?:export\s+)?([\w.-]+)\s*=[ \t]*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\r\n#]*))[^\r\n]*$/gm;
  return Object.fromEntries(
    Array.from(text.matchAll(line), ([, name, double, single, backtick, plain]) => [
      name,
      double?.replace(/\\n/g, '\n') ?? single ?? backtick ?? plain.trim(),
    ]),
  );
}
