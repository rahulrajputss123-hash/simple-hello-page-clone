const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-12-28" -> "December 28, 2026". Fixed format: identical on the server and in the browser. */
export function formatBlogDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

export type InlineSegment = { text: string; href?: string };

const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Only site-internal paths ("/blog/x", not "//host") and https URLs are allowed as link targets. */
export function isSafeHref(href: string): boolean {
  return (href.startsWith("/") && !href.startsWith("//")) || href.startsWith("https://");
}

/**
 * Splits text with [label](href) links into segments. Anything else (including a link with an
 * unsafe href) stays plain text, so post content can never inject HTML or scripts.
 */
export function parseInlineLinks(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const index = m.index ?? 0;
    if (!isSafeHref(m[2]!)) continue;
    if (index > last) out.push({ text: text.slice(last, index) });
    out.push({ text: m[1]!, href: m[2]! });
    last = index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** The text without link markup, for meta tags and structured data. */
export function stripInlineLinks(text: string): string {
  return parseInlineLinks(text).map((s) => s.text).join("");
}
