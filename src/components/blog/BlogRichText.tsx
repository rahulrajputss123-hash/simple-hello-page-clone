import { Link } from "@tanstack/react-router";
import type { BlogBlock, BlogSection } from "@/content/blog";
import { parseInlineLinks } from "@/lib/seo/blog-format";

/**
 * Renders plain post text with [label](href) links as real <a>/<Link> elements.
 * No HTML is ever parsed from content: everything else is rendered as escaped text.
 */
export function InlineText({ text }: { text: string }) {
  return (
    <>
      {parseInlineLinks(text).map((seg, i) => {
        if (!seg.href) return <span key={i}>{seg.text}</span>;
        const cls = "font-semibold text-primary underline underline-offset-2 hover:text-primary/80";
        if (seg.href.startsWith("/")) {
          return (
            <Link key={i} to={seg.href as "/"} className={cls}>
              {seg.text}
            </Link>
          );
        }
        return (
          <a key={i} href={seg.href} target="_blank" rel="noopener noreferrer" className={cls}>
            {seg.text}
          </a>
        );
      })}
    </>
  );
}

function Block({ block }: { block: BlogBlock }) {
  switch (block.type) {
    case "p":
      return (
        <p className="mt-3 leading-relaxed text-foreground/90">
          <InlineText text={block.text} />
        </p>
      );
    case "ul":
      return (
        <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed text-foreground/90">
          {block.items.map((item, i) => (
            <li key={i}>
              <InlineText text={item} />
            </li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol className="mt-3 list-decimal space-y-2 pl-5 leading-relaxed text-foreground/90">
          {block.items.map((item, i) => (
            <li key={i}>
              <InlineText text={item} />
            </li>
          ))}
        </ol>
      );
    case "table":
      return (
        <div className="mt-3 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
            {block.caption && <caption className="sr-only">{block.caption}</caption>}
            <thead className="bg-background-alt">
              <tr>
                {block.headers.map((h) => (
                  <th key={h} scope="col" className="border-b border-border px-3 py-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-b border-border last:border-b-0">
                  {row.map((cell, c) => (
                    <td key={c} className="px-3 py-2 align-top text-foreground/90">
                      <InlineText text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Heading + body of one section: `blocks` in order when set, otherwise paragraphs then bullets. */
export function SectionView({ section }: { section: BlogSection }) {
  const blocks: BlogBlock[] =
    section.blocks ??
    [
      ...section.paragraphs.map((text): BlogBlock => ({ type: "p", text })),
      ...(section.bullets ? [{ type: "ul", items: section.bullets } as BlogBlock] : []),
    ];
  return (
    <section className="mt-7">
      <h2 className="text-xl font-bold leading-snug sm:text-2xl">{section.heading}</h2>
      {blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </section>
  );
}
