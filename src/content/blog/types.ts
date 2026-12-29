/**
 * A blog post. To add a post, create a new file in `src/content/blog/posts/` that
 * `export default`s a BlogPost. It is picked up automatically (blog index, post page,
 * related posts, sitemap): no registry to edit.
 */
/**
 * Ordered content of a section (use it when the order of paragraphs, lists and tables matters).
 * All text is plain text. Inline links are written as [link text](/blog/slug) or [text](https://...).
 */
export type BlogBlock =
  | { type: "p"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][]; caption?: string };

export type BlogSection = {
  /** Rendered as an <h2>. */
  heading: string;
  /** Plain-text paragraphs (no HTML). Used when `blocks` is not set. */
  paragraphs: string[];
  /** Optional bullet list shown after the paragraphs. Used when `blocks` is not set. */
  bullets?: string[];
  /** When set, the section is rendered from these blocks, in this order (paragraphs/bullets are ignored). */
  blocks?: BlogBlock[];
};

export type BlogFaq = { question: string; answer: string };

export type BlogPost = {
  /** URL slug: lowercase letters, numbers and dashes. Final URL: /blog/<slug>. */
  slug: string;
  /** The single <h1> (and the Article headline). */
  title: string;
  /** Optional <title> / Open Graph title, used exactly as written. Defaults to "<title> | CashGPT Blog". */
  metaTitle?: string;
  /** Unique meta description, 120 to 160 characters. */
  description: string;
  /** ISO date, YYYY-MM-DD. */
  publishedAt: string;
  /** ISO date, YYYY-MM-DD. Update it whenever you change the post. */
  updatedAt: string;
  author: { name: string; role?: string };
  /** Used for related posts and the label above the title. */
  category: string;
  tags: string[];
  /** Opening paragraph shown under the title and used on the blog index. */
  intro: string;
  /** Optional further opening paragraphs, shown right after `intro`. */
  introExtra?: string[];
  sections: BlogSection[];
  faq: BlogFaq[];
  /** Optional last section, shown after the FAQ (for example a closing call to action). */
  closing?: BlogSection;
  /** Optional slugs to show first under "Related posts". */
  related?: string[];
  /** Optional absolute image URL for Open Graph / Article schema. Defaults to the CashGPT logo. */
  image?: string;
};
