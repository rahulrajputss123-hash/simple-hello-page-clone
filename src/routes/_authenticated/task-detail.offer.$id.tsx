import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Check, Globe, Info, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { useState } from "react";

import { AppShell } from "@/components/AppShell";
import { BackLink } from "@/components/marketplace/Preview";
import { SectionHeading } from "@/components/SectionHeading";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { formatMoney } from "@/lib/coinquest";
import { formatCountryLabel } from "@/lib/format-countries";
import { getOfferTasks, checkOfferTaskEligibility } from "@/lib/offer-tasks.functions.user";
import { trackOfferClick } from "@/lib/offers.functions";
import { resolveOfferClickUrl } from "@/lib/offers/click-url";
import { TOROX_CLICK_URL_SENTINEL } from "@/lib/offers/constants";
import { useOfferActions } from "@/lib/offers/useOfferActions";

export const Route = createFileRoute("/_authenticated/task-detail/offer/$id")({
  head: () => ({ meta: [{ title: "Offer Task — CashGPT" }] }),
  component: OfferTaskDetailPage,
});

// Helper to make URLs in text clickable
function renderTextWithLinks(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  
  return parts.map((part, i) => {
    if (part.match(urlRegex)) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-primary underline hover:text-primary/80"
        >
          {part}
        </a>
      );
    }
    return part;
  });
}

function OfferTaskDetailPage() {
  const { id } = Route.useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const fetchTasks = useServerFn(getOfferTasks);
  const trackClick = useServerFn(trackOfferClick);
  const { claimOffer } = useOfferActions();
  const checkEligibility = useServerFn(checkOfferTaskEligibility);
  const [starting, setStarting] = useState(false);

  const tasks = useQuery({
    queryKey: ["offer-tasks", session?.user.id],
    queryFn: () => fetchTasks({}),
    enabled: Boolean(session),
  });

  const task = tasks.data?.find((t: any) => t.id === id);

  const handleStart = async () => {
    if (!task) return;
    
    setStarting(true);
    try {
      // Check eligibility first
      const eligible = await checkEligibility({ data: { taskId: id } });
      if (eligible.error) {
        toast.error(eligible.error);
        setStarting(false);
        return;
      }

      // Same flow as the Tasks list: Torox links come from the server, every other provider gets the
      // per-user tracking link built here. No valid link (no user / leftover placeholder) = nothing opens.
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
            onSuccess: () => toast.success("Offer opened! Complete it to earn your reward."),
            onSettled: () => setStarting(false),
          },
        );
        return;
      }
      const link = resolveOfferClickUrl({
        click_url: task.click_url,
        provider_slug: task.provider_slug,
        external_offer_id: task.external_offer_id,
        userId: session?.user.id,
      });
      if (link.ok) {
        void trackClick({ data: { offerId: task.offer_id } }).catch(() => {});
        window.open(link.url, "_blank", "noopener,noreferrer");
        toast.success("Offer opened! Complete it to earn your reward.");
      } else {
        toast.error(link.error);
      }
    } catch (error) {
      console.error("Failed to start offer:", error);
      toast.error(error instanceof Error ? error.message : "Failed to start offer");
    } finally {
      setStarting(false);
    }
  };

  if (tasks.isLoading) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <BackLink to="/task" label="Back to Microtasks" />
        <div className="mt-8 text-center text-sm text-muted-foreground">Loading...</div>
      </AppShell>
    );
  }

  if (!task) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <BackLink to="/task" label="Back to Microtasks" />
        <p className="mt-8 text-center text-sm text-muted-foreground">That task isn't available.</p>
      </AppShell>
    );
  }

  const steps = Array.isArray(task.steps) ? task.steps : [];
  const devices = task.devices || [];
  const countryFlag = (task.countries?.length || 0) === 0 ? "🌍" : "🇺🇸";
  
  // Device label helper: only android and/or ios -> "Mobile"; only web -> "Web"; empty or mixed with web -> "Any device"
  let deviceLabel = "Any device";
  if (devices.length > 0) {
    const hasAndroid = devices.includes("android");
    const hasIos = devices.includes("ios");
    const hasWeb = devices.includes("web");
    
    if ((hasAndroid || hasIos) && !hasWeb) {
      deviceLabel = "Mobile";
    } else if (hasWeb && !hasAndroid && !hasIos) {
      deviceLabel = "Web";
    }
  }

  return (
    <AppShell subtitle="Tasks" mainClass="page-fade-in">
      <BackLink to="/task" label="Back to Microtasks" />

      <section className="premium-step-in mt-3 rounded-3xl bg-jade-gradient p-5 text-primary-foreground shadow-lift">
        <span className="inline-flex items-center gap-1 rounded-full bg-primary-foreground/20 px-2.5 py-1 text-xs font-bold">
          <Check className="size-3.5" />
          Auto Verified
        </span>
        <h1 className="mt-3 text-xl leading-tight">{task.title}</h1>
        <p className="text-amount mt-2 text-3xl leading-none text-gold">{formatMoney(task.reward_amount)}</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Globe className="size-3.5" /> {countryFlag} {formatCountryLabel(task.countries || [])}
          </p>
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Smartphone className="size-3.5" /> {deviceLabel}
          </p>
        </div>
        {task.slots_left !== null && task.slots_left > 0 && (
          <p className="mt-3 text-xs opacity-90">
            {task.slots_left} slot{task.slots_left === 1 ? "" : "s"} left
          </p>
        )}
      </section>

      {task.description && (
        <>
          <SectionHeading
            variant="ribbon"
            icon={Info}
            iconSrc="/icons/icon-document-info.webp"
            title="About This Task"
          />
          <div className="surface-card p-4 text-sm leading-relaxed text-foreground whitespace-pre-line">
            {renderTextWithLinks(task.description)}
          </div>
        </>
      )}

      {steps.length > 0 && (
        <>
          <SectionHeading
            variant="ribbon"
            icon={Info}
            iconSrc="/icons/icon-document-info.webp"
            title="How To Complete"
          />
          <div className="surface-card p-4">
            <ol className="space-y-3">
              {steps.map((step, idx) => (
                <li key={idx} className="flex gap-3 text-sm">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                    {idx + 1}
                  </span>
                  <span className="flex-1 pt-0.5 leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        </>
      )}

      <div className="mt-6 pb-28">
        <Button
          variant="jade"
          size="lg"
          className="w-full"
          onClick={handleStart}
          disabled={starting}
        >
          {starting ? "Starting..." : "Start Offer"}
        </Button>
        <p className="mt-3 text-center text-xs text-muted-foreground">
          Your reward is credited automatically after you finish.
        </p>
      </div>
    </AppShell>
  );
}
