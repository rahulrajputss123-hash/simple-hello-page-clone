import { Link, useLocation } from "@tanstack/react-router";
import { Bell, Coins, Headset } from "lucide-react";

import { useAuth } from "@/lib/auth";
import { useCountUp } from "@/hooks/useCountUp";
import { formatMoney } from "@/lib/coinquest";
import { avatarById } from "@/lib/onboarding/premium";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { BottomNav } from "./BottomNav";
import { RoleSwitcher } from "./marketplace/RoleSwitcher";
import { useRole } from "@/lib/marketplace/role";
import { QuestTracking } from "./QuestTracking";

export function BrandMark({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-grid place-items-center overflow-hidden rounded-2xl bg-jade-gradient shadow-lift ${className || "size-10"}`}
    >
      <img
        src="/icon-128.webp"
        alt="CashGPT"
        className="h-full w-full object-cover"
        loading="eager"
        decoding="async"
      />
    </span>
  );
}

/**
 * Horizontal wordmark lockup. Pass variant="light" for light surfaces (cream/white),
 * variant="dark" for dark/jade surfaces, or omit (default "auto") to swap via `prefers-color-scheme`.
 */
export function BrandLogo({
  variant = "auto",
  className = "",
}: {
  variant?: "light" | "dark" | "auto";
  className?: string;
}) {
  if (variant === "light") {
    return (
      <img
        src="/logo-horizontal-light.webp"
        alt="CashGPT — Earn · Complete · Cashout"
        className={`h-auto w-auto select-none ${className}`}
        draggable={false}
        decoding="async"
      />
    );
  }
  if (variant === "dark") {
    return (
      <img
        src="/logo-horizontal-dark.webp"
        alt="CashGPT — Earn · Complete · Cashout"
        className={`h-auto w-auto select-none ${className}`}
        draggable={false}
        decoding="async"
      />
    );
  }
  return (
    <picture className={`inline-block ${className}`}>
      <source srcSet="/logo-horizontal-dark.webp" media="(prefers-color-scheme: dark)" />
      <img
        src="/logo-horizontal-light.webp"
        alt="CashGPT — Earn · Complete · Cashout"
        className="h-auto w-auto select-none"
        draggable={false}
        decoding="async"
      />
    </picture>
  );
}

export function AppHeader({ subtitle, home = false }: { subtitle?: string; home?: boolean }) {
  const { session, profile } = useAuth();
  const location = useLocation();
  // Marketplace: all /advertiser/* routes show Campaign Balance pill instead of wallet pill.
  // Only the Home header shows the role switcher chip.
  const { role, overview } = useRole();
  const isAdvertiserRoute = location.pathname.startsWith("/advertiser");
  const showCampaignBalance = isAdvertiserRoute;

  // Unread count: refetch on window focus and every 90 s while the tab is visible only.
  // AppShell remounts on every page, so mount alone must not refetch (refetchOnMount: false);
  // the first load still fetches because there is no cached data yet.
  const unread = useQuery({
    queryKey: ["notifications-unread", session?.user.id],
    enabled: Boolean(session),
    queryFn: async () => {
      const { count } = await supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("is_read", false);
      return count ?? 0;
    },
    staleTime: 90_000,
    refetchOnMount: false,
    refetchOnWindowFocus: true,
    refetchInterval: 90_000,
    refetchIntervalInBackground: false,
  });

  // The user's own actions (offer submit/proof, withdrawal request, quest/task credit, ...) are
  // mutations whose server side may insert a notification. Refresh the badge after any successful
  // mutation instead of polling faster. Observes the shared mutation cache; no action code changed.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!session) return;
    return queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success") {
        void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
      }
    });
  }, [queryClient, session]);

  const firstName = (profile?.name ?? "").trim().split(/\s+/)[0] || "there";
  void subtitle;

  const available = Number(profile?.wallet_balance ?? 0) - Number(profile?.held_balance ?? 0);
  // Display-only count-up, once per page load so it doesn't replay on every route change.
  const shownAvailable = useCountUp(available, { onceKey: "header-balance" });

  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-background/97 md:bg-background/85 md:backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-lg items-center justify-between gap-2 px-4 py-3 sm:gap-3">
        <Link
          to="/profile"
          aria-label="Open profile and settings"
          className="flex min-w-0 flex-1 items-center gap-2"
        >
          {/* The user's chosen avatar, inside the existing profile link. Uses the
              same avatarById helper as the profile screen, which falls back to
              the first avatar option when avatar_url is null. */}
          <span
            aria-hidden
            data-testid="app-header-avatar"
            className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-card shadow-soft ring-1 ring-border"
          >
            <img
              src={avatarById(profile?.avatar_url).imageUrl}
              alt=""
              className="size-full object-cover"
              loading="eager"
              decoding="async"
            />
          </span>
          <span className="block min-w-0 leading-tight">
            <span className="block text-xs text-muted-foreground">Hello</span>
            <span className="block truncate font-display text-lg leading-tight">{firstName}</span>
          </span>
        </Link>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {home && (
            <Link
              to="/support"
              aria-label="Help & Support"
              data-testid="home-support-icon"
              className="grid size-9 place-items-center rounded-full border border-border bg-card shadow-soft sm:size-10"
            >
              <Headset className="size-4 text-primary" />
            </Link>
          )}
          <Link
            to="/notifications"
            aria-label="Notifications"
            className="relative grid size-9 place-items-center rounded-full border border-border bg-card shadow-soft sm:size-10"
          >
            <Bell className="size-4 text-primary" />
            {(unread.data ?? 0) > 0 && (
              <span className="absolute -right-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">
                {unread.data}
              </span>
            )}
          </Link>
          {showCampaignBalance ? (
            <Link
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              to={"/advertiser/funds" as any}
              aria-label="Campaign balance"
              data-testid="campaign-balance-pill"
              className="flex shrink-0 flex-col rounded-full bg-jade-gradient px-3 py-1.5 text-primary-foreground shadow-lift"
            >
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase leading-none tracking-wide opacity-80">
                Campaign Balance
              </span>
              <span className="text-amount whitespace-nowrap text-sm leading-none">
                {formatMoney(overview?.account?.spendable ?? 0)}
              </span>
            </Link>
          ) : (
            <Link
              id="tour-wallet-balance"
              to="/wallet"
              aria-label="Open wallet"
              className="flex shrink-0 items-center rounded-full bg-gold-gradient px-3 py-2 text-gold-foreground shadow-gold"
            >
              <span className="text-amount whitespace-nowrap text-sm">
                {formatMoney(shownAvailable)}
              </span>
            </Link>
          )}
        </div>
      </div>
      {home && (
        <div className="mx-auto w-full max-w-lg px-4 py-2">
          <RoleSwitcher />
        </div>
      )}
    </header>
  );
}

export function AppShell({
  children,
  subtitle,
  hideNav = false,
  home = false,
  bgClass = "",
  mainClass = "",
}: {
  children: React.ReactNode;
  subtitle?: string;
  hideNav?: boolean;
  /** Home screen header: role switcher chip + support icon. */
  home?: boolean;
  /**
   * Optional per-screen background treatment on the shell root (e.g. the Home
   * hero wash). Purely decorative — layout and spacing are unchanged.
   */
  bgClass?: string;
  /** Optional per-screen entrance class on <main> (e.g. a page fade-in). */
  mainClass?: string;
}) {
  return (
    <div className={`min-h-screen bg-background pb-24 ${bgClass}`}>
      <QuestTracking />
      <AppHeader {...(subtitle ? { subtitle } : {})} home={home} />
      <main className={`mx-auto w-full max-w-lg px-4 py-4 ${mainClass}`}>{children}</main>
      {!hideNav && <BottomNav />}
    </div>
  );
}
