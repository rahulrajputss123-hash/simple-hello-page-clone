/**
 * Turn network-provided text (offer descriptions, steps) into plain text.
 * Provider feeds often contain HTML tags and entities (`<p>`, `&amp;`, `&#39;`). We never render
 * that as HTML: tags are removed, entities decoded, and React escapes whatever is left.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", cent: "¢", rarr: "→", larr: "←",
};

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function stripTags(input: string): string {
  return (
    input
      // drop whole script/style blocks including their content
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "")
      // block-level boundaries become line breaks
      .replace(/<\s*br\s*\/?\s*>/gi, "\n")
      .replace(/<\/\s*(p|div|li|h[1-6]|tr|ul|ol)\s*>/gi, "\n")
      .replace(/<\s*(ul|ol|p|div)\b[^>]*>/gi, "\n")
      .replace(/<\s*li\b[^>]*>/gi, "• ")
      // every other tag (and comments)
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?[a-z][^>]*>/gi, "")
  );
}

/** Returns plain text; empty string for null/undefined/non-strings. */
export function toPlainText(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  let text = value;
  // Two passes: handles entity-encoded HTML (`&lt;p&gt;`) that only becomes a tag after decoding.
  for (let i = 0; i < 2; i++) {
    text = decodeEntities(stripTags(text));
  }
  // Anything still shaped like a tag after decoding is removed (it is only ever shown as text anyway).
  text = stripTags(text);
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
