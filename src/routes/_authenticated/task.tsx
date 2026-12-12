import { useQuery } from "@tanstack/react-query";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowDownUp,
  Check,
  ChevronRight,
  Grid2X2,
  ListChecks,
  Phone,
  Plane,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  FileText,
} from "lucide-react";
import {
  memo,
  startTransition,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import { AppBottomSheet } from "@/components/AppBottomSheet";
import { AppShell } from "@/components/AppShell";
import { SectionHeading } from "@/components/SectionHeading";
import { TaskDetailDialog } from "@/components/TaskDetailDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import { formatReward } from "@/lib/format-reward";
import { listActiveCampaigns, listMySubmissions } from "@/lib/marketplace.functions";
import { getSurveyTasks, startSurveyTaskFn, checkSurveyTaskEligibility } from "@/lib/survey-tasks.functions.user";
import { getActiveOfferTasks, validateOfferTaskEligibility } from "@/lib/offer-tasks.functions";
import { getOfferTasks, startOfferTaskFn, checkOfferTaskEligibility } from "@/lib/offer-tasks.functions.user";
import { useOfferActions } from "@/lib/offers/useOfferActions";
import { trackOfferClick } from "@/lib/offers.functions";
import { getToroxClickUrl } from "@/lib/offers/torox.functions";
import { appendAffSub4 } from "@/lib/offers/click-url";
import { TOROX_CLICK_URL_SENTINEL } from "@/lib/offers/constants";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/task")({
  head: () => ({
    meta: [
      { title: "Microtasks — CashGPT" },
      { name: "description", content: "Short tasks from advertisers that pay into your wallet." },
    ],
  }),
  component: MicrotasksPage,
});

type Sort = "all" | "reward" | "featured";

// Map backend campaign to display format
type DisplayCampaign = {
  id: string;
  title: string;
  description: string;
  reward: number;
  verification: "auto" | "proof";
  featured: boolean;
  estimatedTime: string;
  countryFlag: string;
  country: string;
  device: string;
  slotsLeft: number | null;
  category: string;
  countries: string[];
};

function mapCampaignToDisplay(c: any): DisplayCampaign {
  const normalizedCountries = (c.countries ?? []).some((value: string) =>
    ["*", "ALL", "WW"].includes(value.toUpperCase()),
  )
    ? []
    : (c.countries ?? []);
  const countryFlag = normalizedCountries.length === 0 ? "🌍" : "🇺🇸";
  const countryLabel =
    normalizedCountries.length === 0 ? "Worldwide" : normalizedCountries.join(", ");

  // Format estimated time with fallback
  let estimatedTime = "5-10 min";
  if (c.estimatedMinutes) {
    estimatedTime =
      c.estimatedMinutes < 60
        ? `${c.estimatedMinutes} min`
        : `${Math.round(c.estimatedMinutes / 60)} hr`;
  }

  return {
    id: c.id,
    title: c.title,
    description: c.description,
    reward: c.reward,
    verification: c.verification,
    featured: c.featured || false, // Real featured status from backend
    estimatedTime,
    countryFlag,
    country: countryLabel,
    device: c.verification === "auto" ? "Any device" : "Mobile",
    slotsLeft: c.slotsRemaining,
    category: c.category || "General", // Real category with fallback
    countries: normalizedCountries,
  };
}

type TaskCardProps = { 
  campaign: DisplayCampaign;
  onTaskClick?: (campaign: DisplayCampaign) => void;
};

