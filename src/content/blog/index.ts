import type { BlogPost } from "./types";

export type { BlogPost, BlogFaq, BlogSection, BlogBlock } from "./types";

/**
 * Every file in ./posts that default-exports a BlogPost is a post. Adding a post = adding a file.
 * (Vite resolves this at build time, so it works in the server render and in the browser.)
 */
const modules = import.meta.glob<{ default: BlogPost }>("./posts/*.ts", { eager: true });

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isValid(post: BlogPost | undefined): post is BlogPost {
  return Boolean(post && SLUG_RE.test(post.slug) && post.title && post.description);
}

/** All posts, newest first (ties broken by title). */
export function getAllPosts(): BlogPost[] {
  const seen = new Set<string>();
  const posts: BlogPost[] = [];
  for (const mod of Object.values(modules)) {
    const post = mod.default;
    if (!isValid(post) || seen.has(post.slug)) continue;
    seen.add(post.slug);
    posts.push(post);
  }
  return posts.sort((a, b) =>
    a.publishedAt === b.publishedAt ? a.title.localeCompare(b.title) : a.publishedAt < b.publishedAt ? 1 : -1,
  );
}

export function getPost(slug: string): BlogPost | undefined {
  return getAllPosts().find((p) => p.slug === slug);
}

/**
 * Up to `limit` related posts: the slugs listed in `post.related` first, then posts that share the
 * category or tags (most shared first), then the newest. Never includes the post itself.
 */
export function getRelatedPosts(post: BlogPost, limit = 3, all: BlogPost[] = getAllPosts()): BlogPost[] {
  const others = all.filter((p) => p.slug !== post.slug);
  const pinned = (post.related ?? [])
    .map((slug) => others.find((p) => p.slug === slug))
    .filter((p): p is BlogPost => Boolean(p));
  const score = (p: BlogPost) =>
    (p.category === post.category ? 2 : 0) + p.tags.filter((t) => post.tags.includes(t)).length;
  const rest = others
    .filter((p) => !pinned.includes(p))
    .sort((a, b) => score(b) - score(a));
  return [...pinned, ...rest].slice(0, limit);
}
