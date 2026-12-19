/**
 * GitHub's markdown as a tree of elements: CommonMark with tables, task lists, strikethrough, bare links and footnotes.
 * It is for anyone's words on a public page: raw HTML is dropped, and a link to anything but the web or mail goes
 * nowhere. It runs in the browser, which knows the names of HTML's characters.
 */

type Align = { textAlign: 'left' | 'center' | 'right' };
export type MarkdownNode = string | MarkdownElement;
export type MarkdownElement = {
  tag: keyof HTMLElementTagNameMap;
  props: {
    alt?: string;
    checked?: boolean;
    className?: string;
    colSpan?: number;
    href?: string;
    id?: string;
    readOnly?: boolean;
    disabled?: boolean;
    src?: string;
    start?: number;
    style?: Align;
    title?: string;
    type?: string;
  };
  children: MarkdownNode[];
};

/** Quotes and lists inside each other deeper than this are read as text: nobody's words go there, only an attack. */
const MAX_DEPTH = 32;

const ATTRIBUTE = `\\s+[a-z_:][\\w.:-]*(?:\\s*=\\s*(?:[^\\s"'=<>\`]+|'[^']*'|"[^"]*"))?`;
const TAG = `<[a-z][a-z\\d-]*(?:${ATTRIBUTE})*\\s*/?>|</[a-z][a-z\\d-]*\\s*>`;
const BLOCK_TAGS =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|' +
  'fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|' +
  'menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|' +
  'track|ul';
/** Lines that start a block of HTML, and what ends each; null is a blank line. */
const HTML_BLOCKS: { start: RegExp; end: RegExp | null }[] = [
  { start: /^<(?:script|pre|style|textarea)(?:\s|>|$)/i, end: /<\/(?:script|pre|style|textarea)>/i },
  { start: /^<!--/, end: /-->/ },
  { start: /^<\?/, end: /\?>/ },
  { start: /^<![a-z]/i, end: />/ },
  { start: /^<!\[CDATA\[/, end: /\]\]>/ },
  { start: new RegExp(`^</?(?:${BLOCK_TAGS})(?:\\s|/?>|$)`, 'i'), end: null },
];
/** Any other tag alone on its line, which can't cut a paragraph short. */
const HTML_LINE = new RegExp(`^(?:${TAG})\\s*$`, 'i');

const LABEL = String.raw`\[((?:[^\\[\]]|\\[^]){1,999})\]`;
const TITLE = String.raw`"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\((?:[^()\\]|\\[^])*\)`;
const DEFINITION = new RegExp(
  String.raw`^${LABEL}:\s*(<(?:[^<>\n\\]|\\.)*>|[^\s<]\S*)(?:(?:[ \t]*\n[ \t]*|[ \t]+)(${TITLE}))?[ \t]*(?:\n|$)`,
);

type Reference = { url: string; title?: string };
type Footnote = { id: string; item: MarkdownElement; number: number };
type References = {
  links: Map<string, Reference>;
  footnotes: Map<string, Footnote>;
  /** In the order they are numbered. */ cited: Footnote[];
};

type Container = { element: MarkdownElement; quote: boolean; /** Columns an item's lines are in by. */ indent: number };
type List = { marker: string; loose: boolean };
type Leaf =
  | { kind: 'paragraph'; element: MarkdownElement; lines: string[] }
  | { kind: 'fence'; element: MarkdownElement; lines: string[]; fence: string; indent: number }
  | { kind: 'indented'; element: MarkdownElement; lines: string[] }
  | { kind: 'table'; element: MarkdownElement; align: (Align | undefined)[] }
  | { kind: 'html'; end: RegExp | null };

export function parseMarkdown(text: string): MarkdownNode[] {
  return new BlockParser().parse(text);
}

function element(
  tag: MarkdownElement['tag'],
  children: MarkdownNode[] = [],
  props: MarkdownElement['props'] = {},
): MarkdownElement {
  return { tag, props, children };
}

