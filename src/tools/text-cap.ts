/**
 * The two caps of the contracts: text shown to the Model from a workspace tool
 * (section 6) and captured child output (section 7). A cap keeps the head, a
 * line naming how many characters were dropped, and the tail; characters are
 * UTF-16 code units.
 */
export function capForModel(text: string): string {
  return capText(text, 4000, 3000, 1000);
}

/** One captured stdout or stderr stream, capped per contracts section 7. */
export function capChildOutput(text: string): string {
  return capText(text, 16000, 12000, 4000);
}

/**
 * `text` unchanged while it fits in `head + tail` characters; otherwise the
 * first `head`, a `[truncated N characters]` line naming the `N` characters
 * dropped, then the last `tail`.
 */
function capText(text: string, total: number, head: number, tail: number): string {
  if (text.length <= total) return text;
  return `${text.slice(0, head)}\n[truncated ${text.length - total} characters]\n${text.slice(text.length - tail)}`;
}
