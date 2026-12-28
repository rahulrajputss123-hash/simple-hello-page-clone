import { useCallback, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";

import { useAuth } from "@/lib/auth";
import { validateOfferTaskEligibility } from "@/lib/offer-tasks.functions";
import { trackOfferClick } from "@/lib/offers.functions";
import { resolveOfferClickUrl } from "@/lib/offers/click-url";
import { TOROX_CLICK_URL_SENTINEL } from "@/lib/offers/constants";
import { useOfferActions } from "@/lib/offers/useOfferActions";

export type StartableOfferTask = {
  id: string;
  offer_id: string;
  click_url: string | null;
  external_offer_id: string | null;
  provider_slug: string | null;
  /** false = admin preview of a task that is not for the admin's country/device. */
  can_start?: boolean;
};

/**
 * Single "Start Offer" flow for network offer tasks (Tasks list and task detail page):
 *  1. server eligibility check (offer-tasks.functions validateOfferTaskEligibility)
 *  2. Torox: claimOffer (fetches the per-user link server-side)
 *  3. everything else: resolveOfferClickUrl (appendAffSub4 etc.), trackClick, open the link
 */
export function useStartOfferTask() {
  const { session } = useAuth();
  const { claimOffer } = useOfferActions();
  const validateEligibility = useServerFn(validateOfferTaskEligibility);
  const trackClick = useServerFn(trackOfferClick);
  const [starting, setStarting] = useState(false);

  const start = useCallback(
    async (task: StartableOfferTask) => {
      // Preview-only task: no click, no claim, nothing sent to the server (the server also rejects it).
      if (task.can_start === false) {
        toast.error("Preview only: this task is not for your country or device");
        return;
      }
      setStarting(true);
      try {
        const validation = await validateEligibility({ data: { taskId: task.id } });
        if (validation.error) {
          toast.error(validation.error);
          setStarting(false);
          return;
        }

        if (task.provider_slug === "torox" && task.click_url?.startsWith(TOROX_CLICK_URL_SENTINEL)) {
          claimOffer.mutate(
            {
              offerId: task.offer_id,
              proofUrl: null,
              hasClickUrl: true,
              clickUrl: task.click_url,
              provider_slug: task.provider_slug,
              external_offer_id: task.external_offer_id,
            },
            {
              onSuccess: () => toast.success("Offer opened in new tab"),
              onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to start offer"),
              onSettled: () => setStarting(false),
            },
          );
          return;
        }

        if (!task.click_url) {
          toast.error("No click URL available");
          setStarting(false);
          return;
        }

        // Per-user tracking link; no signed-in user or a leftover placeholder = do not open.
        const link = resolveOfferClickUrl({
          click_url: task.click_url,
          provider_slug: task.provider_slug,
          external_offer_id: task.external_offer_id,
          userId: session?.user.id ?? null,
        });
        if (link.ok) {
          void trackClick({ data: { offerId: task.offer_id } }).catch(() => {});
          window.open(link.url, "_blank", "noopener,noreferrer");
          toast.success("Offer opened in new tab");
        } else {
          toast.error(link.error);
        }
        setStarting(false);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to start offer");
        setStarting(false);
      }
    },
    [claimOffer, session?.user.id, trackClick, validateEligibility],
  );

  return { start, starting };
}
