import { Gift } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { track } from "@/lib/analytics/track";

import { EmptyState, ErrorState } from "@/components/States";
import { OfferCard } from "@/components/OfferCard";
import { offerMatchesFilter, type OfferFilter } from "@/components/OfferFilterButton";
import { getFeaturedFeed } from "@/lib/offers.functions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import { readPersistedFeed, writePersistedFeed } from "@/lib/offers/feed-persist";
import type { FeaturedFeedResult } from "@/lib/offers/feed-cache.server";

type FeedOffer = FeaturedFeedResult["offers"][number];

const INITIAL_RENDER = 18; // First 6 rows of 3
const LOAD_MORE = 18; // Append 6 more rows each time

// Store visible count per scope in module-level Map for scroll restoration
const visibleCountStore = new Map<string, number>();

/** Scopes whose offer_list_view was already sent this page session. */
const viewedScopes = new Set<string>();

export function FeaturedOffers({
  scope = "home",
  filter,
}: {
  /**
   * "home" = top featured slots (geo + ranked); "all" = full ranked list for the browse page;
   * "games" / "apps" = the complete ranked Games / Apps section ("View all" from the Home carousels).
   */
  scope?: "home" | "all" | "games" | "apps";
  /** Optional category filter (used only on the Offers page). Undefined → no filter. */
  filter?: OfferFilter;
}) {
  const fetchFeed = useServerFn(getFeaturedFeed);
  const queryClient = useQueryClient();
  const userId = useAuth().session?.user.id ?? null;

  const { data, isLoading, isError, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["featured-feed", scope],
    queryFn: () => fetchFeed({ data: { scope } }),
    staleTime: 5 * 60 * 1000, // 5 minutes
    gcTime: 10 * 60 * 1000,
  });

  // Restore the last feed saved on this device for this user (<= 24 h old) as soon as the user id
  // is known. Equivalent to initialData + initialDataUpdatedAt = savedAt: it only fills an empty
  // cache, and the old updatedAt keeps the normal background refetch. (The auth session is null
  // on the first render, so a mount-time initialData would never see the user id.)
  const restoredAt = useRef<number | null>(null);
  useEffect(() => {
    if (!userId) return;
    const key = ["featured-feed", scope];
    if (queryClient.getQueryData(key)) return;
    const saved = readPersistedFeed<FeedOffer>(scope, userId);
    if (!saved) return;
    restoredAt.current = saved.savedAt;
    queryClient.setQueryData(key, { country: saved.country, offers: saved.offers }, { updatedAt: saved.savedAt });
  }, [queryClient, scope, userId]);

  // Persist successful fetches (never the restored copy). Throttled to 1 write / 10 s per scope.
  useEffect(() => {
    if (!data?.offers || !userId) return;
    if (restoredAt.current !== null && dataUpdatedAt === restoredAt.current) return;
    writePersistedFeed(scope, userId, { country: data.country, offers: data.offers });
  }, [data, dataUpdatedAt, scope, userId]);

  useEffect(() => {
    // Once per scope per page session (refetches must not re-fire it).
    if (data?.offers && !viewedScopes.has(scope)) {
      viewedScopes.add(scope);
      track("offer_list_view", {
        scope,
        country: data.country,
        offer_count: data.offers.length,
      });
    }
  }, [data, scope]);

  // Restore or initialize visible count
  const [visibleCount, setVisibleCount] = useState(() => {
    const stored = visibleCountStore.get(scope);
    return stored ?? INITIAL_RENDER;
  });

  // Save visible count when it changes
  useEffect(() => {
    visibleCountStore.set(scope, visibleCount);
  }, [scope, visibleCount]);

  // The sentinel is a STATE (callback ref), not a ref object: it only exists after the data has
  // loaded, which is after mount. The old mount-only effect saw `null`, never attached the
  // observer and the list stayed at the first 18 offers whenever the page opened without cached data.
  const [sentinelEl, setSentinelEl] = useState<HTMLDivElement | null>(null);

  // No "all" prefetch on Home: it fired a second getFeaturedFeed on every app open. The Offers
  // page shows its persisted copy instantly (feed-persist) and refreshes it when opened.

  // Progressive loading with IntersectionObserver. Re-created after every batch so a sentinel that is
  // still on screen (short list, tall screen) immediately loads the next batch.
  useEffect(() => {
    if (!sentinelEl) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => prev + LOAD_MORE);
        }
      },
      { rootMargin: "600px" },
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [sentinelEl, visibleCount]);

  // Use deferred value for filtering to avoid blocking during filter changes
  const deferredFilter = useDeferredValue(filter);

  // Memoize filtered offers
  const offers = useMemo(() => {
    const rawOffers = data?.offers ?? [];
    const result = deferredFilter && deferredFilter !== "All"
      ? rawOffers.filter((o) => offerMatchesFilter(deferredFilter, o))
      : rawOffers;
    return result;
  }, [data?.offers, deferredFilter]);

  // Memoize visible offers
  const visibleOffers = useMemo(() => offers.slice(0, visibleCount), [offers, visibleCount]);

  if (isLoading) {
    return (
      <div className="grid grid-cols-3 gap-3" data-testid="featured-offers-loading">
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
          <Skeleton key={i} className="aspect-[3/4] w-full rounded-[1.25rem]" />
        ))}
      </div>
    );
  }

  if (isError) return <ErrorState onRetry={() => void refetch()} />;

  if (!offers.length) {
    return (
      <EmptyState
        icon={Gift}
        title={
          filter && filter !== "All"
            ? `No ${filter} offers right now`
            : "No offers available right now"
        }
        description="Check back soon — new partner offers land every day."
      />
    );
  }

  return (
    <>
      <ul className="grid grid-cols-3 gap-3" data-testid="featured-offers-list">
        {visibleOffers.map((offer, index) => {
          // Detail screen renders from this cached feed item; no per-card getOfferById prefetch.
          return (
            <OfferCard
              key={offer.id}
              id={offer.id}
              title={offer.title}
              description={offer.description}
              reward_amount={offer.reward_amount}
              image_url={offer.image_url}
              provider_slug={offer.provider_slug}
              tags={offer.tags}
              is_limited_deal={offer.is_limited_deal}
              display_price={offer.display_price}
              display_percent={offer.display_percent}
              claim_status={offer.claim_status}
              isEager={index < 6}
              isPriority={index < 3}
              is_casino={offer.is_casino === true}
            />
          );
        })}
      </ul>

      {/* Sentinel for progressive loading - only render if more offers available */}
      {visibleCount < offers.length && (
        <>
          <div ref={setSentinelEl} className="h-px" aria-hidden="true" />
          {/* Fallback that does not depend on scrolling / IntersectionObserver */}
          <div className="mt-3 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="featured-offers-load-more"
              onClick={() => setVisibleCount((prev) => prev + LOAD_MORE)}
            >
              Load more ({offers.length - visibleCount} left)
            </Button>
          </div>
        </>
      )}
    </>
  );
}
