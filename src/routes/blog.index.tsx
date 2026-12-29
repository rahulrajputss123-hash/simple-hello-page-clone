import { Link, createFileRoute } from "@tanstack/react-router";
import { BlogLayout } from "@/components/blog/BlogLayout";
import { getAllPosts } from "@/content/blog";
import { BLOG_DESCRIPTION, blogIndexHead, jsonLdScript, postPath } from "@/lib/seo/blog-seo";
import { formatBlogDate } from "@/lib/seo/blog-format";
import { SITE_URL, absoluteUrl } from "@/lib/seo/site";

/** Public and server-rendered: no login, no client-side data fetching. */
export const Route = createFileRoute("/blog/")({
  head: () => blogIndexHead(),
  component: BlogIndexPage,
});

function BlogIndexPage() {
  const posts = getAllPosts();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: "CashGPT Blog",
    url: absoluteUrl("/blog"),
    description: BLOG_DESCRIPTION,
    publisher: { "@type": "Organization", name: "CashGPT", url: SITE_URL },
    blogPost: posts.map((p) => ({
      "@type": "BlogPosting",
      headline: p.title,
      url: absoluteUrl(postPath(p.slug)),
      datePublished: p.publishedAt,
      dateModified: p.updatedAt,
    })),
  };

  return (
    <BlogLayout>
      <h1 className="text-2xl font-bold leading-tight sm:text-3xl">CashGPT Blog</h1>
      <p className="mt-2 text-sm text-muted-foreground sm:text-base">{BLOG_DESCRIPTION}</p>

      <ul className="mt-6 space-y-4">
        {posts.map((post) => (
          <li key={post.slug}>
            <article className="rounded-2xl border border-border bg-background p-4 sm:p-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-primary">{post.category}</p>
              <h2 className="mt-1 text-lg font-bold leading-snug sm:text-xl">
                <Link to="/blog/$slug" params={{ slug: post.slug }} className="hover:underline">
                  {post.title}
                </Link>
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">{post.intro}</p>
              <p className="mt-3 text-xs text-muted-foreground">
                By {post.author.name} ·{" "}
                <time dateTime={post.publishedAt}>{formatBlogDate(post.publishedAt)}</time>
              </p>
            </article>
          </li>
        ))}
      </ul>

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }} />
    </BlogLayout>
  );
}
