import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ExternalLink,
  Gift,
  Info,
  MessageCircle,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { track } from "@/lib/analytics/track";
import { Button } from "@/components/ui/button";
import { formatReward } from "@/lib/format-reward";
import { offerDisplayBadge } from "@/lib/offers/display-badge";
import { requestProofUploadUrl, trackOfferClick } from "@/lib/offers.functions";
import { useViewedOffer } from "@/lib/viewed-offer";
import { useOfferActions, type OfferActionData } from "@/lib/offers/useOfferActions";
import { resolveOfferClickUrl } from "@/lib/offers/click-url";
import { TOROX_CLICK_URL_SENTINEL } from "@/lib/offers/constants";
import { useAuth } from "@/lib/auth";
import { providerLogoUrl } from "@/lib/offers/provider-logos";
import { parseManualSteps } from "@/lib/offers/manual-steps";
import { toPlainText } from "@/lib/text/plain-text";

/**
 * Offer details view supporting 3 types:
 * 1. AUTO (auto_postback + URL): open URL, auto-credited
 * 2. URL + PROOF (manual_proof + URL): start -> open URL -> upload proof -> submit
 * 3. TASK WITHOUT URL (manual_proof, no URL): upload proof -> submit
 */

const DEFAULT_NOT_ALLOWED =
  "No VPN, no multiple accounts, no fake data, no emulators. Violations forfeit rewards and may lead to account bans.";

const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Format step reward: 2 decimals normally, 3 decimals if under $0.01
 */
function formatStepReward(usd: number): string {
  if (usd < 0.01) {
    return `$${usd.toFixed(3)}`;
  }
  return `$${usd.toFixed(2)}`;
}

/**
 * Split a long step text into multiple numbered parts if it contains patterns like:
 * "1. ... 2. ..." or "... → ..."
 * Returns array of split parts, or original single item if no split pattern found.
 */
function splitStepText(label: string): string[] {
  // Clean up stray punctuation before numbers (e.g., "email., 2." -> "email. 2.")
  const cleaned = label.replace(/([a-z]),\s*(\d+\.)/gi, "$1. $2");
  
  // Split on numbered patterns like "1. " or on arrow "→"
  const parts = cleaned.split(/(?=\d+\.\s)|→/).map(s => s.trim()).filter(Boolean);
  
  // If split gives only 1 part or no parts, return original
  if (parts.length <= 1) return [label];
  
  return parts;
}

/**
 * Normalize device for display: treat "desktop" as "web", capitalize first letter
 */
