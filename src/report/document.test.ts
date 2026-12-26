import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { renderDocument, type ImageResolver } from './index.ts';

// The written report's page (ticket 17): Markdown under `docs/report/` to one
// standalone HTML file, which headless Edge prints to PDF. It is pure, so each
// construct is checked on its exact output, and the page is checked on the
// property that matters for anything printed from text an agent wrote:
// nothing in the source can become markup the renderer did not make itself.

const identity: ImageResolver = (url) => url;
const options = { resolveImage: identity };

/** What the page holds between `<body>` and `</body>`. */
function body(markdown: string, resolveImage: ImageResolver = identity): string {
  const html = renderDocument(markdown, { resolveImage }).html;
  const between = /<body>\n([\s\S]*)\n<\/body>/.exec(html);
  assert.ok(between !== null, 'the page has a body');
  return between[1];
}

// ---- blocks ------------------------------------------------------------------

test('the title is the first level-one heading without its markup, and headings render in order', () => {
  const page = renderDocument('# Who&When **and** `others`\n\nText.\n\n## 1 Introduction ##\n\n### 1.1 Scope\n', options);
  assert.equal(page.title, 'Who&When and others');
  assert.ok(page.html.includes('<title>Who&amp;When and others</title>'), 'the title bar text is escaped once');
  assert.equal(body('# Who&When **and** `others`\n\nText.\n\n## 1 Introduction ##\n\n### 1.1 Scope\n'), '<h1>Who&amp;When <strong>and</strong> <code>others</code></h1>\n<p>Text.</p>\n<h2>1 Introduction</h2>\n<h3>1.1 Scope</h3>');
  assert.equal(renderDocument('no heading here', options).title, null);
});

test('a page with no level-one heading is titled Untitled', () => {
  assert.ok(renderDocument('Just text.', options).html.includes('<title>Untitled</title>'));
});

test('lines of one paragraph join; a blank line separates paragraphs; three dashes are a rule', () => {
  assert.equal(body('first line\nsecond line\n\n---\n\nafter'), '<p>first line\nsecond line</p>\n<hr>\n<p>after</p>');
});

test('Windows line endings and a trailing newline change nothing', () => {
  assert.equal(body('# T\r\n\r\na\r\nb\r\n'), body('# T\n\na\nb\n'));
  assert.equal(body('# T\n\na\nb'), body('# T\n\na\nb\n'));
});

test('a pipe table renders a head and its rows, right and centre alignment included, and a pipe inside a code span stays in its cell', () => {
  assert.equal(
    body('| Task | Correct | Share |\n| --- | ---: | :---: |\n| `a\\|b` | 18 of 20 | 90% |\n| **x** | 1 | 5% |\n'),
    [
      '<table>',
      '<thead>',
      '<tr><th>Task</th><th style="text-align:right">Correct</th><th style="text-align:center">Share</th></tr>',
      '</thead>',
      '<tbody>',
      '<tr><td><code>a|b</code></td><td style="text-align:right">18 of 20</td><td style="text-align:center">90%</td></tr>',
      '<tr><td><strong>x</strong></td><td style="text-align:right">1</td><td style="text-align:center">5%</td></tr>',
      '</tbody>',
      '</table>',
    ].join('\n'),
  );
});

test('a table ends at the first line without a pipe, and a line with a pipe but no delimiter row after it is a paragraph', () => {
  assert.equal(body('| a | b |\n| --- | --- |\n| 1 | 2 |\nparagraph\nnext'), '<table>\n<thead>\n<tr><th>a</th><th>b</th></tr>\n</thead>\n<tbody>\n<tr><td>1</td><td>2</td></tr>\n</tbody>\n</table>\n<p>paragraph\nnext</p>');
  assert.equal(body('a | b\nc'), '<p>a | b\nc</p>');
});