/** Finds the blocks line by line, as CommonMark's own description does; their text is read once every link is known. */
class BlockParser {
  readonly #root = element('div');
  readonly #open: Container[] = [{ element: this.#root, quote: false, indent: 0 }];
  readonly #lists = new Map<MarkdownElement, List>();
  readonly #texts: { element: MarkdownElement; text: string }[] = [];
  readonly #references: References = { links: new Map(), footnotes: new Map(), cited: [] };
  #leaf: Leaf | null = null;
  /** What is left of the line, and the column it starts at. */
  #rest = '';
  #column = 0;
  /** How many of the open containers the line is in. */
  #matched = 1;
  /** When this line was blank, or the one before it, the innermost quote that one was in. */
  #blankIn: number | null = null;
  #afterBlankIn: number | null = null;

  parse(text: string): MarkdownNode[] {
    for (const line of text.replace(/^\uFEFF|\r?\n$/g, '').split(/\r\n|\n|\r/)) {
      this.#line(line);
    }
    this.#closeTo(1);
    for (const { element: target, text: inline } of this.#texts) {
      target.children = target.children.concat(parseInline(inline, this.#references));
    }
    for (const [list, { loose }] of this.#lists) {
      for (const item of loose ? [] : list.children) {
        // A tight list's items hold their words without a paragraph.
        if (item instanceof Object) {
          item.children = item.children.flatMap((child) =>
            child instanceof Object && child.tag === 'p' ? child.children : [child],
          );
        }
      }
    }
    const notes = this.#references.cited.map(({ item }) => item);
    return notes.length > 0 ? [...this.#root.children, element('hr'), element('ol', notes)] : this.#root.children;
  }

  #line(line: string): void {
    this.#rest = line;
    this.#column = 0;
    this.#afterBlankIn = this.#blankIn;
    this.#blankIn = null;
    this.#matched = 1;
    while (this.#matched < this.#open.length && this.#continues(this.#open[this.#matched]!)) {
      this.#matched += 1;
    }
    if (this.#matched === this.#open.length && this.#continuesLeaf()) {
      return;
    }
    let started: 'container' | null = null;
    while (!this.#isBlank()) {
      const next = this.#startsBlock();
      if (next === 'block') {
        return;
      }
      if (next === null) {
        break;
      }
      started = next;
    }
    const leaf = this.#leaf;
    if (this.#isBlank()) {
      this.#closeTo(this.#matched);
      // A marker with nothing after it is an empty item, not a blank line.
      this.#blankIn = started ? null : this.#innermostQuote();
    } else if (leaf?.kind === 'paragraph') {
      // Also one further in, whose `>` or indent the line leaves out.
      leaf.lines.push(this.#text());
    } else if (leaf?.kind === 'table' && this.#matched === this.#open.length) {
      leaf.element.children.push(this.#row('td', tableCells(this.#rest), leaf.align));
    } else {
      const paragraph = element('p');
      this.#add(paragraph);
      this.#leaf = { kind: 'paragraph', element: paragraph, lines: [this.#text()] };
    }
  }

  /** Starts the block the rest of the line does: all of the line, or a container for what is left of it. */
  #startsBlock(): 'block' | 'container' | null {
    const indent = this.#indent();
    const text = this.#text();
    /** In the paragraph above, which some blocks can't cut short. */
    const within = this.#leaf?.kind === 'paragraph' && this.#matched === this.#open.length;

    if (indent >= 4) {
      if (this.#leaf?.kind === 'paragraph') {
        return null;
      }
      const code = element('code');
      this.#add(element('pre', [code]));
      this.#take(4);
      this.#leaf = { kind: 'indented', element: code, lines: [this.#rest] };
      return 'block';
    }

    if (text.startsWith('>') && this.#open.length < MAX_DEPTH) {
      const quote = element('blockquote');
      this.#add(quote);
      this.#takeQuoteMark(indent);
      this.#enter({ element: quote, quote: true, indent: 0 });
      return 'container';
    }

    const heading = /^(#{1,6})(?:[ \t]+(.*))?$/.exec(text);
    if (heading) {
      const title = element(HEADINGS[heading[1]!.length - 1]!);
      this.#add(title);
      this.#texts.push({ element: title, text: (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '') });
      return 'block';
    }

    const fence = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(text);
    if (fence) {
      const language = literal(/\S*/.exec(fence[2]!.trim())![0]);
      const code = element('code', [], language ? { className: `language-${language}` } : {});
      this.#add(element('pre', [code]));
      this.#leaf = { kind: 'fence', element: code, lines: [], fence: fence[1]!, indent };
      return 'block';
    }

    const html = text.startsWith('<')
      ? (HTML_BLOCKS.find(({ start }) => start.test(text)) ??
        (this.#leaf?.kind !== 'paragraph' && HTML_LINE.test(text) ? { end: null } : null))
      : null;
    if (html) {
      // It leaves its place, so what is on either side of it stays apart.
      this.#add('');
      this.#leaf = html.end?.test(text) ? null : { kind: 'html', end: html.end };
      return 'block';
    }

    if (within && this.#underlines(text)) {
      return 'block';
    }

    if (/^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(text)) {
      this.#add(element('hr'));
      return 'block';
    }

    const note = this.#open.length < MAX_DEPTH ? /^\[\^([^\s\]]+)\]:/.exec(text) : null;
    if (note) {
      this.#closeTo(this.#matched);
      this.#take(indent);
      this.#advance(note[0].length);
      const id = `user-content-fn-${encodeURIComponent(note[1]!)}`;
      const item = element('li', [], { id });
      const label = normalLabel(note[1]!);
      const { footnotes } = this.#references;
      footnotes.set(label, footnotes.get(label) ?? { id, item, number: 0 });
      this.#enter({ element: item, quote: false, indent: 4 });
      return 'container';
    }

    const marker = /^(?:([-+*])|(\d{1,9})([.)]))(?=[ \t]|$)/.exec(text);
    const empty = marker?.[0].length === text.trimEnd().length;
    if (!marker || this.#open.length >= MAX_DEPTH || (within && (empty || Number(marker[2] ?? 1) !== 1))) {
      return null;
    }
    const item = element('li');
    this.#listFor(marker).children.push(item);
    this.#take(indent);
    this.#advance(marker[0].length);
    const spaces = this.#indent();
    const padding = empty || spaces > 4 ? 1 : spaces;
    this.#take(padding);
    this.#enter({ element: item, quote: false, indent: indent + marker[0].length + padding });
    return 'container';
  }

  /** Ends what the line isn't in, and puts a block in the innermost container it is in. */
  #add(block: MarkdownNode): void {
    this.#closeTo(this.#matched);
    const { element: parent } = this.#open.at(-1)!;
    const above = this.#open.at(-2)?.element.children.at(-1);
    const list = above instanceof Object && above.children.at(-1) === parent ? this.#lists.get(above) : undefined;
    if (list && parent.children.length > 0 && this.#isAfterBlank()) {
      list.loose = true;
    }
    parent.children.push(block);
  }

  #enter(container: Container): void {
    this.#open.push(container);
    this.#matched = this.#open.length;
  }

  /** Whether a blank line came just before this one, not only inside a quote that is over. */
  #isAfterBlank(): boolean {
    return this.#afterBlankIn !== null && this.#afterBlankIn < this.#matched;
  }

  #innermostQuote(): number {
    return this.#open.findLastIndex(({ quote }) => quote);
  }

  /** Whether the line is still in `container`, taking what says so off it. */
  #continues(container: Container): boolean {
    const indent = this.#indent();
    if (container.quote) {
      if (indent > 3 || !this.#text().startsWith('>')) {
        return false;
      }
      this.#takeQuoteMark(indent);
      return true;
    }
    if (this.#isBlank() ? container.element.children.length === 0 : indent < container.indent) {
      return false;
    }
    this.#take(container.indent);
    return true;
  }

