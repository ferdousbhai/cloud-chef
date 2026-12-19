import { memo, useMemo, type ReactNode } from 'react';
import { Markdown, type MarkdownComponents } from './Markdown';

/**
 * A comment's words as markdown, the way an issue's comments read on GitHub: paragraphs, lists, emphasis, code,
 * quotes, tables and links. Comments are anyone's words shown on a public page, so raw HTML is dropped, pictures are
 * shown as their links, headings read as bold lines, and links leave CloudChef in a new tab. `@someone` links to their
 * page, `@cloudchef` is bold, and `#3` goes to thread 3 on this post.
 */

/** `@username` (not inside an address) and `#3`. */
const TOKEN = /((?<![\w@./-])@[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}(?![\w-])|(?<![\w&#/])#\d{1,6}\b)/gi;

function components(goTo: (number: number) => void): MarkdownComponents {
  const bold = ({ children }: { children?: ReactNode }) => <p className="font-semibold">{children}</p>;
  const CommentLink = ({ href = '', children }: { href?: string; children?: ReactNode }) => {
    const thread = /^#thread-(\d+)$/.exec(href);
    if (thread) {
      return (
        <a
          href={href}
          className="text-content-link no-underline hover:underline"
          onClick={(event) => {
            event.preventDefault();
            goTo(Number(thread[1]));
          }}
        >
          {children}
        </a>
      );
    }
    const own = href.startsWith('/') && !href.startsWith('//');
    return (
      <a
        href={href}
        className="text-content-link no-underline hover:underline"
        {...(own ? {} : { target: '_blank', rel: 'nofollow ugc noopener noreferrer' })}
      >
        {children}
      </a>
    );
  };
  return {
    words: (text) =>
      text.split(TOKEN).map((part, at) => {
        if (at % 2 === 0) {
          return part;
        }
        const name = part.slice(1).toLowerCase();
        return name === 'cloudchef' ? (
          <strong key={at}>{part}</strong>
        ) : (
          <CommentLink key={at} href={part.startsWith('#') ? `#thread-${name}` : `/${name}`}>
            {part}
          </CommentLink>
        );
      }),
    a: CommentLink,
    // A picture is shown as its link: pictures from anywhere on a public page could track who reads it.
    img: ({ src, alt }) =>
      src ? (
        <a href={src} target="_blank" rel="nofollow ugc noopener noreferrer" className="text-content-link">
          {alt || 'picture'}
        </a>
      ) : null,
    h1: bold,
    h2: bold,
    h3: bold,
    h4: bold,
    h5: bold,
    h6: bold,
    ul: ({ children }) => <ul className="ml-5 list-disc space-y-0.5">{children}</ul>,
    ol: ({ children }) => <ol className="ml-5 list-decimal space-y-0.5">{children}</ol>,
    blockquote: ({ children }) => (
      <blockquote className="border-l-2 border-bolt-elements-borderColor pl-2.5 text-content-secondary">
        {children}
      </blockquote>
    ),
    code: ({ children, className }) => (
      <code
        className={
          className ? 'text-[0.85em]' : 'rounded bg-bolt-elements-background-depth-3 px-1 py-px font-mono text-[0.85em]'
        }
      >
        {children}
      </code>
    ),
    pre: ({ children }) => (
      <pre className="overflow-x-auto rounded-md bg-bolt-elements-background-depth-3 p-2.5 font-mono text-xs">
        {children}
      </pre>
    ),
    table: ({ children }) => (
      <div className="max-w-full overflow-x-auto">
        <table className="text-xs [overflow-wrap:normal] [&_th]:whitespace-nowrap [&_td]:border [&_td]:border-bolt-elements-borderColor [&_td]:px-1.5 [&_th]:border [&_th]:border-bolt-elements-borderColor [&_th]:px-1.5">
          {children}
        </table>
      </div>
    ),
    hr: () => <hr className="border-bolt-elements-borderColor" />,
  };
}

export const CommentMarkdown = memo(function CommentMarkdown({
  text,
  goTo,
}: {
  text: string;
  goTo: (number: number) => void;
}) {
  const markdownComponents = useMemo(() => components(goTo), [goTo]);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 wrap-anywhere">
      <Markdown text={text} components={markdownComponents} />
    </div>
  );
});
