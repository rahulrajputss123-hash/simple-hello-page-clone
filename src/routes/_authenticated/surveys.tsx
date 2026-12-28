/**
 * Surveys Page - See All
 * 
 * 3-column grid showing all available surveys with load more pagination.
 */

import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Star, ExternalLink, Coins, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/States";
import { SectionHeading } from "@/components/SectionHeading";
import { fetchSurveysList } from "@/lib/surveys/surveys-home.functions";
import { SURVEY_PROVIDER_IMAGES, SURVEY_PROVIDER_NAMES, SURVEY_PROVIDER_COLORS } from "@/lib/surveys/survey-ui-config";
import { useState } from "react";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/surveys")({
  component: SurveysPage,
});

type Survey = {
  id: string;
  network: "cpxresearch" | "theoremreach" | "timewall" | "rapidoreach";
  title: string;
  payoutCoins: number;
  loi: number;
  rating?: number | undefined;
  entryLink: string;
};

function SurveysPage() {
  const fetchSurveys = useServerFn(fetchSurveysList);
  const [visibleCount, setVisibleCount] = useState(9); // 3x3 grid

  const { data, isLoading } = useQuery({
    queryKey: ["surveys-all"],
    queryFn: () => fetchSurveys({ data: {} as never }),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const allSurveys: Survey[] = (data?.surveys ?? []) as Survey[];
  const [networkFilter, setNetworkFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"default" | "pay" | "time">("default");

  // Only offer filter chips for networks that actually have surveys right now.
  const availableNetworks = Array.from(new Set(allSurveys.map((s) => s.network)));
  const activeFilter = availableNetworks.includes(networkFilter as Survey["network"]) ? networkFilter : "all";

  let surveys = activeFilter === "all" ? allSurveys : allSurveys.filter((s) => s.network === activeFilter);
  if (sortBy === "pay") surveys = [...surveys].sort((a, b) => b.payoutCoins - a.payoutCoins);
  else if (sortBy === "time") surveys = [...surveys].sort((a, b) => a.loi - b.loi);
  
  // Insert Timewall cards at specific positions for grid view
  const surveysWithTimewallCards = [...surveys];
  
  // Add Timewall card in middle (after 5th survey, position 5)
  if (surveys.length >= 5) {
    const timewallMiddle = surveys.find(s => s.network === "timewall" && s.id.includes("wall"));
    if (timewallMiddle) {
      // Clone with different ID for middle position
      surveysWithTimewallCards.splice(5, 0, {
        ...timewallMiddle,
        id: "timewall-wall-middle"
      });
    }
  }
  
  const displaySurveys = surveysWithTimewallCards.slice(0, visibleCount);
  const hasMore = visibleCount < surveysWithTimewallCards.length;

  const handleLoadMore = () => {
    setVisibleCount((prev) => prev + 9);
  };

  return (
    <div className="space-y-4 p-4">
      {/* Header */}
      <SectionHeading
        variant="ribbon"
        size="page"
        iconSrc="/icons/icon-survey.webp"
        icon={Star}
        title="All Surveys"
      />

      {surveys.length > 0 && !isLoading && (
        <p className="text-sm text-muted-foreground">
          {surveysWithTimewallCards.length} {surveysWithTimewallCards.length === 1 ? "survey" : "surveys"} available
        </p>
      )}

      {/* Filter + sort */}
      {!isLoading && allSurveys.length > 0 && (
        <div className="space-y-2">
          {availableNetworks.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {["all", ...availableNetworks].map((n) => (
                <button
                  key={n}
                  onClick={() => {
                    setNetworkFilter(n);
                    setVisibleCount(9);
                  }}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    activeFilter === n ? "bg-primary text-primary-foreground" : "bg-background text-foreground",
                  )}
                >
                  {n === "all" ? "All" : SURVEY_PROVIDER_NAMES[n] || n}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            {(
              [
                ["default", "Recommended"],
                ["pay", "Highest pay"],
                ["time", "Shortest"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => {
                  setSortBy(key);
                  setVisibleCount(9);
                }}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  sortBy === key ? "bg-primary text-primary-foreground" : "bg-background text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Grid */}
      {isLoading && <SurveyGridSkeleton />}

      {!isLoading && surveys.length === 0 && (
        <EmptyState
          icon={Star}
          title="No surveys available"
          description="Complete your survey profile and check back in a few minutes. New surveys appear all day."
        />
      )}

      {!isLoading && surveys.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-3">
            {displaySurveys.map((survey: Survey) => (
              <SurveyGridCard key={survey.id} survey={survey} />
            ))}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-4">
              <Button onClick={handleLoadMore} variant="outline">
                Load More
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SurveyGridCard({ survey }: { survey: Survey }) {
  const [imageBroken, setImageBroken] = useState(false);

  const handleClick = () => {
    window.open(survey.entryLink, "_blank", "noopener,noreferrer");
  };

  const providerImage = SURVEY_PROVIDER_IMAGES[survey.network];
  const providerName = SURVEY_PROVIDER_NAMES[survey.network] || survey.network;
  const providerColors = SURVEY_PROVIDER_COLORS[survey.network];

  // Timewall wall card - now shows coins, time, and rating like regular surveys
  if (survey.network === "timewall" && survey.id.includes("wall")) {
    return (
      <button
        onClick={handleClick}
        className="group relative flex h-full min-h-[180px] flex-col gap-2 overflow-hidden rounded-2xl p-3 text-left transition-transform active:scale-[0.98]"
        style={{
          background: `linear-gradient(to bottom, ${providerColors.bg}, white)`,
          border: `1px solid ${providerColors.border}`,
        }}
      >
        {/* Provider chip */}
        <div className="absolute right-2 top-2 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-full bg-white px-1.5 py-0.5 shadow-sm">
          {providerImage && !imageBroken ? (
            <>
              <img
                src={providerImage}
                alt={providerName}
                className="h-5 w-5 shrink-0 object-contain"
                onError={() => setImageBroken(true)}
              />
              <span 
                className="text-[9px] font-semibold text-foreground"
                style={{
                  maxWidth: "14ch",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {providerName}
              </span>
            </>
          ) : (
            <span 
              className="text-[9px] font-semibold text-foreground"
              style={{
                maxWidth: "14ch",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {providerName}
            </span>
          )}
        </div>

        <div className="mt-4 flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="text-sm font-medium">{survey.title}</div>
          
          {/* Coins and Time row */}
          <div className="mt-2 flex max-w-full min-w-0 flex-wrap items-center gap-1 text-xs">
            <div className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px]">
              <Coins className="h-2.5 w-2.5 text-amber-600 sm:h-3 sm:w-3" />
              <span className="font-semibold text-amber-700">{survey.payoutCoins}</span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-blue-100 px-1.5 py-0.5 text-[11px]">
              <Clock className="h-2.5 w-2.5 text-blue-600 sm:h-3 sm:w-3" />
              <span className="font-semibold text-blue-700">{survey.loi}m</span>
            </div>
          </div>

          {/* Rating stars */}
          {survey.rating !== undefined && (
            <div className="mt-1.5 flex items-center gap-0.5">
              {[...Array(5)].map((_, i) => (
                <Star
                  key={i}
                  className={cn(
                    "h-3 w-3",
                    i < Math.floor(survey.rating!)
                      ? "fill-amber-400 text-amber-400"
                      : "text-gray-300"
                  )}
                />
              ))}
            </div>
          )}
          
          <Button size="sm" className="mt-auto w-full text-xs">
            Open
            <ExternalLink className="ml-1 h-3 w-3" />
          </Button>
        </div>
      </button>
    );
  }

  // Regular survey card
  return (
    <button
      onClick={handleClick}
      className="group relative flex h-full min-h-[180px] flex-col gap-2 overflow-hidden rounded-2xl p-3 text-left transition-transform active:scale-[0.98]"
      style={{
        background: `linear-gradient(to bottom, ${providerColors.bg}, white)`,
        border: `1px solid ${providerColors.border}`,
      }}
    >
      {/* Provider chip with logo + short name */}
      <div className="absolute right-2 top-2 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-full bg-white px-1.5 py-0.5 shadow-sm">
        {providerImage && !imageBroken ? (
          <>
            <img
              src={providerImage}
              alt={providerName}
              className="h-5 w-5 shrink-0 object-contain"
              onError={() => setImageBroken(true)}
            />
            <span 
              className="text-[9px] font-semibold text-foreground"
              style={{
                maxWidth: "14ch",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {providerName}
            </span>
          </>
        ) : (
          <span 
            className="text-[9px] font-semibold text-foreground"
            style={{
              maxWidth: "14ch",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {providerName}
          </span>
        )}
      </div>

      <div className="mt-6 flex min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        {/* Reward - dark color */}
        <div className="flex items-baseline gap-1">
          <span className="text-2xl font-bold leading-none" style={{ color: "#0F3D3A" }}>
            {survey.payoutCoins}
          </span>
          <span className="text-xs text-muted-foreground">coins</span>
        </div>

        {/* Meta - no wrap */}
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground" style={{ whiteSpace: "nowrap" }}>
          <span>{survey.loi} min</span>
          {survey.rating != null && survey.rating > 0 && (
            <>
              <span>•</span>
              <div className="flex items-center gap-0.5">
                <Star className="h-3 w-3 fill-yellow-400 text-yellow-400" />
                <span>{survey.rating.toFixed(1)}</span>
              </div>
            </>
          )}
        </div>

        {/* Button */}
        <Button size="sm" className="mt-auto w-full text-xs">
          Start
          <ExternalLink className="ml-1 h-3 w-3" />
        </Button>
      </div>
    </button>
  );
}

function SurveyGridSkeleton() {
  return (
    <div className="grid grid-cols-3 gap-3">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
        <Skeleton key={i} className="h-40 w-full rounded-2xl" />
      ))}
    </div>
  );
}
