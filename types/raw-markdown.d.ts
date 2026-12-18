/** Markdown and plain-text docs bundled into the Worker as raw text (e.g. llms.txt for Accept: text/markdown). */
declare module '*.md?raw' {
  const content: string;
  export default content;
}

declare module '*.txt?raw' {
  const content: string;
  export default content;
}