const TaskCard = memo(function TaskCard({ campaign, onTaskClick }: TaskCardProps) {
  const VerificationIcon = campaign.verification === "auto" ? ShieldCheck : Shield;
  
  // Check if this is a survey or offer task (not a regular campaign)
  const isTaskType = campaign.id.startsWith("survey-") || campaign.id.startsWith("offer-");
  
  if (isTaskType && onTaskClick) {
    // For survey/offer tasks, render as button that opens dialog
    return (
      <button
        onClick={() => onTaskClick(campaign)}
        data-testid={`microtask-card-${campaign.id}`}
        className="surface-card hover-lift press-feedback block w-full p-4 text-left"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-bold",
                campaign.verification === "auto"
                  ? "bg-mint/20 text-primary"
                  : "bg-gold/15 text-gold-dark",
              )}
            >
              <VerificationIcon className="size-3" />
              {campaign.verification === "auto" ? "Auto Verified" : "Proof Required"}
            </span>
            {campaign.featured && (
              <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-1 text-[10px] font-bold text-white">
                <Star className="size-3 fill-current" /> Featured
              </span>
            )}
          </div>
          <div className="shrink-0 text-right">
            <p className="text-amount text-xl leading-none text-gold-dark">
              {formatReward(campaign.reward)}
            </p>
            <p className="mt-1 text-[10px] text-muted-foreground">{campaign.estimatedTime}</p>
          </div>
        </div>
        <div className="mt-4">
          <p className="font-bold">{campaign.title}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{campaign.description}</p>
        </div>
        <div className="mt-4 flex items-center gap-3 text-xs">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true">{campaign.countryFlag}</span>
            <span className="truncate">{campaign.country}</span>
          </span>
          <span>•</span>
          <Phone className="size-3" />
          <span className="shrink-0">{campaign.device}</span>
          {campaign.slotsLeft !== null && (
            <>
              <span>•</span>
              <span className="shrink-0 font-medium text-primary">
                {campaign.slotsLeft} left
              </span>
            </>
          )}
        </div>
      </button>
    );
  }
  
  // For regular campaigns, render as Link
  return (
    <Link
      to="/microtask/$id"
      params={{ id: campaign.id }}
      data-testid={`microtask-card-${campaign.id}`}
      className="surface-card hover-lift press-feedback block p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-bold",
              campaign.verification === "auto"
                ? "bg-mint/20 text-primary"
                : "bg-gold/15 text-gold-dark",
            )}
          >
            <VerificationIcon className="size-3" />
            {campaign.verification === "auto" ? "Auto Verified" : "Proof Required"}
          </span>
          {campaign.featured && (
            <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-1 text-[10px] font-bold text-white">
              <Star className="size-3 fill-current" /> Featured
            </span>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-amount text-xl leading-none text-gold-dark">
            {formatReward(campaign.reward)}
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">{campaign.estimatedTime}</p>
        </div>
      </div>
      <div className="mt-4">
        <p className="font-bold">{campaign.title}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{campaign.description}</p>
      </div>
      <div className="mt-4 flex items-center gap-3 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true">{campaign.countryFlag}</span>
          <span className="truncate">{campaign.country}</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Phone className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{campaign.device}</span>
        </span>
        <span className="ml-auto shrink-0 rounded-full bg-background-alt px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
          {campaign.slotsLeft === null ? "Unlimited slots" : `${campaign.slotsLeft} slots left`}
        </span>
      </div>
    </Link>
  );
});

type SurveyTaskCardProps = { 
  task: { 
    id: string; 
    title: string; 
    network: string; 
    reward_amount: number; 
    daily_limit: number; 
  }; 
};

