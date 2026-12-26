import { escapeAttribute, escapeText } from './escape.ts';

/**
 * A Markdown document rendered as one standalone page (ticket 17). The written
 * report's source is Markdown under `docs/report/`, and this is what turns it
 * into the HTML that headless Edge prints to PDF, so the export needs no
 * dependency and no network.
 *
 * It is a pure function and covers the subset the report is written in:
 * headings, paragraphs, pipe tables, lists one level deep, fenced code,
 * quotations, rules, and inline code, strong, emphasis, links, autolinks and
 * images. Nothing else is interpreted, and there is no way to write raw HTML:
 * a tag in the source is text on the page, as Model and tool text is in the
 * Diagnosis report. The page carries its own print stylesheet, loads nothing,
 * and runs nothing.
 */

/** What an image's URL, as written in the Markdown, becomes in the page. The caller resolves a relative path and refuses what it will not load. */
export type ImageResolver = (url: string) => string;

export interface DocumentOptions {
  readonly resolveImage: ImageResolver;
}

/** The page, and the text of its first level-one heading for the browser's title bar; `null` when there is none. */
export interface DocumentPage {
  readonly title: string | null;
  readonly html: string;
}

/** Renders a Markdown document as a complete HTML page. */
export function renderDocument(markdown: string, options: DocumentOptions): DocumentPage {
  const source = markdown.replace(/\r\n?/g, '\n');
  const title = /^ {0,3}#\s+(.+?)\s*#*\s*$/m.exec(source);
  const heading = title === null ? null : plainText(inline(title[1], options));
  return {
    title: heading,
    html: [
      '<!DOCTYPE html>',
      '<html lang="en-GB">',
      '<head>',
      '<meta charset="utf-8">',
      // Nothing on this page is fetched and nothing is executable.
      `<meta http-equiv="Content-Security-Policy"${attr('content', "default-src 'none'; img-src file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")}>`,
      `<title>${escapeText(heading ?? 'Untitled')}</title>`,
      '<style>',
      STYLE,
      '</style>',
      '</head>',
      '<body>',
      renderLines(source.split('\n'), options),
      '</body>',
      '</html>',
      '',
    ].join('\n'),
  };
}

// ---- blocks ------------------------------------------------------------------

type Align = 'left' | 'center' | 'right';

/** One list item as written: its first line without the marker, then the lines that belong to it with the marker's width removed. */
type ItemBody = readonly string[];