  /** Gives the line to the code or HTML it is in the middle of. */
  #continuesLeaf(): boolean {
    const leaf = this.#leaf;
    switch (leaf?.kind) {
      case 'fence': {
        const closing = /^(`{3,}|~{3,})[ \t]*$/.exec(this.#text())?.[1];
        if (closing?.startsWith(leaf.fence) && this.#indent() < 4) {
          this.#closeTo(this.#matched);
        } else {
          this.#take(leaf.indent);
          leaf.lines.push(this.#rest);
        }
        return true;
      }
      case 'html':
        if (leaf.end ? leaf.end.test(this.#rest) : this.#isBlank()) {
          this.#leaf = null;
          return leaf.end !== null;
        }
        return true;
      case 'indented':
        if (this.#indent() < 4 && !this.#isBlank()) {
          return false;
        }
        this.#blankIn = this.#isBlank() ? this.#innermostQuote() : null;
        this.#take(4);
        leaf.lines.push(this.#rest);
        return true;
      default:
        return false;
    }
  }

  /** Makes the paragraph above a heading or a table, when this line under it says so. */
  #underlines(text: string): boolean {
    const leaf = this.#leaf;
    if (leaf?.kind !== 'paragraph') {
      return false;
    }
    const underline = /^(?:=+|-+)[ \t]*$/.exec(text);
    if (underline) {
      const title = this.#withoutDefinitions(leaf.lines.join('\n'));
      if (!title) {
        return false;
      }
      leaf.element.tag = text.startsWith('=') ? 'h1' : 'h2';
      this.#texts.push({ element: leaf.element, text: title });
      this.#leaf = null;
      return true;
    }
    const columns = /[|:]/.test(text) ? tableCells(text) : [];
    const header = tableCells(leaf.lines.at(-1)!);
    if (columns.length === 0 || columns.length !== header.length || !columns.every((cell) => /^:?-+:?$/.test(cell))) {
      return false;
    }
    leaf.lines.pop();
    const align = columns.map((cell): Align | undefined =>
      cell.startsWith(':')
        ? { textAlign: cell.endsWith(':') ? 'center' : 'left' }
        : cell.endsWith(':')
          ? { textAlign: 'right' }
          : undefined,
    );
    const body = element('tbody');
    this.#add(element('table', [element('thead', [this.#row('th', header, align)]), body]));
    this.#leaf = { kind: 'table', element: body, align };
    return true;
  }

  #row(tag: 'td' | 'th', cells: string[], align: (Align | undefined)[]): MarkdownElement {
    const row = element('tr');
    for (const [index, text] of cells.slice(0, align.length).entries()) {
      const cell = element(tag, [], { style: align[index] });
      this.#texts.push({ element: cell, text });
      row.children.push(cell);
    }
    if (cells.length < align.length) {
      row.children.push(element(tag, [], { colSpan: align.length - cells.length }));
    }
    return row;
  }

  /** The list a new item goes in: the one just above when it has the same marker, or a new one. */
  #listFor(marker: RegExpExecArray): MarkdownElement {
    this.#closeTo(this.#matched);
    const kind = marker[1] ?? marker[3]!;
    const last = this.#open.at(-1)!.element.children.at(-1);
    const list = last instanceof Object ? this.#lists.get(last) : undefined;
    if (last instanceof Object && list?.marker === kind) {
      list.loose ||= this.#isAfterBlank();
      return last;
    }
    const start = Number(marker[2] ?? 1);
    const added = element(marker[1] ? 'ul' : 'ol', [], start === 1 ? {} : { start });
    this.#add(added);
    this.#lists.set(added, { marker: kind, loose: false });
    return added;
  }

  /** Ends the innermost block, and every container from `count` on. */
  #closeTo(count: number): void {
    const leaf = this.#leaf;
    const parent = this.#open.at(-1)!.element;
    if (leaf?.kind === 'paragraph') {
      const text = this.#withoutDefinitions(leaf.lines.join('\n'));
      // A task is a list item that starts with its box.
      const task = parent.tag === 'li' && parent.children.length === 1 ? /^\[([ \txX])\](?=\s+\S)/.exec(text) : null;
      if (task) {
        leaf.element.children.push(
          element('input', [], { type: 'checkbox', checked: /x/i.test(task[1]!), disabled: true, readOnly: true }),
          ' ',
        );
      }
      if (text) {
        this.#texts.push({ element: leaf.element, text: task ? text.slice(3) : text });
      } else {
        parent.children.splice(-1, 1, '');
      }
    } else if (leaf?.kind === 'fence' || leaf?.kind === 'indented') {
      const code = leaf.lines.join('\n');
      const text = leaf.kind === 'fence' ? code : code.replace(/(?:\n[ \t]*)+$/, '');
      leaf.element.children.push(leaf.lines.length > 0 ? `${text}\n` : '');
    }
    this.#leaf = null;
    this.#open.length = count;
  }

  /** A paragraph's text without the links' addresses it starts with, which are kept for later. */
  #withoutDefinitions(text: string): string {
    const { links } = this.#references;
    let left = text.trimEnd();
    for (let link = DEFINITION.exec(left); link?.[1]!.trim(); link = DEFINITION.exec(left)) {
      const label = normalLabel(link[1]!);
      if (!links.has(label)) {
        links.set(label, { url: addressOf(link[2]!), title: link[3] && literal(link[3].slice(1, -1)) });
      }
      left = left.slice(link[0].length).trimStart();
    }
    return left;
  }

  /** The rest of the line after its indent: spaces and tabs, not the other blanks `trim` takes. */
  #text(): string {
    return this.#rest.replace(/^[ \t]+/, '');
  }

  #isBlank(): boolean {
    return /^[ \t]*$/.test(this.#rest);
  }

  /** How many columns of space the rest of the line starts with; a tab goes to the next fourth. */
  #indent(): number {
    let column = this.#column;
    for (const character of this.#rest) {
      if (character !== ' ' && character !== '\t') {
        break;
      }
      column += character === '\t' ? 4 - (column % 4) : 1;
    }
    return column - this.#column;
  }

  /** Takes up to so many columns of space off the line. */
  #take(columns: number): void {
    for (let left = columns; left > 0 && /^[ \t]/.test(this.#rest);) {
      const width = this.#rest.startsWith('\t') ? 4 - (this.#column % 4) : 1;
      this.#rest = `${' '.repeat(Math.max(0, width - left))}${this.#rest.slice(1)}`;
      this.#column += Math.min(width, left);
      left -= width;
    }
  }

  #advance(characters: number): void {
    this.#rest = this.#rest.slice(characters);
    this.#column += characters;
  }

  #takeQuoteMark(indent: number): void {
    this.#take(indent);
    this.#advance(1);
    this.#take(1);
  }
}

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

