/**
 * The two escapers of contracts section 21: all Model and tool text is escaped
 * for its context before it reaches the page. They are distinct on purpose —
 * a text node and an attribute value are escaped by different rules — and
 * every piece of untrusted text in the HTML report goes through exactly one
 * of them, never through neither and never through string interpolation alone.
 */

/** The characters that end a text node or open markup: the only ones a text node must escape. */
const TEXT_RULE: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
]);

/**
 * Beyond the text-node set: a quote ends a quoted value, and a backtick or an
 * equals sign would let text break out of a value written without quotes.
 * The page writes every attribute double-quoted; these hold even if one is not.
 */
const ATTRIBUTE_RULE: ReadonlyMap<string, string> = new Map([
  ...TEXT_RULE,
  ['"', '&quot;'],
  ["'", '&#39;'],
  ['`', '&#96;'],
  ['=', '&#61;'],
]);

/** Escapes text for an HTML text node: element content, including `<pre>`, `<code>` and `<title>`. */
export function escapeText(text: string): string {
  return escapeWith(text, TEXT_RULE);
}

/** Escapes text for an HTML attribute value. */
export function escapeAttribute(text: string): string {
  return escapeWith(text, ATTRIBUTE_RULE);
}

/** Replaces every character the rule names with its entity; everything else passes through. */
function escapeWith(text: string, rule: ReadonlyMap<string, string>): string {
  return text.replace(/[&<>"'`=]/g, (char) => rule.get(char) ?? char);
}