const FENCE = /^ {0,3}(`{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
const ROW_SPLIT = /(?<!\\)\|/;
const DELIMITER_CELL = /^:?-+:?$/;

/** Renders consecutive lines as the blocks they are. */
function renderLines(lines: readonly string[], options: DocumentOptions): string {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !closesFence(lines[index], fence[1].length)) {
        body.push(lines[index]);
        index += 1;
      }
      // A fence that never closes keeps the rest of the document as its text.
      index += 1;
      const language = fence[2].trim().split(/\s+/)[0];
      const klass = language === undefined || language === '' ? '' : ` class="language-${escapeAttribute(language)}"`;
      out.push(`<pre><code${klass}>${escapeText(body.join('\n'))}\n</code></pre>`);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2], options)}</h${level}>`);
      index += 1;
      continue;
    }
    if (RULE.test(line)) {
      out.push('<hr>');
      index += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index])) {
        body.push(lines[index].replace(/^ {0,3}> ?/, ''));
        index += 1;
      }
      out.push(`<blockquote>${renderLines(body, options)}</blockquote>`);
      continue;
    }
    if (isTableStart(lines, index)) {
      const head = splitRow(lines[index]);
      const align = splitRow(lines[index + 1]).map(alignOf);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && !startsBlock(lines, index) && lines[index].trim() !== '') {
        rows.push(splitRow(lines[index]));
        index += 1;
      }
      // Left is the default: only centre and right are written out.
      const cell = (text: string, at: number, tag: 'th' | 'td'): string => {
        const to = align[at];
        const style = to === 'center' || to === 'right' ? ` style="text-align:${to}"` : '';
        return `<${tag}${style}>${inline(text, options)}</${tag}>`;
      };
      out.push(
        [
          '<table>',
          '<thead>',
          `<tr>${head.map((text, at) => cell(text, at, 'th')).join('')}</tr>`,
          '</thead>',
          '<tbody>',
          ...rows.map((row) => `<tr>${row.map((text, at) => cell(text, at, 'td')).join('')}</tr>`),
          '</tbody>',
          '</table>',
        ].join('\n'),
      );
      continue;
    }
    const item = ITEM.exec(line);
    if (item !== null) {
      const ordered = isOrdered(item[1]);
      const start = ordered ? Number(item[1].slice(0, -1)) : 1;
      const items: ItemBody[] = [];
      // Items of one kind, in a row; a blank line between two of them does not end the list.
      while (index < lines.length) {
        if (lines[index].trim() === '' && index + 1 < lines.length && sameKind(lines[index + 1], ordered)) {
          index += 1;
          continue;
        }
        const marker = ITEM.exec(lines[index]);
        if (marker === null || isOrdered(marker[1]) !== ordered) break;
        const width = marker[1].length + marker[2].length;
        const body: string[] = [marker[3]];
        index += 1;
        while (index < lines.length) {
          const next = lines[index];
          if (next.trim() === '') {
            const after = lines[index + 1];
            if (after !== undefined && indentedAtLeast(after, width)) {
              body.push('');
              index += 1;
              continue;
            }
            break;
          }
          if (!indentedAtLeast(next, width)) break;
          body.push(next.slice(width));
          index += 1;
        }
        items.push(body);
      }
      const tag = ordered ? 'ol' : 'ul';
      const startAttribute = ordered && start !== 1 ? ` start="${start}"` : '';
      out.push(
        `<${tag}${startAttribute}>\n${items.map((body) => `<li>${tight(renderLines(body, options))}</li>`).join('\n')}\n</${tag}>`,
      );
      continue;
    }
    const body: string[] = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() !== '' && !startsBlock(lines, index)) {
      body.push(lines[index]);
      index += 1;
    }
    const figure = figureAt(lines, index, body, options);
    if (figure !== null) {
      out.push(figure.html);
      index = figure.next;
      continue;
    }
    out.push(`<p>${inline(body.join('\n'), options)}</p>`);
  }
  return out.join('\n');
}

/** An italic line on its own, as a caption is written: `_Figure 1. …_`. */
const CAPTION = /^_(?!_)(.+)(?<!_)_$/;

/**
 * A paragraph that is one image, and the italic paragraph after it if there is
 * one, as its caption: a figure, which the page never cuts across. Null for
 * any other paragraph.
 */
function figureAt(lines: readonly string[], next: number, body: readonly string[], options: DocumentOptions): { html: string; next: number } | null {
  if (body.length !== 1) return null;
  const image = inline(body[0].trim(), options);
  if (!/^<img [^>]*>$/.test(image)) return null;
  let after = next;
  while (after < lines.length && lines[after].trim() === '') after += 1;
  const caption = after < lines.length ? CAPTION.exec(lines[after].trim()) : null;
  const standsAlone = caption !== null && (after + 1 >= lines.length || lines[after + 1].trim() === '' || startsBlock(lines, after + 1));
  if (!standsAlone || caption === null) return { html: `<figure>\n${image}\n</figure>`, next };
  return {
    html: `<figure>\n${image}\n<figcaption>${inline(caption[1], options)}</figcaption>\n</figure>`,
    next: after + 1,
  };
}