const SurveyTaskCard = memo(function SurveyTaskCard({ task }: SurveyTaskCardProps) {
  const startTask = useServerFn(startSurveyTaskFn);
  const checkEligibility = useServerFn(checkSurveyTaskEligibility);
  const [starting, setStarting] = useState(false);
  const [limitReached, setLimitReached] = useState(false);

  const handleStart = async () => {
    setStarting(true);
    try {
      // Check eligibility first
      const eligibility = await checkEligibility({ data: { taskId: task.id } });
      if (!eligibility.allowed) {
        if (eligibility.reason === "Daily limit reached") {
          setLimitReached(true);
          toast.error(`Daily limit reached (${eligibility.completionsToday}/${eligibility.dailyLimit})`);
        } else {
          toast.error(eligibility.reason || "Cannot start survey task");
        }
        return;
      }

      // Start the task
      const result = await startTask({ data: { taskId: task.id } });
      if (result.url) {
        window.open(result.url, "_blank");
        toast.success("Survey opened in new tab");
      } else {
        toast.error(result.error || "Failed to start survey");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to start survey");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="surface-card p-4" data-testid={`survey-task-card-${task.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/20 px-2 py-1 text-[10px] font-bold text-blue-600 dark:text-blue-400">
            <FileText className="size-3" />
            Auto Survey
          </span>
          {task.daily_limit > 0 && (
            <span className="inline-flex items-center rounded-full bg-muted px-2 py-1 text-[10px] font-medium text-muted-foreground">
              Limit: {task.daily_limit}/day
            </span>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-amount text-xl leading-none text-gold-dark">
            {formatReward(task.reward_amount)}
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {task.network === "cpx" ? "CPX" : "TheoremReach"}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <p className="font-bold">{task.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Complete surveys and earn a fixed reward. No proof required.
        </p>
      </div>
      <div className="mt-4">
        <Button
          className="w-full"
          variant="default"
          disabled={starting || limitReached}
          onClick={handleStart}
        >
          {starting ? "Starting..." : limitReached ? "Limit Reached" : "Start Survey"}
        </Button>
      </div>
    </div>
  );
});

type OfferTaskCardProps = {
  task: {
    id: string;
    offer_id: string;
    title: string;
    description: string | null;
    icon: string | null;
    image_url: string | null;
    reward_amount: number;
    click_url: string | null;
    external_offer_id: string | null;
    provider_slug: string | null;
    provider_name: string | null;
    payout_mode: string | null;
  };
};

const OfferTaskCard = memo(function OfferTaskCard({ task }: OfferTaskCardProps) {
  const { session } = useAuth();
  const { claimOffer } = useOfferActions();
  const validateEligibility = useServerFn(validateOfferTaskEligibility);
  const trackClick = useServerFn(trackOfferClick);
  const getToroxUrl = useServerFn(getToroxClickUrl);
  const [starting, setStarting] = useState(false);

  const handleStart = async () => {
    setStarting(true);
    try {
      // Validate eligibility on server before starting
      const validation = await validateEligibility({ data: { taskId: task.id } });
      
      if (validation.error) {
        toast.error(validation.error);
        setStarting(false);
        return;
      }

      // Auto-postback offers: only open tracking link, never create a claim
      // Follow the same flow as OfferDetailsView handlePrimaryAction
      
      if (task.provider_slug === "torox" && task.click_url?.startsWith(TOROX_CLICK_URL_SENTINEL)) {
        // Torox special handling - use claimOffer mutation which handles getToroxUrl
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
            onSuccess: () => {
              toast.success("Offer opened in new tab");
            },
            onError: (error) => {
              toast.error(error instanceof Error ? error.message : "Failed to start offer");
            },
            onSettled: () => {
              setStarting(false);
            },
          }
        );
      } else if (task.click_url) {
        // Direct link opening for other auto_postback offers (Gemiad, etc.)
        // Track the click
        void trackClick({ data: { offerId: task.offer_id } }).catch(() => {});
        
        // Append user tracking parameters to the click URL
        const clickUrl = appendAffSub4(
          task.click_url,
          task.provider_slug,
          session?.user.id,
          task.external_offer_id,
        );
        
        if (clickUrl) {
          window.open(clickUrl, "_blank", "noopener,noreferrer");
          toast.success("Offer opened in new tab");
        } else {
          toast.error("Failed to generate tracking link");
        }
        
        setStarting(false);
      } else {
        toast.error("No click URL available");
        setStarting(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to start offer");
      setStarting(false);
    }
  };

  return (
    <div className="surface-card p-4" data-testid={`offer-task-card-${task.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-purple-500/20 px-2 py-1 text-[10px] font-bold text-purple-600 dark:text-purple-400">
            <ShieldCheck className="size-3" />
            Auto Offer
          </span>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-amount text-xl leading-none text-gold-dark">
            {formatReward(task.reward_amount)}
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">{task.provider_name || "Network"}</p>
        </div>
      </div>
      <div className="mt-4">
        <p className="font-bold">{task.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {task.description || "Complete this network offer for a fixed reward. No proof required."}
        </p>
      </div>
      <div className="mt-4">
        <Button className="w-full" variant="default" disabled={starting} onClick={handleStart}>
          {starting ? "Starting..." : "Start Offer"}
        </Button>
      </div>
    </div>
  );
});

function MicrotasksPage() {
  const { session } = useAuth();
  const fetchCampaigns = useServerFn(listActiveCampaigns);
  const fetchSubmissions = useServerFn(listMySubmissions);
  const fetchSurveyTasks = useServerFn(getSurveyTasks);
  const fetchOfferTasks = useServerFn(getOfferTasks);

  const campaigns = useQuery({
    queryKey: ["active-campaigns", session?.user.id],
    queryFn: () => fetchCampaigns({}),
    enabled: Boolean(session),
  });

  const submissions = useQuery({
    queryKey: ["my-submissions", session?.user.id],
    queryFn: () => fetchSubmissions({}),
    enabled: Boolean(session),
  });

  const surveyTasks = useQuery({
    queryKey: ["survey-tasks"],
    queryFn: () => fetchSurveyTasks({}),
    staleTime: 60_000,
  });

  const offerTasks = useQuery({
    queryKey: ["offer-tasks"],
    queryFn: () => fetchOfferTasks({}),
    staleTime: 60_000,
  });

  const listRef = useRef<HTMLOListElement>(null);
  const isFirstMountRef = useRef(true); // Track first mount for stagger animation
  const [sort, setSort] = useState<Sort>("all");
  const [open, setOpen] = useState(false);
  const [featured, setFeatured] = useState(false);
  const [verification, setVerification] = useState<"auto" | "proof" | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  
  // Task detail dialog state
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<DisplayCampaign | null>(null);
  const [taskStarting, setTaskStarting] = useState(false);
  
  const startSurveyTask = useServerFn(startSurveyTaskFn);
  const startOfferTask = useServerFn(startOfferTaskFn);
  
  // Debug logging for offer tasks
  useEffect(() => {
    if (offerTasks.data) {
      const allTasks = offerTasks.data as any[];
      const classicOffers = allTasks.filter((t: any) => !t.display_mode || t.display_mode === "classic");
      const microtaskOffers = allTasks.filter((t: any) => t.display_mode === "microtask");
      const nullMode = allTasks.filter((t: any) => !t.display_mode);
      
      console.log("[task.tsx] offerTasks loaded", {
        total: allTasks.length,
        nullMode: nullMode.length,
        nullModeIds: nullMode.map((t: any) => t.id),
        classic: classicOffers.length,
        classicIds: classicOffers.map((t: any) => t.id),
        microtask: microtaskOffers.length,
        microtaskIds: microtaskOffers.map((t: any) => t.id),
        rawData: allTasks.map((t: any) => ({ id: t.id, display_mode: t.display_mode, title: t.title })),
      });
    } else if (offerTasks.error) {
      console.error("[task.tsx] offerTasks ERROR:", offerTasks.error);
    } else if (offerTasks.isLoading) {
      console.log("[task.tsx] offerTasks LOADING...");
    }
  }, [offerTasks.data, offerTasks.error, offerTasks.isLoading]);

  const displayCampaigns = useMemo(() => {
    return (campaigns.data || []).map(mapCampaignToDisplay);
  }, [campaigns.data]);

  // Map survey tasks (microtask mode only) to display format
  const displaySurveyTasks = useMemo(() => {
    return ((surveyTasks.data || []) as any[])
      .filter((t) => t.display_mode === "microtask")
      .map((t): DisplayCampaign => {
        const countries = t.countries?.length > 0 ? t.countries : [];
        const countryLabel = countries.length === 0 ? "Worldwide" : countries.join(", ");
        const countryFlag = countries.length === 0 ? "🌍" : "🇺🇸";
        
        // Map devices to display format
        let deviceLabel = "Any device";
        const devices = t.devices || [];
        if (devices.length > 0) {
          if (devices.includes("android") && devices.includes("ios") && !devices.includes("web")) {
            deviceLabel = "Mobile";
          } else if (devices.length === 1) {
            deviceLabel = devices[0] === "android" ? "Android" : devices[0] === "ios" ? "iOS" : "Web";
          } else {
            deviceLabel = devices.map((d: string) => 
              d === "android" ? "Android" : d === "ios" ? "iOS" : "Web"
            ).join(", ");
          }
        }

        return {
          id: `survey-${t.id}`,
          title: t.title,
          description: t.description || "Complete surveys and earn a fixed reward",
          reward: t.reward_amount,
          verification: "auto",
          featured: false,
          estimatedTime: t.estimated_minutes ? `${t.estimated_minutes} min` : "5-10 min",
          countryFlag,
          country: countryLabel,
          device: deviceLabel,
          slotsLeft: t.slots_left,
          category: "Survey",
          countries,
        };
      });
  }, [surveyTasks.data]);

  // Map offer tasks (microtask mode only) to display format
  const displayOfferTasks = useMemo(() => {
    return ((offerTasks.data || []) as any[])
      .filter((t) => t.display_mode === "microtask")
      .map((t): DisplayCampaign => {
        const countries = t.countries?.length > 0 ? t.countries : [];
        const countryLabel = countries.length === 0 ? "Worldwide" : countries.join(", ");
        const countryFlag = countries.length === 0 ? "🌍" : "🇺🇸";
        
        // Map devices to display format
        let deviceLabel = "Any device";
        const devices = t.devices || [];
        if (devices.length > 0) {
          if (devices.includes("android") && devices.includes("ios") && !devices.includes("web")) {
            deviceLabel = "Mobile";
          } else if (devices.length === 1) {
            deviceLabel = devices[0] === "android" ? "Android" : devices[0] === "ios" ? "iOS" : "Web";
          } else {
            deviceLabel = devices.map((d: string) => 
              d === "android" ? "Android" : d === "ios" ? "iOS" : "Web"
            ).join(", ");
          }
        }

        return {
          id: `offer-${t.id}`,
          title: t.title,
          description: t.description || "Complete this network offer for a fixed reward",
          reward: t.reward_amount,
          verification: "auto",
          featured: false,
          estimatedTime: t.estimated_minutes ? `${t.estimated_minutes} min` : "5-10 min",
          countryFlag,
          country: countryLabel,
          device: deviceLabel,
          slotsLeft: t.slots_left,
          category: "Network Offer",
          countries,
        };
      });
  }, [offerTasks.data]);

  // Combine all display campaigns (campaigns + microtask survey tasks + microtask offer tasks)
  const allDisplayCampaigns = useMemo(() => {
    return [...displayCampaigns, ...displaySurveyTasks, ...displayOfferTasks];
  }, [displayCampaigns, displaySurveyTasks, displayOfferTasks]);

  const categories = useMemo(
    () => [...new Set(allDisplayCampaigns.map((task) => task.category))],
    [allDisplayCampaigns],
  );
  const countries = useMemo(
    () => [...new Set(allDisplayCampaigns.flatMap((task) => task.countries))],
    [allDisplayCampaigns],
  );
  const devices = ["Any", "Android", "iOS", "Desktop"];

  const pending = (submissions.data ?? []).filter(
    (s) => s.status === "pending" || s.status === "appealed",
  ).length;
  const statusCounts = {
    pending,
    approved: (submissions.data ?? []).filter((s) => s.status === "approved").length,
    rejected: (submissions.data ?? []).filter((s) => s.status === "rejected").length,
  };

  const filtered = useMemo(() => {
    const result = allDisplayCampaigns.filter(
      (task) =>
        (!featured || task.featured) &&
        (!verification || task.verification === verification) &&
        (!selectedCategories.length || selectedCategories.includes(task.category)) &&
        (!selectedCountries.length ||
          task.countries.length === 0 ||
          task.countries.some((country) => selectedCountries.includes(country))) &&
        (!selectedDevices.length ||
          selectedDevices.includes("Any") ||
          selectedDevices.includes(task.device) ||
          (selectedDevices.includes("Any") && task.device !== "iOS")),
    );

    return [...result].sort((a, b) => {
      if (sort === "reward") return b.reward - a.reward;
      if (sort === "featured") return (b.featured ? 1 : 0) - (a.featured ? 1 : 0);
      return (b.featured ? 1 : 0) - (a.featured ? 1 : 0); // default: featured first
    });
  }, [
    allDisplayCampaigns,
    sort,
    featured,
    verification,
    selectedCategories,
    selectedCountries,
    selectedDevices,
  ]);

  const deferredFiltered = useDeferredValue(filtered);

  const activeFilters =
    Number(featured) +
    Number(Boolean(verification)) +
    selectedCategories.length +
    selectedCountries.length +
    selectedDevices.length;

  const applyFilters = (
    newFeatured: boolean,
    newVerification: "auto" | "proof" | null,
    newCategories: string[],
    newCountries: string[],
    newDevices: string[],
  ) => {
    // Close sheet first
    setOpen(false);
    // Apply filters in transition after animation completes
    setTimeout(() => {
      startTransition(() => {
        setFeatured(newFeatured);
        setVerification(newVerification);
        setSelectedCategories(newCategories);
        setSelectedCountries(newCountries);
        setSelectedDevices(newDevices);
        isFirstMountRef.current = false; // Disable stagger on subsequent updates
      });
    }, 200);
  };

  const resetFilters = () => {
    setOpen(false);
    setTimeout(() => {
      startTransition(() => {
        setFeatured(false);
        setVerification(null);
        setSelectedCategories([]);
        setSelectedCountries([]);
        setSelectedDevices([]);
      });
    }, 200);
  };
  
  // Handle task card click (for survey/offer tasks in microtask mode)
  const handleTaskClick = (campaign: DisplayCampaign) => {
    setSelectedTask(campaign);
    setTaskDialogOpen(true);
  };
  
  // Handle task start from dialog
  const handleTaskStart = async () => {
    if (!selectedTask) return;
    
    setTaskStarting(true);
    try {
      // Extract real task ID (remove prefix)
      const isSurvey = selectedTask.id.startsWith("survey-");
      const isOffer = selectedTask.id.startsWith("offer-");
      const taskId = selectedTask.id.replace(/^(survey|offer)-/, "");
      
      if (isSurvey) {
        const result = await startSurveyTask({ data: { taskId } });
        if (result.url) {
          window.open(result.url, "_blank");
          toast.success("Survey opened! Complete it to earn your reward.");
        } else {
          toast.error("Could not start survey");
        }
      } else if (isOffer) {
        const result = await startOfferTask({ data: { taskId } });
        if (result.url) {
          window.open(result.url, "_blank");
          toast.success("Offer opened! Complete it to earn your reward.");
        } else {
          toast.error("Could not start offer");
        }
      }
      
      setTaskDialogOpen(false);
    } catch (error) {
      console.error("Failed to start task:", error);
      toast.error(error instanceof Error ? error.message : "Failed to start task");
    } finally {
      setTaskStarting(false);
    }
  };

  return (
    <AppShell subtitle="Tasks" mainClass="page-fade-in">
      <SectionHeading
        variant="ribbon"
        size="page"
        icon={Grid2X2}
        iconSrc="/icons/icon-your-task.webp"
        title="Microtasks"
        subtitle="Complete simple tasks posted by advertisers and earn rewards."
        className="mb-2"
      />

      <div className="mt-3 grid grid-cols-2 divide-x divide-primary-foreground/15 rounded-3xl bg-jade-gradient p-2 text-primary-foreground shadow-lift">
        <button
          className="flex min-w-0 items-center gap-2 rounded-2xl p-3 text-left transition-transform active:scale-[0.98]"
          onClick={() => listRef.current?.scrollIntoView({ behavior: "smooth" })}
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gold/20 text-gold">
            <ListChecks className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <b className="block truncate whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider opacity-75">
              Available
            </b>
            <span className="block truncate whitespace-nowrap text-lg font-extrabold">
              {campaigns.isPending ? "..." : filtered.length}
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-primary-foreground/60" />
        </button>
        <Link
          to="/my-submissions"
          className="flex min-w-0 items-center gap-2 rounded-2xl p-3 transition-transform active:scale-[0.98]"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gold/20 text-gold">
            <Check className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <b className="block truncate whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider opacity-75">
              My submissions
            </b>
            <span className="flex items-center gap-1.5 whitespace-nowrap text-lg font-extrabold">
              <span>{submissions.isPending ? "..." : pending}</span>
              <span className="rounded-full bg-gold/25 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gold">
                pending
              </span>
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-primary-foreground/60" />
        </Link>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <div className="flex min-w-0 flex-1 rounded-full bg-background-alt p-1">
          {(
            [
              ["all", Grid2X2, "All tasks"],
              ["reward", ArrowDownUp, "Highest reward"],
              ["featured", Star, "Featured"],
            ] as const
          ).map(([value, Icon, label]) => (
            <button
              key={value}
              onClick={() => setSort(value)}
              className={cn(
                "flex min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-2 py-2 text-[11px] font-semibold",
                sort === value && "bg-primary text-primary-foreground",
              )}
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
        <button
          aria-label="Open filters"
          onClick={() => setOpen(true)}
          className="relative grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-card"
        >
          <SlidersHorizontal className="size-4" />
          {activeFilters > 0 && (
            <span className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full bg-gold text-[10px] font-bold text-gold-foreground">
              {activeFilters}
            </span>
          )}
        </button>
      </div>

      {/* Survey Tasks Section - Classic Mode Only */}
      {surveyTasks.data && surveyTasks.data.filter((t: any) => !t.display_mode || t.display_mode === "classic").length > 0 && (
        <>
          <div className="mt-5">
            <SectionHeading
              variant="ribbon"
              icon={FileText}
              iconSrc="/icons/icon-task-checklist.webp"
              title="Quick Surveys"
              subtitle="Complete surveys instantly — no proof required"
            />
          </div>
          
          {surveyTasks.isPending ? (
            <div className="mt-3 space-y-3">
              <Skeleton className="h-32 rounded-2xl" />
            </div>
          ) : (
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {surveyTasks.data.filter((t: any) => !t.display_mode || t.display_mode === "classic").map((task: any) => (
                <SurveyTaskCard key={task.id} task={task} />
              ))}
            </div>
          )}
        </>
      )}

      {/* Offer Tasks Section - Classic Mode Only */}
      {offerTasks.data && offerTasks.data.filter((t: any) => !t.display_mode || t.display_mode === "classic").length > 0 && (
        <>
          <div className="mt-5">
            <SectionHeading
              variant="ribbon"
              icon={Grid2X2}
              iconSrc="/icons/icon-offers.webp"
              title="Network Offers"
              subtitle="Complete partner offers with fixed rewards — no proof required"
            />
          </div>
          
          {offerTasks.isPending ? (
            <div className="mt-3 space-y-3">
              <Skeleton className="h-32 rounded-2xl" />
            </div>
          ) : (
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {offerTasks.data.filter((t: any) => !t.display_mode || t.display_mode === "classic").map((task: any) => (
                <OfferTaskCard key={task.id} task={task} />
              ))}
            </div>
          )}
        </>
      )}

      <div ref={listRef} className="mt-5 flex items-end justify-between">
        <SectionHeading
          variant="ribbon"
          icon={ListChecks}
          iconSrc="/icons/icon-task-checklist.webp"
          title="Available Tasks"
        />
        <span className="mb-3 text-xs text-muted-foreground">
          {campaigns.isPending ? "..." : filtered.length} tasks
        </span>
      </div>

      {campaigns.isPending ? (
        <div className="mt-3 space-y-3">
          <Skeleton className="h-32 rounded-2xl" />
          <Skeleton className="h-32 rounded-2xl" />
        </div>
      ) : campaigns.isError ? (
        <p className="surface-card mt-3 p-4 text-sm text-destructive">Couldn't load campaigns.</p>
      ) : filtered.length === 0 ? (
        <p className="surface-card mt-3 p-4 text-center text-sm text-muted-foreground">
          No tasks match your filters. Try adjusting your search.
        </p>
      ) : (
        <ol
          className={cn("space-y-3", isFirstMountRef.current && "stagger-children")}
          data-testid="microtask-list"
        >
          {deferredFiltered.map((campaign) => (
            <li key={campaign.id}>
              <TaskCard campaign={campaign} onTaskClick={handleTaskClick} />
            </li>
          ))}
          {/* Advertiser promotion card */}
          <li>
            <Link to="/advertiser/create" className="surface-card flex items-center gap-3 p-4">
              <span className="grid size-10 place-items-center rounded-xl bg-jade-gradient text-primary-foreground">
                <Star className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <b className="block text-sm">Want your offer here?</b>
                <span className="text-xs text-muted-foreground">Become an advertiser</span>
              </span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
          </li>
        </ol>
      )}

      <Link to="/my-submissions" className="surface-card mt-4 flex items-center gap-3 p-4">
        <span className="grid size-10 place-items-center rounded-xl bg-gold/15 text-gold-dark">
          <Plane className="size-4" />
        </span>
        <span className="min-w-0">
          <b className="block">My Submissions</b>
          <span className="text-xs text-muted-foreground">
            {statusCounts.pending} pending • {statusCounts.approved} approved •{" "}
            {statusCounts.rejected} rejected
          </span>
        </span>
        <ChevronRight className="ml-auto size-4 text-muted-foreground" />
      </Link>

      <TaskFilterSheet
        open={open}
        onOpenChange={setOpen}
        featured={featured}
        verification={verification}
        selectedCategories={selectedCategories}
        selectedCountries={selectedCountries}
        selectedDevices={selectedDevices}
        categories={categories}
        countries={countries}
        devices={devices}
        filteredCount={filtered.length}
        onApply={applyFilters}
        onReset={resetFilters}
      />
      
      {/* Task Detail Dialog for survey/offer tasks */}
      {selectedTask && (
        <TaskDetailDialog
          open={taskDialogOpen}
          onOpenChange={setTaskDialogOpen}
          task={{
            id: selectedTask.id,
            title: selectedTask.title,
            description: selectedTask.description,
            reward: selectedTask.reward,
            estimatedTime: selectedTask.estimatedTime,
            country: selectedTask.country,
            countryFlag: selectedTask.countryFlag,
            device: selectedTask.device,
            slotsLeft: selectedTask.slotsLeft,
            steps: (surveyTasks.data || []).concat(offerTasks.data || [])
              .find((t: any) => 
                selectedTask.id === `survey-${t.id}` || 
                selectedTask.id === `offer-${t.id}`
              )?.steps || [],
            type: selectedTask.id.startsWith("survey-") ? "survey" : "offer",
          }}
          onStart={handleTaskStart}
          starting={taskStarting}
        />
      )}
    </AppShell>
  );
}

function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm font-semibold">{label}</span>
      {children}
    </div>
  );
}

function ChipGroup({
  label,
  options,
  selected,
  toggle,
}: {
  label: string;
  options: string[];
  selected: string[];
  toggle: (value: string) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-semibold">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option}
            onClick={() => toggle(option)}
            className={cn(
              "rounded-full border border-border px-3 py-1.5 text-xs transition-colors",
              selected.includes(option) && "border-primary bg-primary text-primary-foreground",
            )}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

type TaskFilterSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  featured: boolean;
  verification: "auto" | "proof" | null;
  selectedCategories: string[];
  selectedCountries: string[];
  selectedDevices: string[];
  categories: string[];
  countries: string[];
  devices: string[];
  filteredCount: number;
  onApply: (
    featured: boolean,
    verification: "auto" | "proof" | null,
    categories: string[],
    countries: string[],
    devices: string[],
  ) => void;
  onReset: () => void;
};

function TaskFilterSheet({
  open,
  onOpenChange,
  featured: initialFeatured,
  verification: initialVerification,
  selectedCategories: initialCategories,
  selectedCountries: initialCountries,
  selectedDevices: initialDevices,
  categories,
  countries,
  devices,
  filteredCount,
  onApply,
  onReset,
}: TaskFilterSheetProps) {
  // Local draft state
  const [draftFeatured, setDraftFeatured] = useState(initialFeatured);
  const [draftVerification, setDraftVerification] = useState(initialVerification);
  const [draftCategories, setDraftCategories] = useState(initialCategories);
  const [draftCountries, setDraftCountries] = useState(initialCountries);
  const [draftDevices, setDraftDevices] = useState(initialDevices);

  // Sync draft state when parent state changes
  useMemo(() => {
    setDraftFeatured(initialFeatured);
    setDraftVerification(initialVerification);
    setDraftCategories(initialCategories);
    setDraftCountries(initialCountries);
    setDraftDevices(initialDevices);
  }, [initialFeatured, initialVerification, initialCategories, initialCountries, initialDevices]);

  const toggle = (value: string, current: string[], setter: (next: string[]) => void) =>
    setter(
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );

  const handleApply = () => {
    onApply(draftFeatured, draftVerification, draftCategories, draftCountries, draftDevices);
  };

  const handleReset = () => {
    setDraftFeatured(false);
    setDraftVerification(null);
    setDraftCategories([]);
    setDraftCountries([]);
    setDraftDevices([]);
    onReset();
  };

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) {
      // Discard draft changes on close
      setDraftFeatured(initialFeatured);
      setDraftVerification(initialVerification);
      setDraftCategories(initialCategories);
      setDraftCountries(initialCountries);
      setDraftDevices(initialDevices);
    }
    onOpenChange(newOpen);
  };

  return (
    <AppBottomSheet
      open={open}
      onOpenChange={handleOpenChange}
      title="Filter tasks"
      footer={
        <div className="flex w-full gap-2">
          <Button variant="ghost" onClick={handleReset}>
            Reset
          </Button>
          <Button variant="jade" className="flex-1" onClick={handleApply}>
            Show {filteredCount} tasks
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <FilterRow label="Featured tasks">
          <Switch checked={draftFeatured} onCheckedChange={setDraftFeatured} />
        </FilterRow>
        <FilterRow label="Auto verified">
          <Switch
            checked={draftVerification === "auto"}
            onCheckedChange={(checked) => setDraftVerification(checked ? "auto" : null)}
          />
        </FilterRow>
        <FilterRow label="Proof required">
          <Switch
            checked={draftVerification === "proof"}
            onCheckedChange={(checked) => setDraftVerification(checked ? "proof" : null)}
          />
        </FilterRow>
        <ChipGroup
          label="Categories"
          options={categories}
          selected={draftCategories}
          toggle={(v) => toggle(v, draftCategories, setDraftCategories)}
        />
        <ChipGroup
          label="Countries"
          options={countries}
          selected={draftCountries}
          toggle={(v) => toggle(v, draftCountries, setDraftCountries)}
        />
        <ChipGroup
          label="Devices"
          options={devices}
          selected={draftDevices}
          toggle={(v) => toggle(v, draftDevices, setDraftDevices)}
        />
      </div>
    </AppBottomSheet>
  );
}
