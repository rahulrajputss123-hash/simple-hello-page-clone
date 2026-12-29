import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Light, fast shell for the public blog: no auth, no data fetching, no bottom nav.
 * The "Sign up free" button goes to the landing page, which has the inline signup form.
 */
export function BlogLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/95">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-2.5">
          <Link to="/" aria-label="CashGPT home" className="shrink-0">
            <img
              src="/logo-horizontal-light.webp"
              alt="CashGPT"
              width={150}
              height={36}
              className="h-8 w-auto select-none"
              draggable={false}
            />
          </Link>
          <nav aria-label="Blog" className="flex items-center gap-2 text-sm font-semibold">
            <Link to="/blog" className="rounded-lg px-3 py-2 text-muted-foreground hover:text-foreground">
              Blog
            </Link>
            <Link to="/" className={cn(buttonVariants({ variant: "jade", size: "sm" }))}>
              Sign up free
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:py-10">{children}</main>
      <footer className="border-t border-border/70 bg-background-alt px-4 py-8 text-center text-xs text-muted-foreground">
        <nav className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2" aria-label="Footer">
          <Link to="/" className="hover:text-foreground">Home</Link>
          <Link to="/blog" className="hover:text-foreground">Blog</Link>
          <Link to="/legal/privacy" className="hover:text-foreground">Privacy</Link>
          <Link to="/legal/terms" className="hover:text-foreground">Terms</Link>
        </nav>
        <p className="mt-4">© {new Date().getFullYear()} CashGPT. All rights reserved.</p>
      </footer>
    </div>
  );
}

export function SignupCta({ title = "Ready to start earning rewards?", className }: { title?: string; className?: string }) {
  return (
    <section
      aria-label="Sign up"
      className={cn("rounded-2xl border border-border bg-background-alt p-5 text-center sm:p-6", className)}
    >
      <h2 className="text-lg font-bold sm:text-xl">{title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Join CashGPT for free and complete surveys, offers and quests available in your country.
      </p>
      <Link to="/" className={cn(buttonVariants({ variant: "jade", size: "lg" }), "mt-4 w-full sm:w-auto")}>
        Sign up free
      </Link>
    </section>
  );
}