/** A fence closes on a line of backticks alone, at least as long as the one that opened it. */
function closesFence(line: string, opened: number): boolean {
  const trimmed = line.trim();
  return /^`+$/.test(trimmed) && trimmed.length >= opened;
}

function isOrdered(marker: string): boolean {
  return marker.charCodeAt(0) >= 48 && marker.charCodeAt(0) <= 57;
}

function indentedAtLeast(line: string, width: number): boolean {
  return /^ +\S/.test(line) && line.length - line.trimStart().length >= width;
}

function sameKind(line: string, ordered: boolean): boolean {
  const marker = ITEM.exec(line);
  return marker !== null && isOrdered(marker[1]) === ordered;
}

function alignOf(cell: string): Align | null {
  const text = cell.trim();
  if (!DELIMITER_CELL.test(text)) return null;
  const left = text.startsWith(':');
  const right = text.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return left ? 'left' : null;
}

/** Splits a table row on the pipes that separate cells; `\|` is a pipe inside a cell. */
function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  return text.split(ROW_SPLIT).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/** Whether the line at `index` opens a block rather than continuing the one before it. */
function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    ITEM.test(line) ||
    isTableStart(lines, index)
  );
}

function isTableStart(lines: readonly string[], index: number): boolean {
  if (!lines[index].includes('|') || index + 1 >= lines.length) return false;
  const cells = splitRow(lines[index + 1]);
  return cells.length > 1 && cells.every((cell) => DELIMITER_CELL.test(cell.trim()));
}

/** A paragraph inside a list item holds its text alone: the list stays tight whether the item is that paragraph alone or it opens with one. */
function tight(html: string): string {
  return html.replace(/^<p>([\s\S]*?)<\/p>\n/, '$1\n').replace(/^<p>([\s\S]*?)<\/p>$/, '$1');
}

function attr(name: string, value: string): string {
  return ` ${name}="${escapeAttribute(value)}"`;
}

// ---- inline ------------------------------------------------------------------

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const AUTOLINK = /^<([a-z][a-z0-9+.-]*:[^\s<>]*|[^\s<>@]+@[^\s<>]+[a-z])>/i;

/** A link may name a web address, a mail box or a relative target; any other scheme stays text, so nothing on the page can be made to run. */
function allowedLink(destination: string): boolean {
  const scheme = SCHEME.exec(destination);
  return scheme === null || /^(https?|mailto)$/i.test(scheme[1]);
}
const ESCAPABLE = new Set('\\`*_{}[]()#+-.!<>=|~'.split(''));
const WHITESPACE = /\s/;

/** Renders inline markup. Everything that is not markup is escaped as text. */
function inline(text: string, options: DocumentOptions): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    const next = text[at + 1];
    if (char === '\\' && next !== undefined && ESCAPABLE.has(next)) {
      out += escapeText(next);
      at += 2;
      continue;
    }
    if (char === '`') {
      const span = codeSpan(text, at);
      if (span !== null) {
        out += `<code>${escapeText(span.text)}</code>`;
        at = span.end;
        continue;
      }
    }
    if (char === '!' && next === '[') {
      const link = linkAt(text, at + 1, options);
      if (link !== null) {
        out += `<img${attr('src', options.resolveImage(link.destination))}${attr('alt', plainText(link.label))}>`;
        at = link.end;
        continue;
      }
    }
    if (char === '[') {
      const link = linkAt(text, at, options);
      if (link !== null) {
        out += allowedLink(link.destination) ? `<a${attr('href', link.destination)}>${link.label}</a>` : `[${link.label}]`;
        at = link.end;
        continue;
      }
    }
    if (char === '<') {
      const auto = AUTOLINK.exec(text.slice(at));
      if (auto !== null && allowedLink(auto[1])) {
        const target = auto[1];
        const url = target.includes('@') && !target.includes(':') ? `mailto:${target}` : target;
        out += `<a${attr('href', url)}>${escapeText(target)}</a>`;
        at += auto[0].length;
        continue;
      }
    }
    if (char === '*' || char === '_') {
      const emphasis = findEmphasis(text, at);
      if (emphasis !== null) {
        const { opener, body, closer, leftover, shared } = emphasis;
        // The delimiters of the closing run that closed runs inside this one belong to the inner text.
        const inner = text.slice(at + opener, body) + char.repeat(shared);
        out += wrap(inline(inner, options), opener) + escapeText(char.repeat(leftover));
        at = closer + opener + leftover;
        continue;
      }
    }
    out += escapeText(char);
    at += 1;
  }
  return out;
}

/** An emphasis the run at `at` opens: how many delimiters it has, where its text ends, where the delimiters that close it begin, how many of the closing run follow them, and how many of that run closed runs opened inside it. */
interface Emphasis {
  readonly opener: number;
  readonly body: number;
  readonly closer: number;
  readonly leftover: number;
  readonly shared: number;
}

/**
 * Finds what the `*` or `_` run at `at` closes, the way runs are paired in
 * Markdown: a run opens only beside text, `_` only at a word's edge, a run
 * closes the nearest run still open, and each run may do both. A backslash
 * escapes what follows it, and a code span holds no delimiters. Null when
 * nothing closes it, and the run is then text.
 */