function tableCells(row: string): string[] {
  const cells = row
    .trim()
    .replace(/^\|/, '')
    .split(/(?<!\\)\|/);
  if (cells.at(-1)!.trim() === '') {
    cells.pop();
  }
  return cells.map((cell) => cell.trim().replaceAll('\\|', '|'));
}

/** A run of `*`, `_` or `~` that may start or end emphasis. */
type Run = { mark: string; count: number; length: number; opens: boolean; closes: boolean };
type Item = { node: MarkdownNode } | { run: Run };
type Bracket = { at: number; from: number; image: boolean };

/** Where text may stop being only text: a character with a meaning, or the start of a bare link or mail address. */
const SPECIAL =
  /[\\`*_~[\]<&\n]|!\[|(?<![a-z])https?:\/\/(?=[a-z\d\u0080-\uffff])|(?<![a-z\d])www\.(?=[a-z\d\u0080-\uffff])|(?<![a-z\d.+-])[a-z\d.+_-]{1,64}@[a-z\d_-]+(?:\.[a-z\d_-]+)*\.[a-z\d_-]*[a-z](?!\.?[\w-])/gi;
const INLINE_HTML = new RegExp(
  `(?:${TAG}|<!--(?:-?>|[^]*?-->)|<\\?[^]*?\\?>|<![a-z][^>]*>|<!\\[CDATA\\[[^]*?\\]\\]>)`,
  'iy',
);
const AUTOLINK = /<(?:([a-z][a-z\d+.-]{1,31}:[^\s<>]*)|([\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)*))>/iy;
const ENTITY = /&(?:#x[\da-f]{1,6}|#\d{1,7}|[a-z][a-z\d]{1,31});/iy;
const NESTED = String.raw`(?:[^\s()\\]|\\[^]|\((?:[^\s()\\]|\\[^]|\((?:[^\s()\\]|\\[^])*\))*\))`;
const DESTINATION = new RegExp(
  String.raw`\(\s*(?:(<(?:[^<>\n\\]|\\.)*>|(?!<)${NESTED}+)(?:\s+(${TITLE}))?)?\s*\)`,
  'y',
);
const REFERENCE = new RegExp(LABEL, 'y');

function parseInline(source: string, references: References): MarkdownNode[] {
  const text = source.trim();
  const items: Item[] = [];
  const brackets: Bracket[] = [];
  /** How many of them have a link in them already, and so can't be one. */
  let linked = 0;
  /** Endings already looked for and not found, so each is looked for to the end of the text once. */
  const missing = new Set<string>();
  let at = 0;
  const add = (node: MarkdownNode) => items.push({ node });
  const read = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };

  while (at < text.length) {
    SPECIAL.lastIndex = at;
    const special = SPECIAL.exec(text);
    if (!special) {
      add(text.slice(at));
      break;
    }
    if (special.index > at) {
      add(text.slice(at, special.index));
    }
    at = special.index;
    const [token] = special;

    if (token === '\\') {
      const next = text[at + 1] ?? '';
      const escapes = /[!-/:-@[-`{-~]/.test(next);
      add(next === '\n' ? element('br') : escapes ? next : token);
      at += next === '\n' || escapes ? 2 : 1;
    } else if (token === '\n') {
      const before = items.at(-1);
      if (before && 'node' in before && !(before.node instanceof Object)) {
        const line = before.node.replace(/ +$/, '');
        if (before.node.length - line.length > 1) {
          add(element('br'));
        }
        before.node = line;
      }
      add('\n');
      at += /\n[ \t]*/y.exec(text.slice(at))![0].length;
    } else if (token === '`') {
      const ticks = read(/`+/y)![0];
      const end = missing.has(ticks) ? null : new RegExp(`(?<!\`)${ticks}(?!\`)`, 'g');
      const from = at + ticks.length;
      if (end) {
        end.lastIndex = from;
      }
      const close = end?.exec(text);
      if (close) {
        const code = text.slice(from, close.index).replaceAll('\n', ' ');
        add(element('code', [/^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code]));
      } else {
        missing.add(ticks);
        add(ticks);
      }
      at = close ? close.index + ticks.length : from;
    } else if (/^[*_~]$/.test(token)) {
      const length = /^(.)\1*/.exec(text.slice(at))![0].length;
      items.push({ run: runAt(text, at, token, length) });
      at += length;
    } else if (token === '[' || token === '![') {
      const note = token === '[' ? read(/\[\^([^\s\]]+)\]/y) : null;
      const footnote = note ? references.footnotes.get(normalLabel(note[1]!)) : undefined;
      if (note && footnote) {
        footnote.number ||= references.cited.push(footnote);
        add(element('sup', [element('a', [String(footnote.number)], { href: `#${footnote.id}` })]));
        at += note[0].length;
      } else {
        at += token.length;
        brackets.push({ at: items.length, from: at, image: token === '![' });
        add(token);
      }
    } else if (token === ']') {
      const bracket = brackets.pop();
      const label = bracket ? text.slice(bracket.from, at) : '';
      at += 1;
      const target = bracket && (bracket.image || brackets.length >= linked) ? targetAt(label) : null;
      linked = Math.min(linked, brackets.length);
      if (bracket && target) {
        const inside = items.splice(bracket.at).slice(1);
        if (bracket.image) {
          const alt = textOf(emphasized(inside));
          add(element('img', [], { src: target.url, alt, title: target.title }));
        } else {
          // A link holds no other: a bare one in it is its words, and one around it is only brackets.
          const children = emphasized(
            inside.flatMap((item) =>
              'node' in item && item.node instanceof Object && item.node.tag === 'a'
                ? item.node.children.map((node) => ({ node }))
                : [item],
            ),
          );
          add(element('a', children, { href: target.url, title: target.title }));
          linked = brackets.length;
        }
      } else {
        add(']');
      }
    } else if (token === '<') {
      const address = read(AUTOLINK);
      const ending = /^<(?:!--|\?|!\[CDATA\[|!(?=[a-z]))/i.exec(text.slice(at, at + 9))?.[0];
      const html = address || (ending && missing.has(ending)) ? null : read(INLINE_HTML);
      if (address) {
        add(linkTo(address[1] ?? `mailto:${address[2]}`, (address[1] ?? address[2])!));
      } else if (!html) {
        if (ending) {
          missing.add(ending);
        }
        add('<');
      }
      at += (address ?? html)?.[0].length ?? 1;
    } else if (token === '&') {
      const entity = read(ENTITY)?.[0] ?? '&';
      add(decode(entity));
      at += entity.length;
    } else if (token.includes('@')) {
      add(linkTo(`mailto:${token}`, token));
      at += token.length;
    } else {
      // In brackets it ends with them: `[https://a.b](https://a.b)`.
      const url = bareUrl(read(brackets.length > 0 ? /[^\s<\]]+/y : /[^\s<]+/y)![0]);
      add(linkTo(/^www\./i.test(url) ? `http://${url}` : url, url));
      at += url.length;
    }
  }
  return emphasized(items);

  /** Where the brackets that just ended go: `(url "title")`, `[label]`, or the label they hold. */
  function targetAt(label: string): Reference | null {
    const direct = read(DESTINATION);
    if (direct) {
      at += direct[0].length;
      return { url: addressOf(direct[1] ?? ''), title: direct[2] && literal(direct[2].slice(1, -1)) };
    }
    const reference = read(REFERENCE);
    const found = label.length < 1000 || reference ? references.links.get(normalLabel(reference?.[1] ?? label)) : null;
    if (!found) {
      return null;
    }
    at += reference?.[0].length ?? (text.startsWith('[]', at) ? 2 : 0);
    return found;
  }
}

