import { createFileRoute } from "@tanstack/react-router";
import { buildSitemapXml } from "@/lib/seo/sitemap";

/**
 * /sitemap.xml: every public page plus every blog post (generated from src/content/blog/posts,
 * so a new post file appears here automatically). Referenced from /robots.txt.
 */
export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () =>
        new Response(buildSitemapXml(), {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400",
          },
        }),
    },
  },
});
