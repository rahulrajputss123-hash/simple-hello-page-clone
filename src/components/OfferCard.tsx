import { ArrowUpRight, Gift } from "lucide-react";
import { memo, useCallback, useState } from "react";
import { Link } from "@tanstack/react-router";
import { track } from "@/lib/analytics/track";

import { OfferTagRow, type OfferTag } from "@/components/OfferTagRow";
import { formatReward } from "@/lib/format-reward";
import { offerDisplayBadge } from "@/lib/offers/display-badge";
import { providerLogoUrl } from "@/lib/offers/provider-logos";

interface OfferCardProps {
  id: string;
  title: string;
  description: string;
  reward_amount: number;
  image_url: string | null;
  /** Used for the provider-logo fallback when the offer has no image. */
  provider_slug?: string | null;
  tags: OfferTag[] | null;
  is_limited_deal: boolean;
  display_price: string | null;
  display_percent: number | null;
  claim_status?: "started" | "pending" | "approved" | "rejected" | null;
  /** Optional extra warm-up on hover/touch. Route chunk preload is handled by preload="intent". */
  onPrefetch?: () => void;
  isEager?: boolean; // First 6 cards
  isPriority?: boolean; // First 3 cards
  /** Casino / betting offer: shows an "18+" chip. */
  is_casino?: boolean;
  /** Extra classes for the <li> (e.g. fixed width inside a carousel). */
  className?: string;
  /**
   * Carousel mode: no content-visibility / intrinsic height. In a flex row every card is stretched to
   * the tallest one, and the 250px placeholder height of off-screen cards made all cards too tall on
   * narrow screens (blank space between title and price).
   */
  flat?: boolean;
}

/**
 * Memoized offer card with internal image error state.
 * Renders as a Link to prevent re-renders when other cards change.
 */
export const OfferCard = memo(function OfferCard({
  id,
  title,
  description,
  reward_amount,
  image_url,
  provider_slug,
  tags,
  is_limited_deal,
  display_price,
  display_percent,
  claim_status,
  onPrefetch,
  isEager = false,
  isPriority = false,
  is_casino = false,
  className = "",
  flat = false,
}: OfferCardProps) {
  const [broken, setBroken] = useState(false);
  const handleImageError = useCallback(() => setBroken(true), []);
  const [logoBroken, setLogoBroken] = useState(false);
  const handleLogoError = useCallback(() => setLogoBroken(true), []);
  const showImage = Boolean(image_url) && !broken;
  // Images on our Storage are already 360 px WEBP thumbnails (converted server-side), so the URL
  // is used as-is; the old ?width=360&quality=70 had no effect on /object/public/ URLs.
  const imageSrc = image_url;
  const logoSrc = !showImage && !logoBroken ? providerLogoUrl(provider_slug) : null;

  const displayBadge = offerDisplayBadge({ display_price, display_percent });

  // Show status badge if claim exists
  const showStatusBadge = claim_status === "started" || claim_status === "pending";
  const statusText = claim_status === "started" ? "In progress" : "Pending";
  const statusColor =
    claim_status === "started" ? "bg-primary text-primary-foreground" : "bg-amber-500 text-white";

  // Track offer click
  const handleClick = useCallback(() => {
    track("offer_click", {
      offer_id: id,
      title: title.substring(0, 100), // Truncate to avoid large properties
    });
  }, [id, title]);

  return (
    <li
      className={`surface-card group relative flex cursor-pointer flex-col overflow-hidden !p-0 shadow-soft outline-none transition-[transform,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-primary/50 active:scale-[0.98] ${className}`}
      style={flat ? undefined : { contentVisibility: "auto", containIntrinsicSize: "0 250px" }}
      data-testid={`featured-offer-${id}`}
    >
      <Link
        to="/offer/$offerId"
        params={{ offerId: id }}
        preload="intent"
        className="flex flex-1 flex-col"
        onClick={handleClick}
        onTouchStart={onPrefetch}
        onPointerDown={onPrefetch}
        onMouseEnter={onPrefetch}
      >
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-background-alt">
          {showImage ? (
            <img
              src={imageSrc!}
              alt={title}
              width={360}
              height={270}
              loading={isEager ? "eager" : "lazy"}
              fetchPriority={isPriority ? "high" : undefined}
              decoding="async"
              onError={handleImageError}
              className="size-full object-cover transition-transform duration-300"
            />
          ) : logoSrc ? (
            <span className="grid size-full place-items-center bg-background-alt p-6">
              <img
                src={logoSrc}
                alt=""
                aria-hidden
                loading={isEager ? "eager" : "lazy"}
                decoding="async"
                onError={handleLogoError}
                className="max-h-full max-w-full object-contain"
              />
            </span>
          ) : (
            <span className="grid size-full place-items-center bg-jade-gradient text-primary-foreground">
              <Gift className="size-7" />
            </span>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/25 to-transparent" />
          <OfferTagRow
            tags={tags ?? []}
            isDeal={is_limited_deal}
            size="xs"
            className="absolute left-1.5 top-1.5"
          />
          {showStatusBadge && (
            <span
              className={`absolute right-1.5 top-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${statusColor}`}
            >
              {statusText}
            </span>
          )}
          {is_casino && (
            <span
              className="absolute bottom-1.5 left-1.5 rounded-full bg-black/75 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"
              data-testid={`featured-offer-18plus-${id}`}
              title="18+ only"
            >
              18+
            </span>
          )}
          <span
            className="absolute bottom-1.5 right-1.5 grid size-6 place-items-center rounded-full bg-card/95 text-primary shadow-soft transition-transform duration-200"
            data-testid={`featured-offer-claim-${id}`}
          >
            <ArrowUpRight className="size-3.5" />
          </span>
        </div>

        <div className="flex flex-1 flex-col gap-0.5 p-2.5">
          <p className="truncate text-[13px] font-semibold leading-tight">{title}</p>
          <p className="truncate text-[11px] leading-snug text-muted-foreground">{description}</p>
          <span
            className="text-amount mt-auto pt-1 text-base leading-none text-gold-dark"
            data-testid={`featured-offer-amount-${id}`}
          >
            {displayBadge ?? formatReward(reward_amount)}
          </span>
        </div>
      </Link>
    </li>
  );
});