test('a fenced block keeps its text as text: markup inside it is not read, a tag is escaped, and its language is a class', () => {
  assert.equal(
    body('```\n<script>alert(1)</script>\n**not strong**\n| a | b |\n```\nafter'),
    '<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;\n**not strong**\n| a | b |\n</code></pre>\n<p>after</p>',
  );
  assert.ok(body('```ts\nx\n```').includes('<pre><code class="language-ts">x\n</code></pre>'));
  // The language is the first word of the fence's line, escaped: it cannot end its attribute and open another.
  assert.ok(body('```x" onmouseover="1\ny\n```').includes('<code class="language-x&quot;">'));
});

test('a fence that never closes keeps the rest of the document as its text', () => {
  assert.equal(body('a\n\n```\n# not a heading'), '<p>a</p>\n<pre><code># not a heading\n</code></pre>');
});

test('lists render ordered and unordered, with a nested list inside an item, and a blank line between items does not end the list', () => {
  assert.equal(
    body('- one\n- two\n  - nested **a**\n  - nested b\n- three\n\n1. first\n2. second\n'),
    '<ul>\n<li>one</li>\n<li>two\n<ul>\n<li>nested <strong>a</strong></li>\n<li>nested b</li>\n</ul></li>\n<li>three</li>\n</ul>\n<ol>\n<li>first</li>\n<li>second</li>\n</ol>',
  );
  assert.equal(body('- a\n\n- b'), '<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
  assert.equal(body('3. c\n4. d'), '<ol start="3">\n<li>c</li>\n<li>d</li>\n</ol>');
});

test('a quotation renders the blocks inside it', () => {
  assert.equal(
    body('> quoted **text**\n> \n> - a\n> - b\n\nafter'),
    '<blockquote><p>quoted <strong>text</strong></p>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul></blockquote>\n<p>after</p>',
  );
});

// ---- inline ------------------------------------------------------------------

test('inline: code, strong with emphasis inside, emphasis, a link with escaped parentheses and a title, an autolink, a mail box, a backslash escape', () => {
  assert.equal(
    body('Code `a < b & c`, **strong *nested***, _em_, [link](https://x.example/p_\\(q\\) "T"), <https://arxiv.org/abs/1>, <me@example.org>, \\* literal.'),
    '<p>Code <code>a &lt; b &amp; c</code>, <strong>strong <em>nested</em></strong>, <em>em</em>, <a href="https://x.example/p_(q)">link</a>, <a href="https://arxiv.org/abs/1">https://arxiv.org/abs/1</a>, <a href="mailto:me@example.org">me@example.org</a>, * literal.</p>',
  );
});

test('an underscore inside a word, a star beside a space and a bracket with no destination are text', () => {
  assert.equal(
    body('snake_case_word, a * b, [bracket] (not a link), [another][ref]'),
    '<p>snake_case_word, a * b, [bracket] (not a link), [another][ref]</p>',
  );
});

test('emphasis runs pair the way Markdown pairs them: nesting, three delimiters, a run that opens and closes, and one nothing closes', () => {
  assert.equal(
    body('**a *b* c** and *d **e** f* and ***g*** and **h *i***.'),
    '<p><strong>a <em>b</em> c</strong> and <em>d <strong>e</strong> f</em> and <em><strong>g</strong></em> and <strong>h <em>i</em></strong>.</p>',
  );
  // Three after two: two close the strong and the third is text.
  assert.equal(body('**foo***'), '<p><strong>foo</strong>*</p>');
  // A strong closed by one star: that one pairs as an emphasis and the other stays as text; the last star has nothing to close.
  assert.equal(body('**foo* and *bar'), '<p>*<em>foo</em> and *bar</p>');
  // A star inside a code span is no delimiter.
  assert.equal(body('**a `*` b**'), '<p><strong>a <code>*</code> b</strong></p>');
});

test('a destination the page may not point at is text, not a link: a script scheme by bracket or by autolink', () => {
  assert.equal(body('[no](javascript:alert(1)) <javascript:alert(1)> [yes](../honest-numbers.md)'), '<p>[no] &lt;javascript:alert(1)&gt; <a href="../honest-numbers.md">yes</a></p>');
  // Parentheses balance inside a destination; the one that closes nothing ends it.
  assert.equal(body('[a](https://x.example/f(1)) and [b](https://x.example/g)'), '<p><a href="https://x.example/f(1)">a</a> and <a href="https://x.example/g">b</a></p>');
});

test('text that looks like markup is escaped: a tag, a closing tag, an entity', () => {
  assert.equal(
    body('A <tag attr="x"> & an &#60; entity\n</details>'),
    '<p>A &lt;tag attr="x"&gt; &amp; an &amp;#60; entity\n&lt;/details&gt;</p>',
  );
});

test("an image's URL goes through the resolver as written, and what comes back is escaped as an attribute", () => {
  const seen: string[] = [];
  const resolve: ImageResolver = (url) => {
    seen.push(url);
    return `file:///C:/docs/report/${url}`;
  };
  assert.equal(body('![The *report*](../shot.png "a title")', resolve), '<figure>\n<img src="file:///C:/docs/report/../shot.png" alt="The report">\n</figure>');
  assert.deepEqual(seen, ['../shot.png']);
  assert.equal(body('![x](a.png)', () => 'x" onerror="y'), '<figure>\n<img src="x&quot; onerror&#61;&quot;y" alt="x">\n</figure>');
});

test('an image alone is a figure, and an italic paragraph after it is its caption, so the page never cuts between them', () => {
  assert.equal(
    body('![A report](shot.png)\n\n_Figure 1. The report, with its **pass rate**._\n\nText after.'),
    '<figure>\n<img src="shot.png" alt="A report">\n<figcaption>Figure 1. The report, with its <strong>pass rate</strong>.</figcaption>\n</figure>\n<p>Text after.</p>',
  );
  // An italic line that continues into another line is a paragraph, not a caption; and an image beside text is a paragraph.
  assert.equal(body('![A](a.png)\n\n_Figure 1_\nruns on.\n'), '<figure>\n<img src="a.png" alt="A">\n</figure>\n<p><em>Figure 1</em>\nruns on.</p>');
  assert.equal(body('See ![A](a.png) here.'), '<p>See <img src="a.png" alt="A"> here.</p>');
});

// ---- the page ----------------------------------------------------------------

test('the page is standalone: no script, no external asset, its own A4 print stylesheet, and it refuses to fetch anything', () => {
  const html = renderDocument('# T\n\n![x](y.png)', { resolveImage: () => 'file:///y.png' }).html;
  assert.ok(html.startsWith('<!DOCTYPE html>\n<html lang="en-GB">'));
  assert.doesNotMatch(html, /<script|<link|<iframe|@import|url\(\s*['"]?https?:/i);
  // The single quotes of the policy are escaped in the attribute, as every quote is.
  assert.match(html, /default-src &#39;none&#39;; img-src file:/);
  assert.match(html, /@page \{ size: A4;/);
  assert.match(html, /break-inside: avoid/);
});

test('whatever goes in, the only markup on the page is the markup the renderer made', async () => {
  const markup = fc.oneof(
    fc.string(),
    fc
      .tuple(
        fc.string({ maxLength: 10 }),
        fc.constantFrom('<script>', '</style>', '<img src=x onerror=alert(1)>', '" onmouseover="', '**', '__', '`', '![', '](', '<javascript:', '\\"', '|---'),
        fc.string({ maxLength: 10 }),
      )
      .map(([a, p, b]) => `${a}${p}${b}`),
  );
  // Every tag the renderer writes, with every attribute it writes; the
  // attribute values hold no quote of their own, so each pair is well formed.
  const OWN_TAG =
    /<\/?(?:h[1-6]|p|ul|ol|li|table|thead|tbody|tr|th|td|pre|code|blockquote|img|a|hr|em|strong|figure|figcaption)(?: (?:src|alt|href|class)="[^<>]*"| start="\d+"| style="text-align:(?:left|center|right)")*>/g;
  await fc.assert(
    fc.property(markup, (text) => {
      const rest = body(text).replace(OWN_TAG, '');
      assert.doesNotMatch(rest, /[<>]/, `source: ${JSON.stringify(text)}`);
    }),
  );
});
