/**
 * A blog post. To add a post, create a new file in `src/content/blog/posts/` that
 * `export default`s a BlogPost. It is picked up automatically (blog index, post page,
 * related posts, sitemap): no registry to edit.
 */
export type BlogSection = {
  /** Rendered as an <h2>. */
  heading: string;
  /** Plain-text paragraphs (no HTML). */
  paragraphs: string[];
  /** Optional bullet list shown after the paragraphs. */
  bullets?: string[];
};

export type BlogFaq = { question: string; answer: string };

export type BlogPost = {
  /** URL slug: lowercase letters, numbers and dashes. Final URL: /blog/<slug>. */
  slug: string;
  /** Unique page title and the single <h1>. Keep it under ~60 characters if you can. */
  title: string;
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
  sections: BlogSection[];
  faq: BlogFaq[];
  /** Optional slugs to show first under "Related posts". */
  related?: string[];
  /** Optional absolute image URL for Open Graph / Article schema. Defaults to the CashGPT logo. */
  image?: string;
};