function findEmphasis(source: string, at: number): Emphasis | null {
  const char = source[at];
  let length = 0;
  while (source[at + length] === char) length += 1;
  const open: number[] = [];
  if (canOpen(source, at, length)) open.push(length);
  let cursor = at + length;
  while (cursor < source.length && open.length > 0) {
    if (source[cursor] === '\\') {
      cursor += 2;
      continue;
    }
    if (source[cursor] === '`') {
      const span = codeSpan(source, cursor);
      if (span !== null) {
        cursor = span.end;
        continue;
      }
    }
    if (source[cursor] !== char) {
      cursor += 1;
      continue;
    }
    let runLength = 0;
    while (source[cursor + runLength] === char) runLength += 1;
    const runStart = cursor;
    let remaining = runLength;
    // What this run has closed so far besides the run that started the search.
    let shared = 0;
    if (canClose(source, cursor, runLength)) {
      while (remaining > 0 && open.length > 0) {
        const top = open.length - 1;
        const used = Math.min(remaining, open[top] ?? 0);
        open[top] = (open[top] ?? 0) - used;
        remaining -= used;
        if (open[top] === 0) open.pop();
        if (open.length > 0) shared += used;
      }
      if (open.length === 0) {
        // Of this run: `shared` delimiters closed runs opened inside this one, `length` close this one, and the rest is text after it.
        return { opener: length, body: runStart, closer: runStart + shared, leftover: remaining, shared };
      }
    }
    if (canOpen(source, cursor, runLength)) open.push(runLength);
    cursor = runStart + runLength;
  }
  return null;
}

/** Whether the run of `length` delimiters at `at` can open emphasis: beside text on its right, and for `_` not also closing. */
function canOpen(text: string, at: number, length: number): boolean {
  const { left, right, beforePunct } = flanking(text, at, length);
  return left && (text[at] === '*' || !right || beforePunct);
}

