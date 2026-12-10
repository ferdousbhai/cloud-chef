import type { Options as ReactMarkdownOptions } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema, type Options as RehypeSanitizeOptions } from 'rehype-sanitize';
import { allowedHTMLElements } from 'cloudchef-agent/allowed-html-elements';

type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
};

function rewriteThinkTags(node: MarkdownNode): void {
  if (node.type === 'html' && node.value !== undefined) {
    if (node.value.startsWith('<think>')) {
      node.value = `<div class="__cloudchefThought__">${node.value.slice(7)}`;
      return;
    }
    if (node.value.startsWith('</think>')) {
      node.value = `</div>${node.value.slice(8)}`;
      return;
    }
  }
  if (node.children) {
    for (const child of node.children) {
      rewriteThinkTags(child);
    }
  }
}

function remarkThinkRawContent() {
  return (tree: MarkdownNode) => {
    rewriteThinkTags(tree);
  };
}

const rehypeSanitizeOptions: RehypeSanitizeOptions = {
  ...defaultSchema,
  tagNames: allowedHTMLElements,
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), 'data*', ['className', '__cloudchefThought__']],
  },
  strip: [],
};

export const markdownRemarkPlugins: NonNullable<ReactMarkdownOptions['remarkPlugins']> = [
  remarkThinkRawContent,
  remarkGfm,
];

// rehypeRaw parses untrusted model/user HTML, so sanitization must remain the final rehype transform.
export const markdownRehypePlugins: NonNullable<ReactMarkdownOptions['rehypePlugins']> = [
  rehypeRaw,
  [rehypeSanitize, rehypeSanitizeOptions],
];
