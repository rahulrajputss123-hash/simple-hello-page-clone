/**
 * Surveys Section - Home Page
 * 
 * Displays survey cards from CPX Research, TheoremReach, and Timewall.
 * Horizontal scroll row showing SURVEY_CARDS_VISIBLE cards with peek.
 */

import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useInView } from "react-intersection-observer";
import { Star, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/States";
import { Link } from "@tanstack/react-router";
import { SectionHeading } from "@/components/SectionHeading";
import { fetchSurveysList } from "@/lib/surveys/surveys-home.functions";
import { 
  SURVEY_CARDS_VISIBLE, 
  SURVEY_PROVIDER_IMAGES,
  SURVEY_PROVIDER_NAMES,
  SURVEY_PROVIDER_COLORS
} from "@/lib/surveys/survey-ui-config";
import { useState } from "react";

type Survey = {
  id: string;
  network: "cpxresearch" | "theoremreach" | "timewall" | "rapidoreach";
  title: string;
  payoutCoins: number; // Already converted with multiplier
  loi: number; // Minutes
  rating?: number | undefined; // 0-5, explicit undefined for exactOptionalPropertyTypes
  entryLink: string;
};

type NetworkStatus = {
  network: string;
  ok: boolean;
  count: number;
  reason?: string;
  httpStatus?: number;
};

export function SurveysSection() {
  const { ref, inView } = useInView({
    triggerOnce: true,
    // Only when the section is actually on screen: this call hits external survey APIs per user.
    rootMargin: "0px",
    threshold: 0.1,
  });

  const fetchSurveys = useServerFn(fetchSurveysList);

  const { data, isLoading } = useQuery({
    queryKey: ["surveys-home-feed"],
    queryFn: () => fetchSurveys({ data: {} as never }),
    enabled: inView,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const surveys = data?.surveys ?? [];
  const displaySurveys = surveys.slice(0, 8); // Max 8 on home

  return (
    <section ref={ref} className="space-y-3">
      <SectionHeading
        variant="ribbon"
        iconSrc="/icons/icon-survey.webp"
        icon={Star}
        title="Featured Surveys"
        action={
          surveys.length > 0 ? (
            <Link
              to="/surveys"
              className="text-sm font-medium text-primary hover:underline"
            >
              See all
            </Link>
          ) : null
        }
      />

      {isLoading && <SurveysSkeleton />}

      {!isLoading && surveys.length === 0 && (
        <EmptyState
          icon={Star}
          title="No surveys available"
          description="Check back later for new surveys"
        />
      )}

      {!isLoading && surveys.length > 0 && (
        <div className="relative -mx-4 overflow-x-auto px-4">
          <div className="flex gap-3" style={{ width: "max-content" }}>
            {displaySurveys.map((survey: Survey) => (
              <div
                key={survey.id}
                style={{
                  width: `calc((100vw - 2rem - ${(SURVEY_CARDS_VISIBLE - 0.5) * 0.75}rem) / ${SURVEY_CARDS_VISIBLE})`,
                  minWidth: "140px",
                  maxWidth: "200px",
                }}
              >
                <SurveyCard survey={survey} />
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function SurveyCard({ survey }: { survey: Survey }) {
  const [imageBroken, setImageBroken] = useState(false);

  const handleClick = () => {
    window.open(survey.entryLink, "_blank", "noopener,noreferrer");
  };

  const providerImage = SURVEY_PROVIDER_IMAGES[survey.network];
  const providerName = SURVEY_PROVIDER_NAMES[survey.network] || survey.network;
  const providerColors = SURVEY_PROVIDER_COLORS[survey.network];

  // Timewall wall card
  if (survey.network === "timewall" && survey.id === "timewall-wall") {
    return (
      <button
        onClick={handleClick}
        className="group relative flex h-full min-h-[180px] flex-col gap-2.5 overflow-hidden rounded-2xl p-3 text-left transition-transform active:scale-[0.98]"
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
                loading="lazy"
                decoding="async"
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

        {/* Content */}
        <div className="mt-4 flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="text-sm font-medium">Timewall Surveys</div>
          <div className="text-xs text-muted-foreground">Browse more surveys</div>
          
          {/* Open button */}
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
              loading="lazy"
              decoding="async"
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

      {/* Content */}
      <div className="mt-6 flex min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        {/* Reward - large, dark color */}
        <div className="flex items-baseline gap-1">
          <span className="text-2xl font-bold leading-none" style={{ color: "#0F3D3A" }}>
            {survey.payoutCoins}
          </span>
          <span className="text-xs text-muted-foreground">coins</span>
        </div>

        {/* Meta: LOI and Rating - no wrap */}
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

        {/* Start button */}
        <Button size="sm" className="mt-auto w-full text-xs">
          Start
          <ExternalLink className="ml-1 h-3 w-3" />
        </Button>
      </div>
    </button>
  );
}

function SurveysSkeleton() {
  return (
    <div className="relative -mx-4 overflow-x-auto px-4">
      <div className="flex gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className="h-40 shrink-0 rounded-2xl"
            style={{
              width: `calc((100vw - 2rem - ${(SURVEY_CARDS_VISIBLE - 0.5) * 0.75}rem) / ${SURVEY_CARDS_VISIBLE})`,
              minWidth: "140px",
              maxWidth: "200px",
            }}
          />
        ))}
      </div>
    </div>
  );
}