/** Whether a run can start or end emphasis, by what is on either side of it. */
function runAt(text: string, at: number, mark: string, length: number): Run {
  const before = Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? ' ';
  const after = String.fromCodePoint(text.codePointAt(at + length) ?? 32);
  const [spaceBefore, spaceAfter] = [/\s/.test(before), /\s/.test(after)];
  const [markBefore, markAfter] = [/[\p{P}\p{S}]/u.test(before), /[\p{P}\p{S}]/u.test(after)];
  const left = !spaceAfter && (!markAfter || spaceBefore || markBefore);
  const right = !spaceBefore && (!markBefore || spaceAfter || markAfter);
  const usable = mark !== '~' || length < 3;
  return {
    mark,
    count: length,
    length,
    opens: usable && left && (mark !== '_' || !right || markBefore),
    closes: usable && right && (mark !== '_' || !left || markAfter),
  };
}

/** Pairs the runs up, and joins the text between. */
function emphasized(items: Item[]): MarkdownNode[] {
  const done: Item[] = [];
  /** Where in `done` each run that can still start emphasis is. */
  const openers: number[] = [];
  /** How many openers were there when a kind of closer found none, so they aren't looked through again. */
  const searched = new Map<string, number>();
  for (const item of items) {
    if (!('run' in item)) {
      done.push(item);
      continue;
    }
    const { run } = item;
    /** Closers of one kind can end the same openers. */
    const kind = `${run.mark}${run.opens}${run.mark === '~' ? run.length : run.length % 3}`;
    while (run.closes && run.count > 0) {
      const from = searched.get(kind) ?? 0;
      let found = openers.length - 1;
      while (found >= from && !pairs(runOf(done[openers[found]!]!), run)) {
        found -= 1;
      }
      if (found < from) {
        searched.set(kind, openers.length);
        break;
      }
      const opener = runOf(done[openers[found]!]!);
      const used = run.mark === '~' ? run.count : Math.min(2, opener.count, run.count);
      const children = joined(done.splice(openers[found]! + 1));
      opener.count -= used;
      run.count -= used;
      openers.length = opener.count > 0 ? found + 1 : found;
      for (const [other, count] of searched) {
        searched.set(other, Math.min(count, openers.length));
      }
      if (opener.count === 0) {
        done.pop();
      }
      done.push({ node: element(run.mark === '~' ? 'del' : used === 2 ? 'strong' : 'em', children) });
    }
    if (run.count > 0) {
      if (run.opens) {
        openers.push(done.length);
      }
      done.push(item);
    }
  }
  return joined(done);
}