function displayDevice(device: string): string {
  const normalized = device.toLowerCase() === "desktop" ? "web" : device.toLowerCase();
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/**
 * Get platform icon SVG for a device label
 */
function getPlatformIcon(device: string): ReactElement | null {
  const lower = device.toLowerCase();
  
  if (lower === "android") {
    return (
      <svg className="inline size-4 mr-1" viewBox="0 0 24 24" fill="currentColor">
        <path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24a11.5 11.5 0 0 0-8.94 0L5.65 5.67c-.19-.28-.54-.37-.83-.22-.3.16-.42.54-.26.85l1.84 3.18C4.3 11.36 2.84 14.4 3 17.5h18c.16-3.1-1.3-6.14-3.4-8.02M7.5 15a1 1 0 1 1 0-2 1 1 0 0 1 0 2m9 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2"/>
      </svg>
    );
  }
  
  if (lower === "ios") {
    return (
      <svg className="inline size-4 mr-1" viewBox="0 0 24 24" fill="currentColor">
        <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01M12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25"/>
      </svg>
    );
  }
  
  if (lower === "web") {
    return (
      <svg className="inline size-4 mr-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10"/>
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
        <path d="M2 12h20"/>
      </svg>
    );
  }
  
  return null;
}

export type OfferDetailsData = {
  id: string;
  external_offer_id?: string | null;
  title: string;
  description?: string | null;
  requirements?: string | null;
  not_allowed?: string | null;
  reward_amount: number;
  click_url?: string | null;
  provider_slug?: string | null;
  provider_name?: string | null;
  devices?: string[];
  category?: string | null;
  is_limited_deal?: boolean;
  payout_mode?: "manual" | "manual_proof" | "auto_postback";
  image_url?: string | null;
  display_price?: string | null;
  display_percent?: number | null;
  // Claim status if user has one
  claim_status?: "started" | "pending" | "approved" | "rejected" | null;
  claim_reject_reason?: string | null;
  // Steps extracted from raw_payload (affike/revtoo/torox/gemiad)
  steps?: Array<{ label: string; usd: number }>;
  // Difficulty level (adswedmedia)
  difficulty?: string;
};

export function OfferDetailsView({ offer }: { offer: OfferDetailsData }) {
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [showAllSteps, setShowAllSteps] = useState(false);
  const showImage = Boolean(offer?.image_url) && !brokenImages[offer?.id ?? ""];
  // No offer image: provider logo (if we have one), else the gift icon.
  const logoSrc = !showImage && !brokenImages["logo:" + (offer?.id ?? "")] ? providerLogoUrl(offer?.provider_slug) : null;

  const notAllowed = (offer?.not_allowed ?? "").trim() || DEFAULT_NOT_ALLOWED;
  const hasClickUrl = Boolean(offer?.click_url?.trim());
  const autoPostback = offer?.payout_mode === "auto_postback";
  const manualProof = offer?.payout_mode === "manual_proof";
  const plainManual = offer?.payout_mode === "manual";

  // Type 2: URL + proof (has URL and manual_proof)
  const isType2 = manualProof && hasClickUrl;
  // Type 3: Task without URL (no URL and manual_proof)
  const isType3 = manualProof && !hasClickUrl;

  const claimStatus = offer?.claim_status;
  const hasStarted = claimStatus === "started";
  const isPending = claimStatus === "pending";
  const isApproved = claimStatus === "approved";
  const isRejected = claimStatus === "rejected";

  // Steps display logic
  const steps = offer?.steps ?? [];
  const hasSteps = steps.length > 0;
  
  // Split long steps if needed (for single-step offers with embedded lists)
  const expandedSteps = hasSteps && steps.length === 1 
    ? splitStepText(steps[0].label).map((label, i) => ({
        label,
        // Only show reward on first split part
        usd: i === 0 ? steps[0].usd : 0,
      }))
    : steps;
  
  const MAX_VISIBLE_STEPS = 8;

  // Device labels: show "All devices" if empty, otherwise show chips
  const devices = offer?.devices ?? [];
  const deviceLabels = devices.length === 0 ? ["All devices"] : devices.map(displayDevice);

  // Show proof section for: Type 2 (started), Type 3 (always), or limited deals
  const showProofSection =
    (isType2 && hasStarted) || isType3 || (offer?.is_limited_deal && !autoPostback);

  const [proofPath, setProofPath] = useState<string | null>(null);
  const [proofName, setProofName] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestUpload = useServerFn(requestProofUploadUrl);
  const trackClick = useServerFn(trackOfferClick);
  const navigate = useNavigate();
  const { session } = useAuth();
  const { setViewedOffer, requestAssistantOpen } = useViewedOffer();

  const { startClaim, submitProof, claimOffer, isSubmitting } = useOfferActions();

  useEffect(() => {
    if (offer) setViewedOffer({ id: offer.id, title: offer.title });
  }, [offer, setViewedOffer]);

  // Track claim status view when viewing an offer with a claim
  useEffect(() => {
    if (offer && offer.claim_status && offer.claim_status !== "started") {
      track("claim_status_view", {
        offer_id: offer.id,
        status: offer.claim_status,
      });
    }
  }, [offer]);

  // Track proof screen view when proof section becomes visible
  useEffect(() => {
    if (offer && showProofSection && !isPending && !isApproved) {
      track("proof_screen_view", {
        offer_id: offer.id,
        payout_mode: offer.payout_mode,
      });
    }
  }, [offer, showProofSection, isPending, isApproved]);

  const reset = () => {
    setProofPath(null);
    setProofName(null);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleFile = async (file: File) => {
    if (!offer) return;
    if (file.size > MAX_PROOF_BYTES) {
      toast.error("File must be under 5 MB.");
      return;
    }
    setUploading(true);
    try {
      const { path, uploadUrl, token } = await requestUpload({
        data: { offerId: offer.id, filename: file.name.slice(0, 120) },
      });
      const putUrl = uploadUrl || `${path}?token=${encodeURIComponent(token)}`;
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "cache-control": "max-age=31536000",
          ...(token ? { "x-upsert": "false", Authorization: `Bearer ${token}` } : {}),
        },
        body: file,
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      setProofPath(path);
      setProofName(file.name);
      toast.success("Proof uploaded.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const handlePrimaryAction = () => {
    if (!offer) return;

    // Auto-postback offers: only open tracking link, never create a claim
    if (autoPostback) {
      if (offer.provider_slug === "torox" && offer.click_url?.startsWith(TOROX_CLICK_URL_SENTINEL)) {
        // Torox special handling - getToroxUrl will be called in useOfferActions
        claimOffer.mutate({
          offerId: offer.id,
          proofUrl: null,
          hasClickUrl,
          clickUrl: offer.click_url,
          provider_slug: offer.provider_slug,
          external_offer_id: offer.external_offer_id,
        });
      } else if (offer.click_url) {
        // Direct link opening for other auto_postback offers (GemiAd, Revtoo, ...): build the
        // per-user tracking link first. No signed-in user or a leftover placeholder = do not open.
        const link = resolveOfferClickUrl({
          click_url: offer.click_url,
          provider_slug: offer.provider_slug,
          external_offer_id: offer.external_offer_id,
          userId: session?.user.id,
        });
        if (!link.ok) {
          toast.error(link.error);
          return;
        }
        void trackClick({ data: { offerId: offer.id } }).catch(() => {});
        window.open(link.url, "_blank", "noopener,noreferrer");
      }
      return;
    }

    // Type 2, not started: start claim and open URL
    if (isType2 && !hasStarted && !isPending && !isApproved) {
      const actionData: OfferActionData = {
        id: offer.id,
        click_url: offer.click_url,
        provider_slug: offer.provider_slug,
        external_offer_id: offer.external_offer_id,
        payout_mode: offer.payout_mode,
      };
      startClaim.mutate(actionData);
      return;
    }

    // Type 2, started: submit proof
    if (isType2 && hasStarted && proofPath) {
      submitProof.mutate({ offerId: offer.id, proofPath });
      return;
    }

    // Type 3: submit proof
    if (isType3 && proofPath) {
      submitProof.mutate({ offerId: offer.id, proofPath });
      return;
    }

    // Legacy: plain manual
    claimOffer.mutate({
      offerId: offer.id,
      proofUrl: proofPath,
      hasClickUrl,
      clickUrl: offer.click_url,
      provider_slug: offer.provider_slug,
      external_offer_id: offer.external_offer_id,
    });
  };

  const handleOpenOffer = () => {
    if (!offer?.click_url) return;
    const link = resolveOfferClickUrl({
      click_url: offer.click_url,
      provider_slug: offer.provider_slug,
      external_offer_id: offer.external_offer_id,
      userId: session?.user.id,
    });
    if (!link.ok) {
      toast.error(link.error);
      return;
    }
    window.open(link.url, "_blank", "noopener,noreferrer");
  };

  // Manual offers have no network steps: build them from the requirements text (one per line).
  const manual = parseManualSteps(toPlainText(offer?.requirements));
  const stepItems: Array<{ label: string; usd: number }> = hasSteps
    ? expandedSteps
    : manual.steps.map((label) => ({ label, usd: 0 }));
  const hasMoreSteps = stepItems.length > MAX_VISIBLE_STEPS;
  const visibleSteps = hasMoreSteps && !showAllSteps ? stepItems.slice(0, MAX_VISIBLE_STEPS) : stepItems;
  const description = toPlainText(offer?.description);
  const amountText = offer ? (offerDisplayBadge(offer) ?? formatReward(offer.reward_amount)) : "";
  const needsProof = !autoPostback && (manualProof || Boolean(showProofSection));

  // Manual offers: where the user is (1 open / do the task, 2 upload proof, 3 get paid).
  const stageLabels = [hasClickUrl ? "Open offer" : "Do the task", needsProof ? "Upload proof" : "Submit", "Get paid"];
  const stage = isApproved ? 4 : isPending ? 3 : hasStarted || isType3 ? 2 : 1;

  // Button state
  const canSubmitProof = Boolean(proofPath);
  
  // For auto_postback offers (torox, gemiad), ignore isPending status
  // since pending claims are manual and shouldn't block the button
  // For manual_proof offers (revtoo, ogads, adbluemedia, adswedmedia), isPending blocks (proof under review)
  const pendingBlocks = autoPostback ? false : isPending;
  
  const buttonDisabled =
    isSubmitting || !offer || (showProofSection && !canSubmitProof) || pendingBlocks || isApproved;

  // Only a plain reward amount goes into the button ("Start and earn $1.00"), never a percentage badge.
  const plainAmount = offer && !offerDisplayBadge(offer) ? formatReward(offer.reward_amount) : null;
  let buttonText = plainAmount ? `Start and earn ${plainAmount}` : "Start offer";
  if (isSubmitting) {
    buttonText = isType2 && hasStarted ? "Submitting…" : isType3 ? "Submitting…" : "Opening…";
  } else if (autoPostback) {
    buttonText = plainAmount ? `Start and earn ${plainAmount}` : "Open offer";
  } else if (isType2 && hasStarted) {
    buttonText = "Submit proof";
  } else if (isType3) {
    buttonText = "Submit for review";
  } else if (isPending) {
    buttonText = "Pending review";
  } else if (isApproved) {
    buttonText = "Approved";
  }

  // Show status badge
  // For auto_postback offers, don't show pending status badge (manual pending claims should be ignored)
  const showStatusBadge = hasStarted || (isPending && !autoPostback) || isApproved || isRejected;
  const statusText = hasStarted
    ? "In progress"
    : isPending
      ? "Pending review"
      : isApproved
        ? "Approved"
        : "Rejected";
  const statusColor = hasStarted
    ? "bg-primary/10 text-primary border-primary/30"
    : isPending
      ? "bg-amber-500/10 text-amber-600 border-amber-500/30"
      : isApproved
        ? "bg-jade/10 text-jade-dark border-jade/30"
        : "bg-destructive/10 text-destructive border-destructive/30";

  const card = "rounded-2xl border border-border bg-card";

  return (
    <div className="flex flex-col pb-36" data-testid="offer-details-page">
      {/* Hero */}
      <header className="rounded-3xl bg-jade-gradient p-4 text-primary-foreground shadow-lift">
        <div className="flex items-start gap-3">
          <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-2xl bg-background">
            {showImage ? (
              <img
                src={offer!.image_url!}
                alt=""
                aria-hidden
                loading="eager"
                decoding="async"
                onError={() => setBrokenImages((b) => ({ ...b, [offer!.id]: true }))}
                className="size-full object-cover"
                data-testid="offer-details-image"
              />
            ) : logoSrc ? (
              <img
                src={logoSrc}
                alt=""
                aria-hidden
                loading="eager"
                decoding="async"
                onError={() => setBrokenImages((b) => ({ ...b, ["logo:" + offer!.id]: true }))}
                className="size-full object-contain p-2"
              />
            ) : (
              <Gift className="size-7 text-primary" data-testid="offer-details-icon" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-bold leading-snug" data-testid="offer-details-title">
              {offer?.title ?? "Offer"}
            </h1>
            {offer?.provider_name && (
              <p className="text-xs opacity-80" data-testid="offer-details-provider">
                via {offer.provider_name}
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  needsProof ? "bg-gold-gradient text-gold-foreground" : "bg-primary-foreground/20"
                }`}
              >
                {autoPostback ? "✓ Auto verified" : needsProof ? "Proof needed" : "Reviewed by us"}
              </span>
              {offer?.is_limited_deal && (
                <span
                  data-testid="offer-details-deal-badge"
                  className="rounded-full bg-gold-gradient px-2 py-0.5 text-[10px] font-bold uppercase text-gold-foreground"
                >
                  Limited deal · one-time only
                </span>
              )}
              {showStatusBadge && (
                <span className={`rounded-full border bg-background px-2 py-0.5 text-[10px] font-bold ${statusColor}`}>
                  {statusText}
                </span>
              )}
            </div>
          </div>
        </div>
        {offer && (
          <div className="mt-4">
            <p className="text-[11px] uppercase tracking-wide opacity-75">
              {stepItems.some((st) => st.usd > 0) ? "Total reward" : "Reward"}
            </p>
            <p className="text-amount text-3xl leading-none text-gold" data-testid="offer-details-amount">
              {amountText}
            </p>
          </div>
        )}
      </header>

      <div className="mt-3 space-y-3">
        {/* Quick facts */}
        <dl className="grid grid-cols-3 gap-2 text-center">
          <div className={`${card} p-2`}>
            <dt className="text-[11px] text-muted-foreground">Device</dt>
            <dd className="mt-0.5 flex flex-wrap items-center justify-center gap-x-1 text-xs font-bold">
              {deviceLabels.map((device) => (
                <span key={device} className="inline-flex items-center" data-testid="offer-details-device">
                  {getPlatformIcon(device)}
                  {device}
                </span>
              ))}
            </dd>
          </div>
          <div className={`${card} p-2`}>
            <dt className="text-[11px] text-muted-foreground">Steps</dt>
            <dd className="mt-0.5 text-xs font-bold">{stepItems.length || 1}</dd>
          </div>
          <div className={`${card} p-2`}>
            <dt className="text-[11px] text-muted-foreground">{offer?.difficulty ? "Level" : "Type"}</dt>
            <dd className="mt-0.5 truncate text-xs font-bold">
              {offer?.difficulty ? (
                <span data-testid="offer-details-difficulty">{offer.difficulty}</span>
              ) : (
                <span data-testid="offer-details-category">{offer?.category ?? "Offer"}</span>
              )}
            </dd>
          </div>
        </dl>

        {/* Read-only states */}
        {isPending && !autoPostback && (
          <section className="rounded-2xl border border-primary/30 bg-primary/5 p-3 text-sm text-primary">
            We're reviewing your proof. You'll be notified once it's approved.
          </section>
        )}
        {isRejected && (
          <section className="rounded-2xl border border-destructive/30 bg-destructive/5 p-3">
            <p className="text-sm font-semibold text-destructive">Claim rejected</p>
            {offer?.claim_reject_reason && (
              <p className="mt-1 text-xs text-destructive/80">{offer.claim_reject_reason}</p>
            )}
          </section>
        )}

        {/* Manual offers: progress */}
        {!autoPostback && (
          <ol className={`${card} flex items-start p-3`} data-testid="offer-details-progress">
            {stageLabels.map((label, i) => {
              const n = i + 1;
              const done = n < stage;
              const active = n === stage;
              return (
                <li key={label} className="relative flex flex-1 flex-col items-center gap-1 text-center">
                  {i > 0 && <span aria-hidden className="absolute right-1/2 top-3 h-0.5 w-full bg-primary/20" />}
                  <span
                    aria-current={active ? "step" : undefined}
                    className={`relative z-10 grid size-6 place-items-center rounded-full border-2 text-[11px] font-bold ${
                      done || active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-primary/40 bg-card text-primary"
                    }`}
                  >
                    {done ? <Check className="size-3.5" /> : n}
                  </span>
                  <span className={`text-[11px] ${active ? "font-bold" : "text-muted-foreground"}`}>{label}</span>
                </li>
              );
            })}
          </ol>
        )}

        {/* Steps: timeline with rewards for network offers, numbered cards for manual ones */}
        {stepItems.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold">{hasSteps ? "Earn step by step" : "How to complete"}</h2>
            <ol
              className={hasSteps ? `${card} p-3` : "space-y-2"}
              data-testid={hasSteps ? "offer-details-steps" : "offer-details-requirements"}
            >
              {visibleSteps.map((step, index) => (
                <li
                  key={index}
                  className={hasSteps ? "relative flex items-start gap-3 pb-4 last:pb-0" : `${card} flex items-start gap-3 p-3`}
                >
                  {hasSteps && index < visibleSteps.length - 1 && (
                    <span aria-hidden className="absolute bottom-0 left-3 top-6 w-0.5 bg-primary/20" />
                  )}
                  <span
                    className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold ${
                      hasSteps ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words pt-0.5 text-sm leading-relaxed">{step.label}</span>
                  {step.usd > 0 && (
                    <span className="shrink-0 pt-0.5 text-sm font-bold text-gold-dark">{formatStepReward(step.usd)}</span>
                  )}
                </li>
              ))}
            </ol>
            {hasMoreSteps && !showAllSteps && (
              <button
                type="button"
                onClick={() => setShowAllSteps(true)}
                className="w-full rounded-xl border border-primary/25 bg-primary/5 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/10"
                data-testid="offer-show-all-steps"
              >
                Show all {stepItems.length} steps
              </button>
            )}
          </section>
        )}

        {/* Type 2: Show "open offer again" link when started */}
        {isType2 && hasStarted && (
          <button
            type="button"
            onClick={handleOpenOffer}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/10"
          >
            <ExternalLink className="size-3.5" />
            Open offer again
          </button>
        )}

        {/* What the screenshot must show (before the upload box is available) */}
        {needsProof && !showProofSection && manual.proofHint && !isPending && !isApproved && (
          <p className={`${card} p-3 text-xs`}>
            <span className="font-bold">Your proof must show: </span>
            {manual.proofHint}
          </p>
        )}

        {/* Proof section for types 2 (started) and 3 */}
        {showProofSection && !isPending && !isApproved && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold">Proof required</h2>
            <input
              ref={inputRef}
              type="file"
              accept="image/*,application/pdf"
              className="hidden"
              data-testid="offer-proof-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            {proofPath ? (
              <div
                className={`${card} flex items-center justify-between gap-2 p-3 text-xs`}
                data-testid="offer-proof-uploaded"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Check className="size-4 shrink-0 text-primary" />
                  <span className="truncate">{proofName}</span>
                </span>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={reset}
                  aria-label="Remove proof"
                >
                  <X className="size-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={uploading}
                data-testid="offer-proof-upload-btn"
                onClick={() => inputRef.current?.click()}
                className="flex w-full flex-col items-center gap-1 rounded-2xl border-2 border-dashed border-primary/40 bg-primary/5 px-4 py-6 text-center transition-colors hover:bg-primary/10 disabled:opacity-60"
              >
                <Upload className="size-6 text-primary" />
                <span className="text-sm font-bold text-primary">{uploading ? "Uploading…" : "Upload screenshot"}</span>
                {manual.proofHint && <span className="text-xs">Must show: {manual.proofHint}</span>}
                <span className="text-[11px] text-muted-foreground">Image or PDF, up to 5 MB</span>
              </button>
            )}
          </section>
        )}

        {description && (
          <details className={`${card} group`} open={stepItems.length === 0}>
            <summary className="flex cursor-pointer list-none items-center justify-between p-3 text-sm font-bold">
              About this offer
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <p className="whitespace-pre-line px-3 pb-3 text-sm leading-relaxed" data-testid="offer-details-description">
              {description}
            </p>
          </details>
        )}

        <details
          className="group rounded-2xl border border-destructive/30 bg-destructive/5"
          data-testid="offer-details-warning"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between p-3 text-sm font-bold text-destructive">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="size-4" />
              Rules: what NOT to do
            </span>
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <p className="whitespace-pre-line px-3 pb-3 text-sm leading-relaxed text-destructive">{notAllowed}</p>
        </details>

        <button
          type="button"
          onClick={() => {
            requestAssistantOpen();
            void navigate({ to: "/support" });
          }}
          data-testid="offer-details-ask-assistant"
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/10"
        >
          <MessageCircle className="size-3.5" />
          Ask the assistant about this offer
        </button>

        {(isPending || isApproved || isRejected) && (
          <Link
            to="/offers"
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/10"
          >
            Back to offers
          </Link>
        )}
      </div>

      {/* Sticky bottom action bar */}
      <div
        className="fixed inset-x-0 bottom-0 border-t bg-background p-4"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto max-w-lg">
          <Button
            variant="jade"
            size="lg"
            onClick={handlePrimaryAction}
            disabled={buttonDisabled}
            data-testid="offer-details-continue"
            className="w-full"
          >
            {buttonText}
            {!isType3 && !hasStarted && !isPending && !isApproved && (
              <ArrowUpRight className="ml-1 size-3.5" />
            )}
          </Button>
          <p className="mt-1.5 text-center text-[11px] text-muted-foreground">
            {autoPostback
              ? "Reward is added automatically once the network confirms it"
              : needsProof
                ? "Paid after we review your proof"
                : "Paid after we review your claim"}
          </p>
        </div>
      </div>
    </div>
  );
}
