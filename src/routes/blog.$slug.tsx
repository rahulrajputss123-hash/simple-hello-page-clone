import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { BlogLayout, SignupCta } from "@/components/blog/BlogLayout";
import { getPost, getRelatedPosts } from "@/content/blog";
import type { BlogPost } from "@/content/blog";
import {
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  jsonLdScript,
  postHead,
} from "@/lib/seo/blog-seo";
import { formatBlogDate } from "@/lib/seo/blog-format";

/** Public and server-rendered. Posts are static content, so the loader is synchronous (no request to a database). */
export const Route = createFileRoute("/blog/$slug")({
  loader: ({ params }): { post: BlogPost } => {
    const post = getPost(params.slug);
    if (!post) throw notFound();
    return { post };
  },
  head: ({ loaderData }) => (loaderData ? postHead(loaderData.post) : { meta: [{ title: "Post not found | CashGPT Blog" }, { name: "robots", content: "noindex" }] }),
  component: BlogPostPage,
  notFoundComponent: PostNotFound,
});

function PostNotFound() {
  return (
    <BlogLayout>
      <h1 className="text-2xl font-bold">Post not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">This article does not exist or has moved.</p>
      <Link to="/blog" className="mt-4 inline-block text-sm font-semibold text-primary underline">
        Back to the blog
      </Link>
    </BlogLayout>
  );
}

function BlogPostPage() {
  const { post } = Route.useLoaderData();
  const related = getRelatedPosts(post, 3);

  return (
    <BlogLayout>
      <article>
        <nav aria-label="Breadcrumb" className="text-xs text-muted-foreground">
          <Link to="/" className="hover:underline">Home</Link>
          {" / "}
          <Link to="/blog" className="hover:underline">Blog</Link>
        </nav>

        <header className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">{post.category}</p>
          <h1 className="mt-1 text-2xl font-bold leading-tight sm:text-4xl">{post.title}</h1>
          <p className="mt-3 text-xs text-muted-foreground sm:text-sm">
            By <span rel="author">{post.author.name}</span>
            {post.author.role ? `, ${post.author.role}` : ""} · Published{" "}
            <time dateTime={post.publishedAt}>{formatBlogDate(post.publishedAt)}</time> · Updated{" "}
            <time dateTime={post.updatedAt}>{formatBlogDate(post.updatedAt)}</time>
          </p>
        </header>

        <p className="mt-5 text-base leading-relaxed sm:text-lg">{post.intro}</p>

        {post.sections.map((section) => (
          <section key={section.heading} className="mt-7">
            <h2 className="text-xl font-bold leading-snug sm:text-2xl">{section.heading}</h2>
            {section.paragraphs.map((p, i) => (
              <p key={i} className="mt-3 leading-relaxed text-foreground/90">
                {p}
              </p>
            ))}
            {section.bullets && (
              <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed text-foreground/90">
                {section.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <SignupCta className="mt-8" />

        <section className="mt-9" aria-labelledby="faq-heading">
          <h2 id="faq-heading" className="text-xl font-bold sm:text-2xl">
            Frequently asked questions
          </h2>
          <dl className="mt-3 space-y-4">
            {post.faq.map((item) => (
              <div key={item.question} className="rounded-xl border border-border p-4">
                <dt className="font-semibold">{item.question}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{item.answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      </article>

      {related.length > 0 && (
        <section className="mt-9" aria-labelledby="related-heading">
          <h2 id="related-heading" className="text-xl font-bold sm:text-2xl">
            Related posts
          </h2>
          <ul className="mt-3 space-y-3">
            {related.map((r) => (
              <li key={r.slug} className="rounded-xl border border-border p-4">
                <Link to="/blog/$slug" params={{ slug: r.slug }} className="font-semibold hover:underline">
                  {r.title}
                </Link>
                <p className="mt-1 text-sm text-muted-foreground">{r.description}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(articleJsonLd(post)) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(faqJsonLd(post)) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(breadcrumbJsonLd(post)) }} />
    </BlogLayout>
  );
}
