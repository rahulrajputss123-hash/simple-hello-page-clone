import { getAllPosts } from "@/content/blog";
import { SITE_URL } from "./site";

export type SitemapEntry = { path: string; lastmod?: string; changefreq?: string; priority?: number };

/** Public, indexable pages that are not blog posts. */
export const STATIC_PUBLIC_PAGES: SitemapEntry[] = [
  { path: "/", changefreq: "weekly", priority: 1.0 },
  { path: "/blog", changefreq: "weekly", priority: 0.8 },
  { path: "/app", changefreq: "monthly", priority: 0.6 },
  { path: "/legal/privacy", changefreq: "yearly", priority: 0.3 },
  { path: "/legal/terms", changefreq: "yearly", priority: 0.3 },
  { path: "/legal/withdrawal-policy", changefreq: "yearly", priority: 0.3 },
  { path: "/legal/referral-terms", changefreq: "yearly", priority: 0.3 },
];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** All public pages plus every blog post (lastmod = the post's updatedAt). */
export function sitemapEntries(): SitemapEntry[] {
  const posts = getAllPosts();
  // The blog index changes whenever a post is added or updated.
  const newest = posts.reduce((max, p) => (p.updatedAt > max ? p.updatedAt : max), "");
  const statics = STATIC_PUBLIC_PAGES.map((e) => (e.path === "/blog" && newest ? { ...e, lastmod: newest } : e));
  const postEntries: SitemapEntry[] = posts.map((p) => ({
    path: `/blog/${p.slug}`,
    lastmod: p.updatedAt,
    changefreq: "monthly",
    priority: 0.7,
  }));
  return [...statics, ...postEntries];
}

export function buildSitemapXml(entries: SitemapEntry[] = sitemapEntries()): string {
  const urls = entries
    .map((e) => {
      const parts = [`<loc>${escapeXml(`${SITE_URL}${e.path}`)}</loc>`];
      if (e.lastmod) parts.push(`<lastmod>${escapeXml(e.lastmod)}</lastmod>`);
      if (e.changefreq) parts.push(`<changefreq>${e.changefreq}</changefreq>`);
      if (e.priority !== undefined) parts.push(`<priority>${e.priority.toFixed(1)}</priority>`);
      return `  <url>\n    ${parts.join("\n    ")}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
