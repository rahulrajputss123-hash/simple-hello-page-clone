import type { BlogPost } from "@/content/blog";
import { stripInlineLinks } from "./blog-format";
import { DEFAULT_OG_IMAGE, SITE_NAME, SITE_URL, absoluteUrl } from "./site";

export const BLOG_TITLE = "CashGPT Blog: Guides on Surveys, Offers and Online Rewards";
export const BLOG_DESCRIPTION =
  "Practical guides on paid surveys, app offers, quests and staying safe with rewards apps. Written by the CashGPT team.";

export function postPath(slug: string): string {
  return `/blog/${slug}`;
}

/** Page <title>: the post's own metaTitle if it has one, otherwise the title plus the site name. */
export function postDocumentTitle(post: BlogPost): string {
  return post.metaTitle?.trim() || `${post.title} | ${SITE_NAME} Blog`;
}

/** Serialises JSON-LD for an inline <script>. "<" is escaped so content can never close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function articleJsonLd(post: BlogPost) {
  const url = absoluteUrl(postPath(post.slug));
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    headline: post.title,
    description: post.description,
    image: [post.image ?? DEFAULT_OG_IMAGE],
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    author: { "@type": "Organization", name: post.author.name, url: SITE_URL },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: SITE_URL,
      logo: { "@type": "ImageObject", url: `${SITE_URL}/icon-512.png` },
    },
    articleSection: post.category,
    keywords: post.tags.join(", "),
    inLanguage: "en",
  };
}

export function faqJsonLd(post: BlogPost) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: post.faq.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: stripInlineLinks(item.answer) },
    })),
  };
}

export function breadcrumbJsonLd(post: BlogPost) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Blog", item: absoluteUrl("/blog") },
      { "@type": "ListItem", position: 3, name: post.title, item: absoluteUrl(postPath(post.slug)) },
    ],
  };
}

type HeadMeta = Record<string, string>;

/** <head> data for a post page: unique title/description, canonical, Open Graph, Twitter. */
export function postHead(post: BlogPost): { meta: HeadMeta[]; links: Array<{ rel: string; href: string }> } {
  const title = postDocumentTitle(post);
  const url = absoluteUrl(postPath(post.slug));
  const image = post.image ?? DEFAULT_OG_IMAGE;
  return {
    meta: [
      { title },
      { name: "description", content: post.description },
      { name: "robots", content: "index,follow,max-image-preview:large" },
      { property: "og:type", content: "article" },
      { property: "og:site_name", content: SITE_NAME },
      { property: "og:title", content: title },
      { property: "og:description", content: post.description },
      { property: "og:url", content: url },
      { property: "og:image", content: image },
      { property: "article:published_time", content: post.publishedAt },
      { property: "article:modified_time", content: post.updatedAt },
      { property: "article:author", content: post.author.name },
      { property: "article:section", content: post.category },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: post.description },
      { name: "twitter:image", content: image },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}

export function blogIndexHead(): { meta: HeadMeta[]; links: Array<{ rel: string; href: string }> } {
  const url = absoluteUrl("/blog");
  return {
    meta: [
      { title: BLOG_TITLE },
      { name: "description", content: BLOG_DESCRIPTION },
      { name: "robots", content: "index,follow" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: SITE_NAME },
      { property: "og:title", content: BLOG_TITLE },
      { property: "og:description", content: BLOG_DESCRIPTION },
      { property: "og:url", content: url },
      { property: "og:image", content: DEFAULT_OG_IMAGE },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: BLOG_TITLE },
      { name: "twitter:description", content: BLOG_DESCRIPTION },
      { name: "twitter:image", content: DEFAULT_OG_IMAGE },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}
