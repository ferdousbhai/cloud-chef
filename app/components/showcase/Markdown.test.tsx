// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parseMarkdown } from '~/lib/markdown';
import { CommentMarkdown } from './CommentMarkdown';
import { Markdown } from './Markdown';

const NO_COMPONENTS = {};
const html = (text: string) =>
  // React asks for a picture ahead of the page it is in.
  renderToStaticMarkup(<Markdown text={text} components={NO_COMPONENTS} />).replace(/^<link [^>]*>/, '');

describe('Markdown', () => {
  it.each([
    ['headings', '# One #\n\nTwo\n---', '<h1>One</h1><h2>Two</h2>'],
    [
      'emphasis',
      '**a *b* c** ~~d~~ snake_case_word \\*e\\*',
      '<p><strong>a <em>b</em> c</strong> <del>d</del> snake_case_word *e*</p>',
    ],
    [
      'code',
      '`` a`b `` <b>x</b>\n\n```ts\nlet a = 1;\n\n\tb\n```',
      '<p><code>a`b</code> x</p><pre><code class="language-ts">let a = 1;\n\n\tb\n</code></pre>',
    ],
    [
      'a tight list in a loose one',
      '- a\n  1. b\n  2. c\n\n- d',
      '<ul><li><p>a</p><ol><li>b</li><li>c</li></ol></li><li><p>d</p></li></ul>',
    ],
    [
      'tasks',
      '- [x] a\n- [ ] b',
      '<ul><li><input type="checkbox" disabled="" readOnly="" checked=""/> a</li><li><input type="checkbox" disabled="" readOnly=""/> b</li></ul>',
    ],
    ['a quote that leaves out its mark', '> a\nb\n\nc', '<blockquote><p>a\nb</p></blockquote><p>c</p>'],
    ['line breaks', 'a  \nb\\\nc', '<p>a<br/>\nb<br/>c</p>'],
    [
      'links',
      '[a](/b "c") [d][E] <https://f.g> https://h.i/j_(k). l@m.no\n\n[e]: <http://p q>',
      '<p><a href="/b" title="c">a</a> <a href="http://p%20q">d</a> <a href="https://f.g">https://f.g</a> <a href="https://h.i/j_(k)">https://h.i/j_(k)</a>. <a href="mailto:l@m.no">l@m.no</a></p>',
    ],
    ['a link named by its address', '[https://a.b](https://a.b)', '<p><a href="https://a.b">https://a.b</a></p>'],
    ['pictures', '![a *b*](c.png)', '<p><img src="c.png" alt="a b"/></p>'],
    [
      'tables',
      '| a | b |\n|:--|--:|\n| `c\\|d` | e |',
      '<table><thead><tr><th style="text-align:left">a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td style="text-align:left"><code>c|d</code></td><td style="text-align:right">e</td></tr></tbody></table>',
    ],
    [
      'footnotes',
      'a[^n]\n\n[^n]: b',
      '<p>a<sup><a href="#user-content-fn-n">1</a></sup></p><hr/><ol><li id="user-content-fn-n"><p>b</p></li></ol>',
    ],
    ['characters by name', '&copy; &#35; &nope;', '<p>© # &amp;nope;</p>'],
  ])('shows %s', (_name, text, expected) => {
    expect(html(text)).toBe(expected);
  });

  it('lets nothing in that runs or leaves the page unseen', () => {
    expect(html('<script>alert(1)</script>\n\na <img src=x onerror=alert(1)> b <!-- c -->')).toBe('<p>a  b </p>');
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:a',
      '&#106;avascript:a',
      'java&#10;script:a',
      'data:text/html,a',
      'vbscript:a',
    ]) {
      expect(html(`[a](${url}) ![b](${url}) <${url}>`)).not.toMatch(/(?:href|src)="[^"]/);
    }
    expect(html('[a](/\\\\evil.example)')).toBe('<p><a href="/%5Cevil.example">a</a></p>');
  });

  it.each([
    ['*a ', '[a](', '![', '` `` ', 'a <!-- ', 'a <!x ', '<a b="', '> ', '- ', '[a]: b\n', 'a_', 'a@b.', '&amp;'],
  ])('reads a long run of anything in good time', (...runs) => {
    for (const run of runs) {
      const started = performance.now();
      parseMarkdown(run.repeat(50_000 / run.length));
      expect(performance.now() - started, run).toBeLessThan(2_000);
    }
  });
});

describe('CommentMarkdown', () => {
  it('links people and threads, outside code and links', () => {
    const comment = renderToStaticMarkup(
      <CommentMarkdown goTo={vi.fn()} text={'**@Ada** see #3, @cloudchef `@ada` [#4](https://a.b) me@ada.dev'} />,
    );
    const links = [...new DOMParser().parseFromString(comment, 'text/html').querySelectorAll('a')];
    expect(links.map((link) => [link.textContent, link.getAttribute('href'), link.target])).toEqual([
      ['@Ada', '/ada', ''],
      ['#3', '#thread-3', ''],
      ['#4', 'https://a.b', '_blank'],
      ['me@ada.dev', 'mailto:me@ada.dev', '_blank'],
    ]);
    expect(comment).toContain('<strong>@cloudchef</strong>');
  });
});
