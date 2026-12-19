/**
 * The YAML that pnpm writes: block and one-line `{…}`/`[…]` mappings and lists, plain and quoted text, `|` text, and
 * several documents in a file. Everything else YAML has (anchors, tags, text over several lines, the same key twice)
 * is refused, never guessed at.
 */

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };
/** A value, and the text after it. */
type Flow = { value: YamlValue; rest: string };

/** A mapping's key, up to its `:`: quoted, or plain text that doesn't start like anything else YAML has. */
const KEY =
  /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|(?:[^\s#,[\]{}&*!|>'"%@`?:-]|[?:-](?=\S))(?:[^:#]|:(?=\S)|(?<=\S)#)*?)(?=\s*:(?:\s|$))/;

/** Each document of `text`, in order. */
export function parseYaml(text: string): YamlValue[] {
  const documents: string[][] = [[]];
  const starts = [1];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (/^---(?:\s+#.*|\s*)$/.test(line)) {
      documents.push([]);
      starts.push(index + 2);
    } else {
      documents.at(-1)!.push(line);
    }
  }
  return documents.flatMap((lines, index) => {
    const document = new YamlDocument(lines, starts[index]!);
    // What comes before the first `---` is usually nothing.
    return index === 0 && documents.length > 1 && document.empty ? [] : [document.read()];
  });
}

class YamlDocument {
  readonly #lines: string[];
  readonly #start: number;
  #at = 0;

  constructor(lines: string[], start: number) {
    this.#lines = lines;
    this.#start = start;
  }

  get empty(): boolean {
    return this.#next() === null;
  }

  read(): YamlValue {
    const value = this.#block(0);
    if (this.#next()) {
      this.#refuse('something is indented unlike the rest');
    }
    return value;
  }

  #refuse(why: string): never {
    throw new Error(`Line ${this.#start + this.#at}: ${why}.`);
  }

  /** The next line that says something, as its indent and the rest. */
  #next(): { indent: number; text: string } | null {
    for (; this.#at < this.#lines.length; this.#at += 1) {
      const [, spaces = '', text = ''] = /^( *)(.*?)\s*$/.exec(this.#lines[this.#at]!) ?? [];
      if (text !== '' && !text.startsWith('#')) {
        return text.startsWith('\t') ? this.#refuse('it is indented with a tab') : { indent: spaces.length, text };
      }
    }
    return null;
  }

  /** What is written from the next line on, when it is indented at least `least`. */
  #block(least: number): YamlValue {
    const line = this.#next();
    if (!line || line.indent < least) {
      return null;
    }
    if (/^-(?:\s|$)/.test(line.text)) {
      return this.#list(line.indent);
    }
    if (/^\?\s/.test(line.text) || KEY.test(line.text)) {
      return this.#mapping(line.indent);
    }
    this.#at += 1;
    return this.#inline(line.text, line.indent);
  }

  #list(indent: number): YamlValue[] {
    const items: YamlValue[] = [];
    for (let line = this.#next(); line?.indent === indent && /^-(?:\s|$)/.test(line.text); line = this.#next()) {
      // An item starts where its own text does: a mapping's later keys line up with its first.
      this.#lines[this.#at] = `${' '.repeat(indent)} ${line.text.slice(1)}`;
      items.push(this.#block(indent + 1));
    }
    return items;
  }

  #mapping(indent: number): { [key: string]: YamlValue } {
    const entries = new Map<string, YamlValue>();
    for (let line = this.#next(); line?.indent === indent; line = this.#next()) {
      const long = /^\?\s+(.+)$/.exec(line.text)?.[1];
      const written = KEY.exec(long ? `${long}:` : line.text)?.[0] ?? this.#refuse('it is not a key and its value');
      const key = /^['"]/.test(written) ? this.#quoted(written) : written;
      if (entries.has(key)) {
        this.#refuse(`${key} is there twice`);
      }
      if (long) {
        // A long key has its value on the next line, which starts where its own text does.
        this.#at += 1;
        const value = this.#next();
        if (value?.indent !== indent || !/^:(?:\s|$)/.test(value.text)) {
          this.#refuse('a key has no value');
        }
        this.#lines[this.#at] = `${' '.repeat(indent)} ${value.text.slice(1)}`;
        entries.set(key, this.#block(indent + 1));
      } else {
        entries.set(key, this.#value(line.text.slice(line.text.indexOf(':', written.length) + 1).trim(), indent));
      }
    }
    return Object.fromEntries(entries);
  }

  /** A key's value: the rest of its line, or the lines under it. */
  #value(text: string, indent: number): YamlValue {
    this.#at += 1;
    if (text !== '' && !text.startsWith('#')) {
      return /^[|>]/.test(text) ? this.#literal(text, indent) : this.#inline(text, indent);
    }
    const line = this.#next();
    // A list may be as far in as the key it belongs to.
    return line?.indent === indent && /^-(?:\s|$)/.test(line.text) ? this.#list(indent) : this.#block(indent + 1);
  }

  /** The lines after `|`, without the indent they share. */
  #literal(header: string, indent: number): string {
    const ending = /^\|(-?)(?:\s+#.*)?$/.exec(header)?.[1] ?? this.#refuse('only `|` text is read');
    const lines: string[] = [];
    let shared = 0;
    for (; this.#at < this.#lines.length; this.#at += 1) {
      const line = this.#lines[this.#at]!;
      const spaces = /^ */.exec(line)![0].length;
      if (line.trim() !== '') {
        shared ||= spaces;
        if (spaces <= indent) {
          break;
        }
        if (spaces < shared) {
          this.#refuse('it is indented unlike the text above');
        }
      }
      lines.push(line.slice(shared));
    }
    const text = lines.join('\n').trimEnd();
    return ending === '-' || text === '' ? text : `${text}\n`;
  }

  /** A value on one line, with nothing after it but a comment. */
  #inline(text: string, indent: number): YamlValue {
    const { value, rest } = this.#flow(text, false);
    if (!/^(?:\s*|\s+#.*)$/.test(rest)) {
      this.#refuse('something follows a value');
    }
    const next = this.#next();
    if (next && next.indent > indent) {
      this.#refuse('a value goes on over several lines');
    }
    return value;
  }

  /** The value `text` starts with, and what is left; inside brackets, text also ends at `,`, `]` and `}`. */
  #flow(text: string, within: boolean): Flow {
    if (text.startsWith('[')) {
      const items: YamlValue[] = [];
      let rest = text.slice(1).trimStart();
      while (!rest.startsWith(']')) {
        const item = this.#flow(rest, true);
        items.push(item.value);
        rest = this.#separated(item.rest, ']');
      }
      return { value: items, rest: rest.slice(1) };
    }
    if (text.startsWith('{')) {
      const entries = new Map<string, YamlValue>();
      let rest = text.slice(1).trimStart();
      while (!rest.startsWith('}')) {
        const written = KEY.exec(rest)?.[0] ?? this.#refuse('it is not a key and its value');
        const key = /^['"]/.test(written) ? this.#quoted(written) : written;
        if (entries.has(key) || /[,[\]{}]/.test(/^['"]/.test(written) ? '' : written)) {
          this.#refuse(`${key} is there twice, or isn’t a key`);
        }
        const item = this.#flow(rest.slice(rest.indexOf(':', written.length) + 1).trimStart(), true);
        entries.set(key, item.value);
        rest = this.#separated(item.rest, '}');
      }
      return { value: Object.fromEntries(entries), rest: rest.slice(1) };
    }
    const quoted = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")/.exec(text)?.[0];
    if (quoted) {
      return { value: this.#quoted(quoted), rest: text.slice(quoted.length) };
    }
    const plain = (within ? /^(?:[^,[\]{}\s]|\s+(?![\s#,[\]{}]))*/ : /^(?:\S|\s+(?![\s#]))*/).exec(text)![0];
    if (/^[&*!|>'"%@`]|^[-?:](?:\s|$)|:(?:\s|$)/.test(plain)) {
      this.#refuse('it uses YAML that isn’t read here');
    }
    return { value: scalar(plain), rest: text.slice(plain.length) };
  }

  #separated(rest: string, end: string): string {
    const left = rest.trimStart();
    return left.startsWith(',')
      ? left.slice(1).trimStart()
      : left.startsWith(end)
        ? left
        : this.#refuse(`a ${end} is missing`);
  }

  #quoted(text: string): string {
    if (text.startsWith("'")) {
      return text.slice(1, -1).replaceAll("''", "'");
    }
    try {
      // JSON's escapes are YAML's too, and mean the same.
      return String(JSON.parse(text));
    } catch {
      return this.#refuse('its quoted text can’t be read');
    }
  }
}

function scalar(text: string): string | number | boolean | null {
  if (/^(?:~|null|Null|NULL)?$/.test(text)) {
    return null;
  }
  if (/^(?:true|True|TRUE|false|False|FALSE)$/.test(text)) {
    return text.toLowerCase() === 'true';
  }
  return /^(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+)$/i.test(text) ? Number(text) : text;
}