/** Whether the run can close emphasis: beside text on its left, and for `_` not also opening. */
function canClose(text: string, at: number, length: number): boolean {
  const { left, right, afterPunct } = flanking(text, at, length);
  return right && (text[at] === '*' || !left || afterPunct);
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/** On which sides of the run there is text, as opposed to a space, an end, or punctuation. */
function flanking(text: string, at: number, length: number): { left: boolean; right: boolean; beforePunct: boolean; afterPunct: boolean } {
  const before = text[at - 1];
  const after = text[at + length];
  const beforeSpace = before === undefined || WHITESPACE.test(before);
  const afterSpace = after === undefined || WHITESPACE.test(after);
  const beforePunct = before !== undefined && PUNCTUATION.test(before);
  const afterPunct = after !== undefined && PUNCTUATION.test(after);
  return {
    left: !afterSpace && (!afterPunct || beforeSpace || beforePunct),
    right: !beforeSpace && (!beforePunct || afterSpace || afterPunct),
    beforePunct,
    afterPunct,
  };
}

/** Wraps text in what `count` delimiters make: a strong for each two, and an emphasis outermost for an odd one. */
function wrap(text: string, count: number): string {
  let out = text;
  let remaining = count;
  while (remaining >= 2) {
    out = `<strong>${out}</strong>`;
    remaining -= 2;
  }
  return remaining === 1 ? `<em>${out}</em>` : out;
}

/** A code span: a run of backticks, its text, and a run of the same length. Null when this backtick opens none. */
function codeSpan(text: string, at: number): { text: string; end: number } | null {
  let run = 0;
  while (text[at + run] === '`') run += 1;
  const closing = '`'.repeat(run);
  const end = text.indexOf(closing, at + run);
  return end === -1 ? null : { text: text.slice(at + run, end), end: end + run };
}

/** A link or an image: `[label](destination "title")`. The label is rendered inline and already escaped; the destination is as written, with its escaped parentheses restored. */
function linkAt(text: string, at: number, options: DocumentOptions): { label: string; destination: string; end: number } | null {
  let depth = 0;
  let close = -1;
  for (let cursor = at; cursor < text.length; cursor += 1) {
    if (text[cursor] === '\\') cursor += 1;
    else if (text[cursor] === '[') depth += 1;
    else if (text[cursor] === ']') {
      depth -= 1;
      if (depth === 0) {
        close = cursor;
        break;
      }
    }
  }
  if (close === -1 || text[close + 1] !== '(') return null;
  let cursor = close + 2;
  let destination = '';
  if (text[cursor] === '<') {
    const end = text.indexOf('>', cursor);
    if (end === -1) return null;
    destination = text.slice(cursor + 1, end);
    cursor = end + 1;
  } else {
    // To the first parenthesis that closes nothing: a backslash escapes the character after it, and a pair of parentheses is balanced inside the destination.
    let depth = 0;
    while (cursor < text.length && !WHITESPACE.test(text[cursor])) {
      const current = text[cursor];
      if (current === '\\' && cursor + 1 < text.length) {
        destination += current + (text[cursor + 1] ?? '');
        cursor += 2;
        continue;
      }
      if (current === ')') {
        if (depth === 0) break;
        depth -= 1;
      } else if (current === '(') depth += 1;
      destination += current;
      cursor += 1;
    }
    if (depth !== 0) return null;
  }
  while (cursor < text.length && WHITESPACE.test(text[cursor])) cursor += 1;
  if (text[cursor] === '"' || text[cursor] === "'") {
    const end = text.indexOf(text[cursor], cursor + 1);
    if (end === -1) return null;
    cursor = end + 1;
  }
  if (text[cursor] !== ')') return null;
  return {
    label: inline(text.slice(at + 1, close), options),
    destination: destination.replace(/\\([()])/g, '$1'),
    end: cursor + 1,
  };
}

/** The text of inline markup with its tags removed: what a reader would read aloud. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// ---- the page ----------------------------------------------------------------

/** A4, serif text, sans headings; a table, a listing or a figure is never cut across pages. */
const STYLE = `
@page { size: A4; margin: 18mm 17mm 20mm 17mm; }
html { font-size: 10.5pt; }
body { margin: 0; color: #111; line-height: 1.42; font-family: Georgia, "Times New Roman", serif; }
h1, h2, h3, h4 { font-family: "Segoe UI", system-ui, sans-serif; line-height: 1.25; break-after: avoid; page-break-after: avoid; }
h1 { margin: 0 0 8pt; font-size: 19pt; }
h2 { margin: 16pt 0 6pt; font-size: 13.5pt; border-bottom: 1px solid #ccc; padding-bottom: 2pt; }
h3 { margin: 13pt 0 4pt; font-size: 11.5pt; }
h4 { margin: 11pt 0 3pt; font-size: 10.5pt; }
p { margin: 0 0 7pt; orphans: 2; widows: 2; }
ul, ol { margin: 0 0 7pt; padding-left: 17pt; }
li { margin: 0 0 2pt; break-inside: avoid; page-break-inside: avoid; }
li:last-child { break-before: avoid; page-break-before: avoid; }
table { width: 100%; margin: 7pt 0 10pt; border-collapse: collapse; font-size: 9pt; break-inside: avoid; page-break-inside: avoid; }
th, td { border: 1px solid #bbb; padding: 3pt 5pt; vertical-align: top; text-align: left; }
th { background: #f1f1f1; }
pre { margin: 6pt 0 9pt; padding: 5pt 6pt; border: 1px solid #ddd; background: #f6f6f6; font-size: 8.5pt; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; break-inside: avoid; page-break-inside: avoid; }
code { font-family: Consolas, "Courier New", monospace; font-size: 0.9em; }
blockquote { margin: 7pt 0 8pt; padding: 1pt 0 1pt 9pt; border-left: 3px solid #bbb; color: #222; break-inside: avoid; page-break-inside: avoid; }
blockquote p:last-child { margin-bottom: 0; }
img { display: block; max-width: 100%; height: auto; margin: 6pt auto; break-inside: avoid; page-break-inside: avoid; }
figure { margin: 8pt 0 10pt; break-inside: avoid; page-break-inside: avoid; }
figure img { max-height: 185mm; margin: 0 auto; }
figcaption { margin-top: 5pt; font-size: 9.5pt; font-style: italic; line-height: 1.35; }
a { color: #0645ad; text-decoration: none; }
hr { margin: 11pt 0; border: 0; border-top: 1px solid #ccc; }
@media screen { body { max-width: 172mm; margin: 12mm auto; } }
`;
