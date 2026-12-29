import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { getAllPosts, getPost, getRelatedPosts } from "@/content/blog";
import type { BlogPost } from "@/content/blog";
import {
  articleJsonLd,
  blogIndexHead,
  breadcrumbJsonLd,
  faqJsonLd,
  jsonLdScript,
  postDocumentTitle,
  postHead,
} from "@/lib/seo/blog-seo";
import { formatBlogDate } from "@/lib/seo/blog-format";
import { buildSitemapXml, sitemapEntries } from "@/lib/seo/sitemap";

const posts = getAllPosts();

describe("blog content", () => {
  it("loads every file in content/blog/posts", () => {
    const files = readdirSync("src/content/blog/posts").filter((f) => f.endsWith(".ts"));
    expect(posts.length).toBe(files.length);
    expect(posts.length).toBeGreaterThanOrEqual(3);
  });

  it("slugs, titles and descriptions are unique and well formed", () => {
    const unique = (values: string[]) => new Set(values).size === values.length;
    expect(unique(posts.map((p) => p.slug))).toBe(true);
    expect(unique(posts.map((p) => p.title))).toBe(true);
    expect(unique(posts.map((p) => p.description))).toBe(true);
    for (const p of posts) {
      expect(p.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(p.description.length).toBeGreaterThanOrEqual(100);
      expect(p.description.length).toBeLessThanOrEqual(170);
      expect(p.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.updatedAt >= p.publishedAt).toBe(true);
      expect(p.author.name).toBeTruthy();
      expect(p.faq.length).toBeGreaterThanOrEqual(3);
      expect(p.sections.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("is sorted newest first and getPost finds posts", () => {
    for (let i = 1; i < posts.length; i++) expect(posts[i - 1]!.publishedAt >= posts[i]!.publishedAt).toBe(true);
    expect(getPost(posts[0]!.slug)?.title).toBe(posts[0]!.title);
    expect(getPost("does-not-exist")).toBeUndefined();
  });

  it("related posts: never itself, pinned first, at most the limit, all exist", () => {
    for (const p of posts) {
      for (const slug of p.related ?? []) expect(getPost(slug)).toBeDefined();
      const related = getRelatedPosts(p, 3);
      expect(related.length).toBeGreaterThan(0);
      expect(related.length).toBeLessThanOrEqual(3);
      expect(related.find((r) => r.slug === p.slug)).toBeUndefined();
      const pinned = (p.related ?? []).filter((s) => s !== p.slug);
      expect(related.slice(0, pinned.length).map((r) => r.slug)).toEqual(pinned.slice(0, 3));
    }
  });

  it("falls back to shared category/tags when nothing is pinned", () => {
    const mk = (slug: string, category: string, tags: string[]): BlogPost => ({
      slug, title: slug, description: slug, publishedAt: "2026-01-01", updatedAt: "2026-01-01",
      author: { name: "A" }, category, tags, intro: "", sections: [], faq: [],
    });
    const a = mk("a", "X", ["t1", "t2"]);
    const all = [a, mk("b", "Y", []), mk("c", "X", ["t1"]), mk("d", "Z", ["t1", "t2"])];
    expect(getRelatedPosts(a, 2, all).map((p) => p.slug)).toEqual(["c", "d"]);
  });
});

describe("SEO output", () => {
  const p = posts[0]!;

  it("post head has unique title, description, canonical and Open Graph tags", () => {
    const head = postHead(p);
    const meta = (key: string) => head.meta.find((m) => m["name"] === key || m["property"] === key);
    expect(head.meta.find((m) => "title" in m)?.["title"]).toBe(postDocumentTitle(p));
    expect(meta("description")?.["content"]).toBe(p.description);
    expect(head.links).toEqual([{ rel: "canonical", href: `https://cashgpt.in/blog/${p.slug}` }]);
    expect(meta("og:type")?.["content"]).toBe("article");
    expect(meta("og:url")?.["content"]).toBe(`https://cashgpt.in/blog/${p.slug}`);
    expect(meta("og:title")?.["content"]).toBe(postDocumentTitle(p));
    expect(meta("og:image")?.["content"]).toMatch(/^https:\/\/cashgpt\.in\//);
    expect(meta("article:published_time")?.["content"]).toBe(p.publishedAt);
    expect(meta("article:modified_time")?.["content"]).toBe(p.updatedAt);
    const titles = posts.map((x) => postDocumentTitle(x));
    expect(new Set(titles).size).toBe(titles.length);
    expect(blogIndexHead().links[0]?.href).toBe("https://cashgpt.in/blog");
  });

  it("Article, FAQ and breadcrumb structured data", () => {
    const a = articleJsonLd(p);
    expect(a["@type"]).toBe("Article");
    expect(a.headline).toBe(p.title);
    expect(a.datePublished).toBe(p.publishedAt);
    expect(a.dateModified).toBe(p.updatedAt);
    expect(a.mainEntityOfPage["@id"]).toBe(`https://cashgpt.in/blog/${p.slug}`);
    expect(faqJsonLd(p).mainEntity).toHaveLength(p.faq.length);
    expect(breadcrumbJsonLd(p).itemListElement).toHaveLength(3);
  });

  it("JSON-LD cannot close its script tag", () => {
    const out = jsonLdScript({ text: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("<");
    expect(JSON.parse(out).text).toContain("</script>");
  });

  it("formats dates the same everywhere", () => {
    expect(formatBlogDate("2026-12-28")).toBe("December 28, 2026");
    expect(formatBlogDate("2026-01-05")).toBe("January 5, 2026");
  });
});

describe("sitemap + robots", () => {
  it("lists all public pages and every post with lastmod", () => {
    const xml = buildSitemapXml();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    for (const path of ["/", "/blog", "/legal/privacy", "/legal/terms", "/legal/withdrawal-policy", "/legal/referral-terms"]) {
      expect(xml).toContain(`<loc>https://cashgpt.in${path === "/" ? "" : path}${path === "/" ? "/" : ""}</loc>`);
    }
    for (const post of posts) {
      expect(xml).toContain(`<loc>https://cashgpt.in/blog/${post.slug}</loc>`);
      expect(xml).toContain(`<lastmod>${post.updatedAt}</lastmod>`);
    }
    expect(sitemapEntries().some((e) => e.path.startsWith("/auth") || e.path.startsWith("/admin"))).toBe(false);
  });

  it("escapes XML special characters", () => {
    const xml = buildSitemapXml([{ path: "/a?x=1&y=2" }]);
    expect(xml).toContain("/a?x=1&amp;y=2");
  });

  it("robots.txt references the sitemap", () => {
    expect(readFileSync("public/robots.txt", "utf8")).toContain("Sitemap: https://cashgpt.in/sitemap.xml");
  });
});

describe("routes and landing footer", () => {
  const index = readFileSync("src/routes/blog.index.tsx", "utf8");
  const post = readFileSync("src/routes/blog.$slug.tsx", "utf8");
  const sitemap = readFileSync("src/routes/sitemap[.]xml.ts", "utf8");

  it("blog routes are public (not under _authenticated) and have exactly one h1", () => {
    expect(index).toContain('createFileRoute("/blog/")');
    expect(post).toContain('createFileRoute("/blog/$slug")');
    expect(sitemap).toContain('createFileRoute("/sitemap.xml")');
    expect(index.match(/<h1\b/g)?.length).toBe(1);
    // the post page renders exactly one h1 in BlogPostPage (the not-found view has its own)
    const postBody = post.slice(post.indexOf("function BlogPostPage"));
    expect(postBody.match(/<h1\b/g)?.length).toBe(1);
    expect(post).not.toContain("requireSupabaseAuth");
    expect(index + post).not.toContain("useAuth");
  });

  it("post page has author, dates, FAQ, related posts, signup and structured data", () => {
    for (const needle of ["post.author.name", "post.publishedAt", "post.updatedAt", "post.faq", "getRelatedPosts", "SignupCta", "articleJsonLd", "faqJsonLd"]) {
      expect(post).toContain(needle);
    }
  });

  it("landing footer links to /blog", () => {
    const landing = readFileSync("src/components/landing/WebLanding.tsx", "utf8");
    expect(landing).toMatch(/<Link to="\/blog"[^>]*>\s*Blog\s*<\/Link>/);
  });
});
