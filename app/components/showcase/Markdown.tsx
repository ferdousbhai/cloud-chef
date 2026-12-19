import { createElement, useMemo, type ComponentType, type ReactNode } from 'react';
import { parseMarkdown, type MarkdownElement, type MarkdownNode } from '~/lib/markdown';

/** Elements inside each other deeper than this aren't shown. */
const MAX_DEPTH = 100;

type Props = MarkdownElement['props'] & { children?: ReactNode };
export type MarkdownComponents = { [Tag in MarkdownElement['tag']]?: ComponentType<Props> } & {
  /** Shows words that aren't in a link or code. */
  words?: (text: string) => ReactNode;
};

/** Anyone's markdown as React elements, so their words are only ever text. `components` must not change each render. */
export function Markdown({ text, components }: { text: string; components: MarkdownComponents }) {
  return useMemo(() => {
    const show = (nodes: MarkdownNode[], depth: number, plain: boolean): ReactNode[] =>
      nodes.map((node, index) => {
        if (!(node instanceof Object)) {
          return plain ? node : (components.words?.(node) ?? node);
        }
        const { tag, props, children } = node;
        return depth < MAX_DEPTH
          ? createElement(
              components[tag] ?? tag,
              { ...props, key: index },
              children.length > 0 ? show(children, depth + 1, plain || tag === 'a' || tag === 'code') : undefined,
            )
          : null;
      });
    return show(parseMarkdown(text), 0, false);
  }, [text, components]);
}