function runOf(item: Item): Run {
  if ('run' in item) {
    return item.run;
  }
  throw new Error('Only runs are kept as openers.');
}

function pairs(opener: Run, closer: Run): boolean {
  if (opener.mark !== closer.mark) {
    return false;
  }
  if (closer.mark === '~') {
    return opener.length === closer.length;
  }
  return !((closer.opens || opener.closes) && closer.length % 3 !== 0 && (opener.length + closer.length) % 3 === 0);
}

/** The items as nodes: a run left over is only its characters, and text beside text is one. */
function joined(items: Item[]): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let text = '';
  for (const item of items) {
    const node = 'run' in item ? item.run.mark.repeat(item.run.count) : item.node;
    if (node instanceof Object) {
      if (text) {
        nodes.push(text);
      }
      text = '';
      nodes.push(node);
    } else {
      text += node;
    }
  }
  return text ? [...nodes, text] : nodes;
}

function textOf(nodes: MarkdownNode[]): string {
  return nodes.map((node) => (node instanceof Object ? (node.props.alt ?? textOf(node.children)) : node)).join('');
}

function linkTo(url: string, words: string): MarkdownElement {
  return element('a', [words], { href: safeUrl(url) });
}

/** A bare link without the punctuation that ends the sentence around it, or a `)` it doesn't open. */
function bareUrl(text: string): string {
  let end = text.length;
  let unopened = text.split(')').length - text.split('(').length;
  for (;;) {
    const last = text[end - 1]!;
    const entity = last === ';' ? /&[a-z\d]+;$/i.exec(text.slice(Math.max(0, end - 40), end))?.[0] : undefined;
    if (entity) {
      end -= entity.length;
    } else if (/[?!.,:;*_~'"]/.test(last)) {
      end -= 1;
    } else if (last === ')' && unopened > 0) {
      end -= 1;
      unopened -= 1;
    } else {
      return text.slice(0, end);
    }
  }
}

/** A written address, in `<…>` or not. */
function addressOf(written: string): string {
  return safeUrl(literal(written.startsWith('<') ? written.slice(1, -1) : written));
}

/**
 * The web, mail, or an address on this site; nothing that runs, such as `javascript:`. Blanks and `\\` are spelled out,
 * since a browser reads `/\\a.b` as another site's address.
 */
function safeUrl(url: string): string {
  return /^(?:(?:https?|ircs?|mailto|xmpp):|[^:/?#]*(?:[/?#]|$))/i.test(url)
    ? url.replace(/[\0- \\]/g, encodeURIComponent)
    : '';
}

function normalLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
}

/** Text with its backslashes and `&name;`s read. */
function literal(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])|&(?:#x[\da-f]{1,6}|#\d{1,7}|[a-z][a-z\d]{1,31});/gi, (found, escaped) =>
    escaped === undefined ? decode(found) : String(escaped),
  );
}

/** The character `&name;` stands for. A `textarea` holds only text, so nothing in it is ever an element. */
function decode(entity: string): string {
  const box = document.createElement('textarea');
  box.innerHTML = entity;
  return box.value;
}
