import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { escapeAttribute, escapeText } from './index.ts';

// The two escapers of contracts section 21: one for a text node, one for an
// attribute value. They are pure, so each is checked on hostile input directly,
// and on arbitrary input for the property that matters: nothing a browser
// could read as markup survives.

// ---- text nodes --------------------------------------------------------------

test('text-node escaping turns a closing tag, a script and an angle-bracket payload into text', () => {
  assert.equal(escapeText('</details>'), '&lt;/details&gt;');
  assert.equal(escapeText('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escapeText('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  // An ampersand first, so nothing can pair up with a later "#x3C;" into a tag.
  assert.equal(escapeText('&#60;script&#62;'), '&amp;#60;script&amp;#62;');
});

test('text-node escaping touches only what a text node needs, so prose stays readable', () => {
  assert.equal(escapeText(`a & b < c > d "q" 's' \`t\` u = v`), `a &amp; b &lt; c &gt; d "q" 's' \`t\` u = v`);
  assert.equal(escapeText(''), '');
  // An error line a tool really prints: quotes and equals are left alone.
  assert.equal(escapeText(`error: "path" = 'x<y' & more`), `error: "path" = 'x&lt;y' &amp; more`);
});

// ---- attribute values --------------------------------------------------------

test('attribute-value escaping turns a quote inside the value into text, so no new attribute can start', () => {
  assert.equal(escapeAttribute('"'), '&quot;');
  assert.equal(escapeAttribute("'"), '&#39;');
  // The classic break-out: the quote closes the value and `onmouseover` begins.
  // The equals sign is escaped too, so even unquoted the value cannot turn
  // into an attribute.
  assert.equal(escapeAttribute('x" onmouseover="alert(1)'), 'x&quot; onmouseover&#61;&quot;alert(1)');
  assert.equal(
    escapeAttribute('x" autofocus onfocus="alert(1)" y="'),
    'x&quot; autofocus onfocus&#61;&quot;alert(1)&quot; y&#61;&quot;',
  );
});

test('attribute-value escaping also neutralises what breaks an unquoted attribute: backtick and equals', () => {
  // In `<td title=` + value + `>` (no quotes), a space ends the value and the
  // next `=` makes an attribute; a backtick did the same in old browsers.
  assert.equal(escapeAttribute('`'), '&#96;');
  assert.equal(escapeAttribute('='), '&#61;');
  assert.equal(escapeAttribute('x`onmouseover=alert(1)'), 'x&#96;onmouseover&#61;alert(1)');
});

test('attribute-value escaping covers &, <, > and everything at once, in hostile order', () => {
  assert.equal(escapeAttribute('&'), '&amp;');
  assert.equal(escapeAttribute('<'), '&lt;');
  assert.equal(escapeAttribute('>'), '&gt;');
  assert.equal(escapeAttribute(''), '');
  const hostile = '&<>"\'`="\'';
  assert.equal(escapeAttribute(hostile), '&amp;&lt;&gt;&quot;&#39;&#96;&#61;&quot;&#39;');
  assert.equal(escapeAttribute('</details><script a="b">'), '&lt;/details&gt;&lt;script a&#61;&quot;b&quot;&gt;');
});

// ---- the property, on arbitrary input ---------------------------------------

/** Every character but the escaper's own: no raw markup, and no `&` that is not starting one of its entities. */
const ONLY_TEXT_ENTITIES = /^(?:[^&<>]|&amp;|&lt;|&gt;)*$/;
const ONLY_ATTRIBUTE_ENTITIES = /^(?:[^&<>"'`=]|&amp;|&lt;|&gt;|&quot;|&#39;|&#96;|&#61;)*$/;

test('whatever goes in, no character a browser reads as markup comes out', async () => {
  const strings = fc.oneof(
    fc.string(),
    fc.array(fc.constantFrom(...'&<>"\'`=/#;'.split('')), { maxLength: 40 }).map((chars) => chars.join('')),
    // Payloads with the grammar of an attack, on either side of noise.
    fc.tuple(fc.string({ maxLength: 12 }), fc.constantFrom('</details>', '<script>', '" onmouseover="', '` onload=', '</pre><!--', '&#60;'), fc.string({ maxLength: 12 })).map(([a, p, b]) => a + p + b),
  );
  // fast-check's assert runs asynchronously: awaited, so the tick below means
  // the property was checked rather than merely started.
  await fc.assert(
    fc.property(strings, (text) => {
      assert.match(escapeText(text), ONLY_TEXT_ENTITIES, `text node: ${JSON.stringify(text)}`);
      assert.match(escapeAttribute(text), ONLY_ATTRIBUTE_ENTITIES, `attribute: ${JSON.stringify(text)}`);
    }),
  );
});

test('what the browser decodes is exactly the text that went in', async () => {
  // The page's own entities, decoded the way a browser decodes them: the
  // round trip shows the escaper alters meaning in no other way.
  const decode = (escaped: string): string =>
    escaped.replace(
      /&(amp|lt|gt|quot|#39|#96|#61);/g,
      (whole, name: string) =>
        ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`', '#61': '=' })[name] ?? whole,
    );
  await fc.assert(
    fc.property(fc.string(), (text) => {
      assert.equal(decode(escapeText(text)), text);
      assert.equal(decode(escapeAttribute(text)), text);
    }),
  );
});
