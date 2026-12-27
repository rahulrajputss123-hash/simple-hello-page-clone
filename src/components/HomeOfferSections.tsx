import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, Gamepad2, Smartphone, type LucideIcon } from "lucide-react";
import { OfferCard } from "@/components/OfferCard";
import { SectionHeading } from "@/components/SectionHeading";
import { Skeleton } from "@/components/ui/skeleton";
import { getFeaturedFeed } from "@/lib/offers.functions";
import type { FeaturedFeedResult } from "@/lib/offers/feed-cache.server";

type FeedOffer = FeaturedFeedResult["offers"][number];

/** ~2.3 cards visible: two full cards, a gap each, and a peek of the third. */
const CARD_WIDTH = "w-[calc((100%-1.5rem)/2.3)] shrink-0 snap-start";

/**
 * Home "Games" and "Apps" carousels.
 *
 * They read the `sections` field of the SAME query as the Featured Offers block (["featured-feed",
 * "home"]), so Home still makes one getFeaturedFeed request: no extra server call and no extra
 * claims query. The lists come from the cached per-country snapshot.
 */
export function HomeOfferSections() {
  const fetchFeed = useServerFn(getFeaturedFeed);
  const { data, isFetching } = useQuery({
    queryKey: ["featured-feed", "home"],
    queryFn: () => fetchFeed({ data: { scope: "home" } }),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const sections = data?.sections;
  // Restored-from-device data has no `sections` until the refetch lands: show skeletons meanwhile.
  const loading = !sections && isFetching;
  if (!sections && !loading) return null; // error or an older server response: render nothing

  return (
    <>
      <OfferCarousel
        id="home-games"
        title="Games"
        icon={Gamepad2}
        iconSrc="/icons/icon-games.webp"
        filter="Games"
        offers={sections?.games}
        loading={loading}
      />
      <OfferCarousel
        id="home-apps"
        title="Apps"
        icon={Smartphone}
        iconSrc="/icons/icon-apps.webp"
        filter="Apps"
        offers={sections?.apps}
        loading={loading}
      />
    </>
  );
}

function OfferCarousel({
  id,
  title,
  icon,
  iconSrc,
  filter,
  offers,
  loading,
}: {
  id: string;
  title: string;
  icon: LucideIcon;
  iconSrc?: string;
  filter: "Games" | "Apps";
  offers: FeedOffer[] | undefined;
  loading: boolean;
}) {
  if (!loading && (!offers || offers.length === 0)) return null;
  const viewAllLinkProps = { to: "/offers" as never, search: { filter } as never };

  return (
    <section id={id} className="rise-in" data-testid={id}>
      <SectionHeading
        variant="ribbon"
        icon={icon}
        {...(iconSrc ? { iconSrc } : {})}
        title={title}
        action={
          <Link
            {...viewAllLinkProps}
            data-testid={`${id}-view-all`}
            className="flex items-center gap-1 text-xs font-semibold text-primary transition-colors hover:text-primary-soft"
          >
            View all
            <ArrowRight className="size-3.5" />
          </Link>
        }
      />
      <ul
        className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid={`${id}-list`}
      >
        {loading || !offers
          ? [0, 1, 2].map((i) => (
              <li key={i} className={CARD_WIDTH} data-testid={`${id}-skeleton`}>
                <Skeleton className="aspect-[3/4] w-full rounded-[1.25rem]" />
              </li>
            ))
          : (
            <>
              {offers.map((offer) => (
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
                  is_casino={offer.is_casino === true}
                  className={CARD_WIDTH}
                  flat
                />
              ))}
              <li className={CARD_WIDTH}>
                <Link
                  {...viewAllLinkProps}
                  data-testid={`${id}-view-all-card`}
                  className="surface-card grid h-full min-h-[10rem] place-items-center gap-1 p-3 text-center text-sm font-semibold text-primary shadow-soft transition-transform active:scale-[0.98]"
                >
                  <span className="grid place-items-center gap-2">
                    <span className="grid size-10 place-items-center rounded-full bg-primary/10">
                      <ArrowRight className="size-5" />
                    </span>
                    View all {title}
                  </span>
                </Link>
              </li>
            </>
          )}
      </ul>
    </section>
  );
}
