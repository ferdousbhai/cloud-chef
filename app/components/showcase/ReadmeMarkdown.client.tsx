import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href = '', children }) => {
    const own = href.startsWith('/') && !href.startsWith('//');
    const anchor = href.startsWith('#');
    return (
      <a
        href={href}
        className="text-content-link no-underline hover:underline"
        {...(own || anchor ? {} : { target: '_blank', rel: 'nofollow ugc noopener noreferrer' })}
      >
        {children}
      </a>
    );
  },
  img: ({ src, alt }) =>
    src ? (
      <a href={String(src)} target="_blank" rel="nofollow ugc noopener noreferrer" className="text-content-link">
        {alt || 'image'}
      </a>
    ) : null,
  h1: ({ children }) => (
    <h1 className="mt-1 border-b border-bolt-elements-borderColor pb-2 text-xl font-semibold text-content-primary">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 border-b border-bolt-elements-borderColor pb-1 text-base font-semibold text-content-primary">
      {children}
    </h2>
  ),
  h3: ({ children }) => <h3 className="mt-3 text-sm font-semibold text-content-primary">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-2 text-sm font-medium text-content-primary">{children}</h4>,
  p: ({ children }) => <p className="leading-relaxed text-content-primary">{children}</p>,
  ul: ({ children }) => <ul className="ml-5 list-disc space-y-1 text-content-primary">{children}</ul>,
  ol: ({ children }) => <ol className="ml-5 list-decimal space-y-1 text-content-primary">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-bolt-elements-borderColor pl-3 text-content-secondary">
      {children}
    </blockquote>
  ),
  code: ({ children, className }) => (
    <code
      className={
        className
          ? 'font-mono text-xs'
          : 'rounded bg-bolt-elements-background-depth-2 px-1.5 py-0.5 font-mono text-[0.85em] text-content-primary'
      }
    >
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 font-mono text-xs leading-relaxed text-content-primary">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-xs [&_td]:border [&_td]:border-bolt-elements-borderColor [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-bolt-elements-borderColor [&_th]:bg-bolt-elements-background-depth-2 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium">
        {children}
      </table>
    </div>
  ),
  hr: () => <hr className="my-2 border-bolt-elements-borderColor" />,
};

/** Safe GitHub-flavored Markdown renderer for project README and docs files (client-only). */
export const ReadmeMarkdown = memo(function ReadmeMarkdown({ content }: { content: string }) {
  return (
    <article className="grid min-w-0 gap-3 p-5 text-sm wrap-anywhere">
      <ReactMarkdown skipHtml remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </article>
  );
});
