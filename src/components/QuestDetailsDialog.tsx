import { OfferwallFrame } from "@/components/OfferwallFrame";
import { AlertTriangle, ArrowUpRight, Check, ChevronDown, ExternalLink, Info, Loader2, Play, Send, Timer } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { AppBottomSheet } from "@/components/AppBottomSheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatReward } from "@/lib/format-reward";
import { SURVEY_PROVIDER_NAMES } from "@/lib/surveys/survey-ui-config";
import { checkInToday, getNetworkQuestProgress, openQuestNetwork, fetchSurveyFeed, startSurveyQuest, getSurveyQuestProgress, startVideoStep, submitVideoCode } from "@/lib/quests.functions";
import {
  deriveQuestView,
  QUEST_ACCENTS,
  type QuestCardQuest,
  type QuestSessionView,
} from "@/lib/quest-view";
import { useCheckinHeartbeat } from "@/hooks/useCheckinHeartbeat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActiveTimeProgress } from "@/components/ActiveTimeProgress";
import { useServerFn } from "@tanstack/react-start";

/** 1000 coins = $1. Survey quests show coins, like the survey cards elsewhere. */
const toCoins = (usd: number) => Math.round(usd * 1000);

/** A closed-by-default box: long lists and rules stay out of the way until tapped. */
function Collapsible({
  title,
  danger = false,
  testId,
  children,
}: {
  title: string;
  danger?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <details
      className={`group rounded-2xl border ${danger ? "border-destructive/30 bg-destructive/5" : "border-border bg-card"}`}
      data-testid={testId}
    >
      <summary
        className={`flex cursor-pointer list-none items-center justify-between gap-2 p-3 text-sm font-bold ${danger ? "text-destructive" : ""}`}
      >
        {title}
        <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}

/**
 * Pre-start confirmation sheet for Starter Quests.
 *
 * Quest cards used to fire the mutation (and open the external URL) straight
 * from the card tap. This gates that behind an explicit Continue, mirroring how
 * Featured Offers gate on OfferDetailsDialog. Nothing external happens until
 * `onContinue` runs.
 */
export function QuestDetailsDialog({
  quest,
  active,
  credited = false,
  open,
  onOpenChange,
  onContinue,
  isSubmitting,
  activeTimeQuestKey,
  activeTimeProgress,
}: {
  quest: QuestCardQuest | null;
  /** Active session for this quest, used to show existing progress. */
  active?: QuestSessionView | undefined;
  credited?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContinue: () => void;
  isSubmitting?: boolean;
  activeTimeQuestKey?: string | null;
  activeTimeProgress?: { last_ping_token: string; total_seconds: number; today_seconds: number } | null;
}) {
  const accent = quest ? (QUEST_ACCENTS[quest.quest_type] ?? QUEST_ACCENTS.ads) : null;
  const view = quest ? deriveQuestView(quest, active, credited, activeTimeProgress) : null;
  const started = Boolean(view && view.progress > 0);
  const [checkinSubmitting, setCheckinSubmitting] = useState(false);
  
  // Video quest code submission
  const [videoCode, setVideoCode] = useState("");
  const [videoCodeSubmitting, setVideoCodeSubmitting] = useState(false);
  const submitCode = useServerFn(submitVideoCode);
  const queryClient = useQueryClient();

  const handleVideoCodeSubmit = async () => {
    if (!quest || !view || videoCode.trim().length < 3) return;
    
    setVideoCodeSubmitting(true);
    try {
      const result = await submitCode({
        data: {
          questKey: quest.key,
          stepIndex: view.progress,
          code: videoCode.trim(),
        },
      });

      if ("success" in result && result.success) {
        toast.success(result.message || "Code verified! Reward credited.");
        setVideoCode("");
        
        // Refresh quest data
        await queryClient.invalidateQueries({ queryKey: ["quests-active"] });
        await queryClient.invalidateQueries({ queryKey: ["quest-sessions"] });
        
        // Close dialog if quest is complete
        if (result.quest_complete) {
          onOpenChange(false);
        }
      } else if ("error" in result) {
        toast.error(result.error);
      }
    } catch (error: any) {
      console.error("Video code submission failed:", error);
      toast.error(error.message || "Failed to submit code");
    } finally {
      setVideoCodeSubmitting(false);
    }
  };

  const fetchNetworkProgress = useServerFn(getNetworkQuestProgress);
  const fetchSurveyProgress = useServerFn(getSurveyQuestProgress);
  const networkProgress = useQuery({
    queryKey: ["network-quest-progress", quest?.key],
    queryFn: () => fetchNetworkProgress({ data: { questKey: quest!.key } }),
    enabled: open && !credited && quest?.quest_type === "network",
  });
  const surveyProgress = useQuery({
    queryKey: ["survey-progress", quest?.key],
    queryFn: () => fetchSurveyProgress({ data: { questKey: quest!.key } }),
    enabled: open && !credited && quest?.quest_type === "survey",
  });

  // Checkin quest specific: detect if today is incomplete
  const isCheckin = quest?.quest_type === "checkin";
  const todayIncomplete = isCheckin && active && !credited && (() => {
    const completedDays = active.checkin_days?.filter((d) => d.completed_at) ?? [];
    const todayDay = active.checkin_days?.find((d, idx) => idx === completedDays.length);
    return !todayDay?.completed_at;
  })();

  // Start heartbeat for checkin quests (only when dialog is open and day incomplete)
  const heartbeat = useCheckinHeartbeat({
    questKey: quest?.key ?? "",
    enabled: Boolean(isCheckin && open && todayIncomplete),
    onDayComplete: () => {
      // Refresh the quest data
      onOpenChange(false);
    },
  });

  const ctaLabel = !quest
    ? "Start Quest"
    : isSubmitting
      ? "Opening…"
      : checkinSubmitting
        ? "Checking In…"
        : quest.quest_type === "ads"
          ? "Watch Ads"
          : quest.quest_type === "survey"
            ? started
              ? "View Surveys"
              : "Start Quest"
          : quest.quest_type === "shortlink"
            ? started
              ? "Continue"
              : "Start Quest"
            : quest.quest_type === "checkin"
              ? quest.required_active_seconds === 0
                ? "Check In"
                : "Keep App Open"
              : quest.quest_type === "feed_ptc" ||
                  quest.quest_type === "feed_shortlink" ||
                  quest.quest_type === "feed_article"
                ? "Start"
                : quest.quest_type === "timed_ptc"
                  ? started
                    ? "Continue"
                    : "Start Quest"
                  : quest.quest_type === "sponsor_ptc"
                    ? started
                      ? "Continue"
                      : "Start Quest"
                    : quest.quest_type === "video"
                      ? started
                        ? "Continue"
                        : "Start Quest"
                    : quest.quest_type === "active_time"
                      ? credited
                        ? "Reward Credited"
                    : "Claim Reward"
                  : "Complete Locker";

  const handleCheckinTap = async () => {
    if (!quest || quest.required_active_seconds !== 0) return;
    setCheckinSubmitting(true);
    try {
      await checkInToday({ questKey: quest.key });
      onOpenChange(false);
    } catch (error) {
      console.error("Check-in failed:", error);
    } finally {
      setCheckinSubmitting(false);
    }
  };

  if (!open || !quest) return null;

  // Use yourReward (resolved for user's country) instead of reward_amount for completion bonus
  const completionBonus = (quest as any).yourReward ?? quest.reward_amount;
  const isTier1User = (quest as any).yourReward && (quest as any).yourReward > quest.reward_amount;

  const totalReward: number = (() => {
                if (quest.quest_type === "ads") {
                  return completionBonus;
                }
                if (quest.quest_type === "survey") {
                  // Survey quests: step rewards + completion bonus
                  const requiredSurveys = quest.required_surveys ?? 5;
                  const stepReward = quest.step_reward ?? 0;
                  const totalStepRewards = requiredSurveys * stepReward;
                  return totalStepRewards + completionBonus;
                }
                if (quest.quest_type === "network") {
                  // Network quests: sum all step rewards + completion bonus
                  const requiredCount = quest.required_count ?? 3;
                  const baseReward = quest.step_reward ?? 0;
                  const customRewards = quest.step_rewards ?? [];
                  let totalStepRewards = 0;
                  for (let i = 0; i < requiredCount; i++) {
                    totalStepRewards += customRewards[i] !== undefined ? customRewards[i] : baseReward;
                  }
                  return totalStepRewards + completionBonus;
                }
                if (quest.quest_type === "feed_ptc" || quest.quest_type === "feed_shortlink" || quest.quest_type === "feed_article") {
                  // Feed quests: sum all step rewards + completion bonus
                  const stepsCount = quest.steps_count ?? 10;
                  const baseReward = quest.step_reward ?? 0;
                  const customRewards = quest.step_rewards ?? [];
                  let totalStepRewards = 0;
                  for (let i = 0; i < stepsCount; i++) {
                    totalStepRewards += customRewards[i] !== undefined ? customRewards[i] : baseReward;
                  }
                  return totalStepRewards + completionBonus;
                }
                // Step-based quests: show total reward
                const stepCount = quest.quest_type === "shortlink" 
                  ? quest.shortlink_steps.length 
                  : quest.quest_type === "checkin"
                    ? quest.total_days ?? 3
                    : quest.locker_urls.length;
                const baseReward = quest.step_reward ?? 0;
                const customRewards = quest.step_rewards ?? [];
                let totalStepRewards = 0;
                for (let i = 0; i < stepCount; i++) {
                  totalStepRewards += customRewards[i] !== undefined ? customRewards[i] : baseReward;
                }
                return totalStepRewards + completionBonus;
  })();
  const heroTotal = view?.total ?? 0;
  const liveDone =
    quest.quest_type === "network"
      ? networkProgress.data?.done
      : quest.quest_type === "survey"
        ? surveyProgress.data?.completed
        : undefined;
  const heroDone = Math.max(0, Math.min(heroTotal, Math.floor(credited ? heroTotal : (liveDone ?? view?.progress ?? 0))));

  return (
    <AppBottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={quest.label}
      footer={
        quest?.quest_type === "network" || 
        quest?.quest_type === "active_time" || 
        quest?.quest_type === "checkin" ? (
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="w-full"
            data-testid="quest-details-close"
          >
            Close
          </Button>
        ) : (
          <div className="flex w-full gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              data-testid="quest-details-cancel"
            >
              Cancel
            </Button>
            <Button
              variant="jade"
              className="flex-1"
              onClick={onContinue}
              disabled={isSubmitting || !quest}
              data-testid="quest-details-continue"
            >
              {ctaLabel}
              <ArrowUpRight className="ml-1 size-3.5" />
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4" data-testid="quest-details-dialog">
        {/* Hero: total reward + progress */}
        <header className="rounded-3xl bg-jade-gradient p-4 text-primary-foreground shadow-lift">
          <div className="flex items-center gap-2">
            {accent && (
              <span
                data-testid="quest-details-badge"
                className="inline-flex items-center gap-1 rounded-full bg-primary-foreground/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.07em]"
              >
                <accent.icon className="size-3" strokeWidth={2.5} />
                {accent.label}
              </span>
            )}
            {isTier1User && <span className="text-[10px] font-semibold opacity-80">🌍 Your country reward</span>}
          </div>
          <p className="mt-3 text-[11px] uppercase tracking-wide opacity-75">
            {quest.quest_type === "survey" ? "Quest bonus (plus each survey's coins)" : "Total reward"}
          </p>
          <p className="text-amount text-3xl leading-none text-gold" data-testid="quest-details-reward">
            {quest.quest_type === "survey" ? `${toCoins(totalReward)} coins` : formatReward(totalReward)}
          </p>
          {heroTotal > 0 && (
            <div className="mt-3" data-testid="quest-details-progress">
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-semibold">
                  {heroDone} of {heroTotal} {quest.quest_type === "active_time" ? "min" : "done"}
                </span>
                <span className="opacity-80">
                  {heroDone >= heroTotal ? "Completed" : `${heroTotal - heroDone} more to go`}
                </span>
              </div>
              {quest.quest_type === "survey" && heroTotal <= 6 ? (
                <ol className="flex items-center">
                  {Array.from({ length: heroTotal }, (_, i) => (
                    <li key={i} className={`flex items-center ${i > 0 ? "flex-1" : ""}`}>
                      {i > 0 && (
                        <span className={`h-1 flex-1 ${i < heroDone ? "bg-gold-gradient" : "bg-primary-foreground/20"}`} />
                      )}
                      <span
                        className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
                          i < heroDone
                            ? "bg-gold-gradient text-gold-foreground"
                            : i === heroDone
                              ? "bg-background text-primary"
                              : "bg-primary-foreground/20"
                        }`}
                      >
                        {i < heroDone ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="h-2 overflow-hidden rounded-full bg-primary-foreground/20">
                  <div
                    className="h-full rounded-full bg-gold-gradient transition-all duration-300"
                    style={{ width: `${Math.min(100, (heroDone / heroTotal) * 100)}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </header>

        {view && (
          <Collapsible title="How it works">
            <p className="text-sm leading-relaxed" data-testid="quest-details-description">
              {view.description}
            </p>
          </Collapsible>
        )}

        {view && (quest.quest_type === "shortlink" || quest.quest_type === "locker" || quest.quest_type === "feed_ptc" || quest.quest_type === "feed_shortlink" || quest.quest_type === "feed_article") && (
          <Collapsible title="Reward breakdown" testId="quest-details-rewards">
            <div className="text-sm">
              <ul className="space-y-1.5">
                {(() => {
                  const stepCount = quest.quest_type === "feed_ptc" || quest.quest_type === "feed_shortlink" || quest.quest_type === "feed_article"
                    ? quest.steps_count ?? 10
                    : view.total;
                  const baseReward = quest.step_reward ?? 0;
                  const customRewards = quest.step_rewards ?? [];
                  // Use completionBonus from component scope (resolved for user's country)
                  const currentProgress = view.progress;
                  
                  const steps = Array.from({ length: stepCount }, (_, i) => {
                    const stepNum = i + 1;
                    const stepReward = customRewards[i] !== undefined ? customRewards[i] : baseReward;
                    const isCompleted = stepNum <= currentProgress;
                    return { stepNum, stepReward, isCompleted };
                  });

                  return (
                    <>
                      {steps.map(({ stepNum, stepReward, isCompleted }) => (
                        <li
                          key={stepNum}
                          className="flex items-center justify-between gap-2"
                          data-testid={`quest-reward-step-${stepNum}`}
                        >
                          <span className={isCompleted ? "text-muted-foreground line-through" : ""}>
                            Step {stepNum}
                          </span>
                          <span className="flex items-center gap-1.5 font-semibold tabular-nums">
                            {isCompleted && <span className="text-xs text-primary">✓</span>}
                            {formatReward(stepReward)}
                          </span>
                        </li>
                      ))}
                      {completionBonus > 0 && (
                        <li
                          className="flex items-center justify-between gap-2 border-t border-primary/20 pt-1.5"
                          data-testid="quest-reward-completion"
                        >
                          <span className={credited ? "text-muted-foreground line-through" : ""}>
                            Completion bonus
                          </span>
                          <span className="flex items-center gap-1.5 font-semibold tabular-nums">
                            {credited && <span className="text-xs text-primary">✓</span>}
                            {formatReward(completionBonus)}
                          </span>
                        </li>
                      )}
                      <li
                        className="flex items-center justify-between gap-2 border-t border-primary/30 pt-1.5 text-base font-bold text-primary"
                        data-testid="quest-reward-total"
                      >
                        <span>Total</span>
                        <span className="tabular-nums">
                          {formatReward(
                            steps.reduce((sum, s) => sum + s.stepReward, 0) + completionBonus
                          )}
                        </span>
                      </li>
                    </>
                  );
                })()}
              </ul>
            </div>
          </Collapsible>
        )}

        {/* Checkin-specific rewards breakdown */}
        {view && quest.quest_type === "checkin" && (
          <Collapsible title="Daily rewards" testId="quest-details-checkin-rewards">
            <div className="text-sm">
              <ul className="space-y-1.5">
                {(() => {
                  const totalDays = view.total;
                  const baseReward = quest.step_reward ?? 0;
                  const customRewards = quest.step_rewards ?? [];
                  // Use completionBonus from component scope (resolved for user's country)
                  const completedDays = active?.checkin_days?.filter((d) => d.completed_at) ?? [];
                  
                  const days = Array.from({ length: totalDays }, (_, i) => {
                    const dayNum = i + 1;
                    const dayReward = customRewards[i] !== undefined ? customRewards[i] : baseReward;
                    const isCompleted = i < completedDays.length;
                    return { dayNum, dayReward, isCompleted };
                  });

                  return (
                    <>
                      {days.map(({ dayNum, dayReward, isCompleted }) => (
                        <li
                          key={dayNum}
                          className="flex items-center justify-between gap-2"
                          data-testid={`quest-reward-day-${dayNum}`}
                        >
                          <span className={isCompleted ? "text-muted-foreground line-through" : ""}>
                            Day {dayNum}
                          </span>
                          <span className="flex items-center gap-1.5 font-semibold tabular-nums">
                            {isCompleted && <span className="text-xs text-primary">✓</span>}
                            {formatReward(dayReward)}
                          </span>
                        </li>
                      ))}
                      {completionBonus > 0 && (
                        <li
                          className="flex items-center justify-between gap-2 border-t border-primary/20 pt-1.5"
                          data-testid="quest-reward-completion"
                        >
                          <span className={credited ? "text-muted-foreground line-through" : ""}>
                            Completion bonus
                          </span>
                          <span className="flex items-center gap-1.5 font-semibold tabular-nums">
                            {credited && <span className="text-xs text-primary">✓</span>}
                            {formatReward(completionBonus)}
                          </span>
                        </li>
                      )}
                      <li
                        className="flex items-center justify-between gap-2 border-t border-primary/30 pt-1.5 text-base font-bold text-primary"
                        data-testid="quest-reward-total"
                      >
                        <span>Total</span>
                        <span className="tabular-nums">
                          {formatReward(
                            days.reduce((sum, d) => sum + d.dayReward, 0) + completionBonus
                          )}
                        </span>
                      </li>
                    </>
                  );
                })()}
              </ul>
            </div>
          </Collapsible>
        )}


        {quest.quest_type === "shortlink" && view && (
          <section
            className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary"
            data-testid="quest-details-step"
          >
            <Info className="size-4 shrink-0" />
            <span>
              You&apos;re about to start <strong>step {view.nextStep}</strong> of {view.total}. Stay
              on the page for at least {quest.min_seconds_per_step} seconds, then you&apos;ll be
              sent back automatically.
            </span>
          </section>
        )}

        {quest.quest_type === "checkin" && view && (
          <section
            className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary"
            data-testid="quest-details-checkin-info"
          >
            <Info className="size-4 shrink-0" />
            <span>
              {quest.required_active_seconds === 0 ? (
                <>
                  Tap <strong>Check In</strong> once each day to maintain your streak. Come back
                  daily to earn rewards!
                </>
              ) : (
                <>
                  Keep the app open and focused for <strong>{quest.required_active_seconds}s</strong>
                  {" "}each day. We track your active time automatically. Your progress:
                  {" "}<strong>{Math.floor(heartbeat.activeSeconds)}s / {heartbeat.requiredSeconds}s</strong>
                </>
              )}
            </span>
          </section>
        )}

        {/* Network quest: provider grid */}
        {quest.quest_type === "network" && (
          <NetworkQuestProviderGrid
            quest={quest}
            active={active}
            credited={credited}
            open={open}
          />
        )}

        {/* Survey quest: survey feed */}
        {quest.quest_type === "survey" && (
          <SurveyQuestFeed
            quest={quest}
            active={active}
            credited={credited}
            open={open}
          />
        )}

        {/* Video quest: step progress and code input */}
        {quest.quest_type === "video" && (
          <>
            {/* Details text */}
            {quest.video_details_text && (
              <section
                className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm text-primary"
                data-testid="quest-details-video-instructions"
              >
                <Info className="size-4 shrink-0 mt-0.5" />
                <span className="whitespace-pre-wrap">{quest.video_details_text}</span>
              </section>
            )}

            {/* Step progress */}
            {view && !credited && (
              <section className="space-y-2" data-testid="quest-details-video-steps">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Your Progress
                </p>
                <div className="space-y-2">
                  {quest.video_steps?.map((step, idx) => {
                    const stepNum = idx + 1;
                    const isCompleted = view.progress >= stepNum;
                    const isCurrent = view.progress === idx;
                    const isLocked = view.progress < idx;

                    return (
                      <div
                        key={idx}
                        className={`flex items-center gap-3 rounded-lg border p-3 ${
                          isCompleted
                            ? "border-primary/30 bg-primary/5"
                            : isCurrent
                              ? "border-primary/50 bg-primary/10"
                              : "border-muted bg-muted/30 opacity-60"
                        }`}
                        data-testid={`video-step-${stepNum}`}
                      >
                        <div
                          className={`flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                            isCompleted
                              ? "bg-primary text-primary-foreground"
                              : isCurrent
                                ? "bg-primary/20 text-primary"
                                : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {isCompleted ? <Check className="size-4" /> : stepNum}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{step.title}</p>
                          <p className="text-xs text-muted-foreground">
                            Reward: {formatReward(step.step_reward)}
                          </p>
                        </div>
                        {isCurrent && !isCompleted && (
                          <Play className="size-4 text-primary" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Code input for current step */}
            {view && !credited && started && view.progress < view.total && (
              <section className="space-y-2" data-testid="quest-details-video-code-input">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Enter Code
                </p>
                <div className="flex gap-2">
                  <Input
                    type="text"
                    placeholder="Enter secret code"
                    value={videoCode}
                    onChange={(e) => setVideoCode(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && videoCode.trim().length >= 3 && !videoCodeSubmitting) {
                        void handleVideoCodeSubmit();
                      }
                    }}
                    disabled={videoCodeSubmitting}
                    className="flex-1"
                    data-testid="video-code-input"
                  />
                  <Button
                    onClick={handleVideoCodeSubmit}
                    disabled={videoCode.trim().length < 3 || videoCodeSubmitting}
                    variant="jade"
                    size="icon"
                    data-testid="video-code-submit"
                  >
                    {videoCodeSubmitting ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Send className="size-4" />
                    )}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Watch the video and find the secret code shown in it
                </p>
              </section>
            )}

            {/* Completed state */}
            {credited && (
              <section className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-center">
                <p className="text-sm font-semibold text-primary">All Steps Completed!</p>
                <p className="mt-1 text-xs text-primary/80">
                  You earned {formatReward(completionBonus)}
                </p>
              </section>
            )}
          </>
        )}

        {/* Active Time quest: progress and status */}
        {quest.quest_type === "active_time" && (
          <>
            {/* Progress display */}
            {activeTimeProgress && (
              <section className="space-y-2" data-testid="quest-details-active-time-progress">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Your Progress
                </p>
                <ActiveTimeProgress
                  totalMinutes={activeTimeProgress.total_seconds / 60}
                  targetMinutes={quest.target_minutes ?? 30}
                  todayMinutes={activeTimeProgress.today_seconds / 60}
                  dailyCapMinutes={quest.daily_cap_minutes ?? 120}
                />
              </section>
            )}

            {/* Status */}
            {activeTimeQuestKey && !credited && (
              <section className="rounded-xl border border-primary/30 bg-primary/5 p-3">
                <p className="flex items-center gap-2 text-sm font-medium text-primary">
                  <Timer className="size-4" />
                  Tracking is on
                </p>
                <p className="mt-1 text-xs text-primary/80">
                  Time is being counted while you use the app
                </p>
              </section>
            )}

            {/* Claim/Credited state */}
            {view && view.progress >= view.total && (
              <section className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-center">
                <p className="text-sm font-semibold text-primary">
                  {credited ? "Reward Credited!" : "Ready to Claim"}
                </p>
                <p className="mt-1 text-xs text-primary/80">
                  {credited
                    ? `You earned ${formatReward(completionBonus)}`
                    : `${formatReward(completionBonus)} waiting for you`}
                </p>
              </section>
            )}

            {/* Instructions */}
            <section
              className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary"
              data-testid="quest-details-active-time-info"
            >
              <Info className="size-4 shrink-0" />
              <span>
                Keep the app open and active. Time keeps counting for{" "}
                <strong>{quest.grace_minutes ?? 10} minutes</strong> after you open an offer. VPN,
                multiple accounts or emulators may get the reward withheld.
              </span>
            </section>
          </>
        )}

        {quest.quest_type === "survey" && (
          <Collapsible title="Reward breakdown">
            <ul className="space-y-1.5 text-sm">
              <li className="flex justify-between gap-2">
                <span>Each survey</span>
                <span className="font-semibold">coins on the card</span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Step reward</span>
                <span className="font-semibold tabular-nums">
                  {toCoins(quest.step_reward ?? 0)} coins × {quest.required_surveys ?? 5}
                </span>
              </li>
              <li className="flex justify-between gap-2 border-t border-border pt-1.5">
                <span>Completion bonus</span>
                <span className="font-semibold tabular-nums">{toCoins(completionBonus)} coins</span>
              </li>
            </ul>
          </Collapsible>
        )}
        {quest.quest_type !== "active_time" && quest.quest_type !== "checkin" && (
          <Collapsible
            title={quest.quest_type === "survey" ? "Rules: screen-outs do not count" : "Rules: no VPN, one account"}
            danger
            testId="quest-details-rules"
          >
            <p className="text-sm leading-relaxed text-destructive">
              Complete the required action fully — closing early won&apos;t count. No VPN, no multiple
              accounts and no emulators, or the reward may be withheld.
            </p>
          </Collapsible>
        )}
      </div>
    </AppBottomSheet>
  );
}

/**
 * Network quest provider grid component.
 * Shows providers with completion status, handles opening offerwalls, and polls for updates.
 */
function NetworkQuestProviderGrid({
  quest,
  active,
  credited,
  open,
}: {
  quest: QuestCardQuest & { yourReward?: number };
  active?: QuestSessionView;
  credited: boolean;
  open: boolean;
}) {
  const queryClient = useQueryClient();
  const fetchProgress = useServerFn(getNetworkQuestProgress);
  const openNetwork = useServerFn(openQuestNetwork);
  const [opening, setOpening] = useState<string | null>(null);
  const openedWindowRef = useRef<Window | null>(null);
  // In-app wall (iframe mode). null = closed, so no iframe is in the page.
  const [frame, setFrame] = useState<{ title: string; url: string | null } | null>(null);
  const frameRequest = useRef(0);

  // Fetch network quest progress
  const { data: progress, refetch } = useQuery({
    queryKey: ["network-quest-progress", quest.key],
    queryFn: () => fetchProgress({ data: { questKey: quest.key } }),
    enabled: open && !credited,
    refetchInterval: 30000, // Poll every 30s while dialog is open
    refetchIntervalInBackground: false, // Pause when tab is hidden
  });

  // Poll on window focus
  useEffect(() => {
    if (!open || credited) return;

    const handleFocus = () => {
      void refetch();
    };

    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [open, credited, refetch]);

  const closeFrame = () => {
    frameRequest.current += 1;
    setFrame(null);
    void refetch();
  };

  const handleProviderClick = async (providerId: string) => {
    if (opening || credited) return;
    const chosen = progress?.providers.find((p) => p.providerId === providerId);
    const inApp = chosen?.openMode === "iframe";

    setOpening(providerId);

    try {
      // Pre-open the tab synchronously to avoid popup blockers
      const newWindow = inApp ? null : window.open("about:blank", "_blank");
      const request = ++frameRequest.current;
      if (inApp) setFrame({ title: chosen?.name ?? "Offerwall", url: null });
      openedWindowRef.current = newWindow;

      // Get the offerwall URL
      const result = await openNetwork({ data: { questKey: quest.key, providerId } });

      if ("url" in result && result.url) {
        // Navigate the pre-opened tab to the actual URL
        if (inApp) {
          if (request === frameRequest.current) setFrame({ title: chosen?.name ?? "Offerwall", url: result.url });
        } else if (newWindow) {
          newWindow.location.href = result.url;
        }
      } else {
        // Close the tab if we couldn't get a URL
        newWindow?.close();
        setFrame(null);
        
        const errorMsg = "error" in result ? result.error : "Failed to open network";
        toast.error(errorMsg);
      }

      // Refetch progress after a delay
      setTimeout(() => {
        void refetch();
      }, 1000);
    } catch (error) {
      openedWindowRef.current?.close();
      setFrame(null);
      toast.error(error instanceof Error ? error.message : "Unknown error");
    } finally {
      setOpening(null);
    }
  };

  // Calculate rewards - use yourReward if available (resolved for user's country)
  const requiredCount = quest.required_count ?? 3;
  const baseReward = quest.step_reward ?? 0;
  const customRewards = quest.step_rewards ?? [];
  let totalStepRewards = 0;
  for (let i = 0; i < requiredCount; i++) {
    totalStepRewards += customRewards[i] !== undefined ? customRewards[i] : baseReward;
  }
  const completionBonus = (quest as any).yourReward ?? quest.reward_amount;
  const totalReward = totalStepRewards + completionBonus;

  const providers = progress?.providers ?? [];
  const doneCount = progress?.done ?? 0;
  const required = progress?.required ?? requiredCount;
  const totalNetworks = providers.length;
  // Step rewards go by completion order, so this is what the NEXT finished offer pays.
  const nextReward = customRewards[doneCount] ?? baseReward;

  return (
    <>
      {frame && <OfferwallFrame title={frame.title} url={frame.url} onClose={closeFrame} />}
      {/* Providers section */}
      <section className="space-y-2" data-testid="quest-details-network-providers">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Complete 1 offer in any {required} {required === 1 ? "network" : "networks"}
        </p>
        
        <div className="grid grid-cols-2 gap-2">
          {providers.map((provider) => {
            const isDone = provider.done;
            const isOpening = opening === provider.providerId;
            const isNotNeeded = !isDone && doneCount >= required;

            return (
              <button
                key={provider.providerId}
                onClick={() => !isDone && !isNotNeeded && handleProviderClick(provider.providerId)}
                disabled={isDone || isOpening || credited || isNotNeeded}
                className={`
                  relative flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-xl border p-3 transition-all
                  ${isDone 
                    ? "border-primary/30 bg-primary/10 opacity-80 cursor-default" 
                    : isNotNeeded
                    ? "border-border/50 bg-muted/30 opacity-40 cursor-default"
                    : "border-primary/20 bg-background hover:border-primary/40 hover:bg-primary/5 cursor-pointer"
                  }
                  ${isOpening ? "opacity-50" : ""}
                `}
                data-testid={`network-provider-${provider.providerId}`}
              >
                {provider.logoUrl ? (
                  <img
                    src={provider.logoUrl}
                    alt={provider.name}
                    className="h-8 w-auto object-contain"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                    {provider.name.substring(0, 2).toUpperCase()}
                  </div>
                )}
                
                <span className="text-center text-xs font-medium">
                  {provider.name}
                </span>

                {!isDone && !isNotNeeded && (
                  <span className="text-[11px] font-bold text-gold-dark">
                    {nextReward > 0 ? `+${formatReward(nextReward)} · Open` : "Open"}
                  </span>
                )}
                {isDone && (
                  <>
                    <div className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-white">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </div>
                    <span className="absolute bottom-1 text-[10px] font-semibold text-primary">
                      Done
                    </span>
                  </>
                )}

                {isNotNeeded && (
                  <span className="absolute bottom-1 text-[10px] font-medium text-muted-foreground">
                    Not needed
                  </span>
                )}

                {isOpening && (
                  <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-background/80">
                    <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <p className="text-center text-xs text-muted-foreground">
          Pick any {required} of these {totalNetworks} {totalNetworks === 1 ? "network" : "networks"}. 1 completed offer per network counts.
        </p>
      </section>

      <Collapsible title="Reward breakdown" testId="quest-details-network-rewards">
        <div className="text-sm">
          <ul className="space-y-1.5">
            {baseReward > 0 && (
              <li className="flex items-center justify-between gap-2">
                <span>Per-network reward</span>
                <span className="font-semibold tabular-nums">
                  {formatReward(baseReward)} × {required}
                </span>
              </li>
            )}
            {completionBonus > 0 && (
              <li className={`flex items-center justify-between gap-2 ${baseReward > 0 ? "border-t border-primary/20 pt-1.5" : ""}`}>
                <span>Completion bonus</span>
                <span className="font-semibold tabular-nums">
                  {formatReward(completionBonus)}
                </span>
              </li>
            )}
            <li className="flex items-center justify-between gap-2 border-t border-primary/30 pt-1.5 text-base font-bold text-primary">
              <span>Total</span>
              <span className="tabular-nums">{formatReward(totalReward)}</span>
            </li>
          </ul>
        </div>
      </Collapsible>
      <Collapsible title="How it works" testId="quest-details-network-info">
        <p className="text-xs leading-relaxed">
        <span>
          Tap a network above to open its offerwall. Complete an <strong>offer, survey, or task</strong> inside the network.
          {quest.min_qualifying_usd > 0 && (
            <> Choose an offer that pays at least <strong>${quest.min_qualifying_usd.toFixed(2)}</strong> so it counts.</>
          )}
        </span>
        </p>
      </Collapsible>
    </>
  );
}


/**
 * Survey quest feed component.
 * Shows mixed surveys from CPX Research, TheoremReach, and Timewall.
 */
function SurveyQuestFeed({
  quest,
  active,
  credited,
  open,
}: {
  quest: QuestCardQuest;
  active?: QuestSessionView;
  credited: boolean;
  open: boolean;
}) {
  const queryClient = useQueryClient();
  const fetchFeed = useServerFn(fetchSurveyFeed);
  const startQuest = useServerFn(startSurveyQuest);
  const fetchProgress = useServerFn(getSurveyQuestProgress);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const openedWindowRef = useRef<Window | null>(null);

  // Start quest session when dialog opens
  useEffect(() => {
    if (open && !credited && !sessionId) {
      startQuest({ data: { questKey: quest.key } })
        .then((result) => setSessionId(result.sessionId))
        .catch((err) => console.error("Failed to start survey quest:", err));
    }
  }, [open, credited, sessionId, quest.key, startQuest]);

  // Fetch survey feed
  const { data: feedData, refetch: refetchFeed, isLoading, error: feedError } = useQuery({
    queryKey: ["survey-feed", quest.key, sessionId],
    queryFn: () => fetchFeed({ data: { questKey: quest.key, sessionId: sessionId! } }),
    enabled: open && !credited && Boolean(sessionId),
    staleTime: 120_000, // 120s cache
    refetchInterval: 120_000, // Refresh every 120s
    refetchIntervalInBackground: false, // Pause when tab is hidden
  });

  // Fetch progress
  const { refetch: refetchProgress } = useQuery({
    queryKey: ["survey-progress", quest.key],
    queryFn: () => fetchProgress({ data: { questKey: quest.key } }),
    enabled: open && !credited,
    refetchInterval: 15_000, // Poll every 15s
    refetchIntervalInBackground: false, // Pause when tab is hidden
  });

  // Refresh progress when user returns to tab
  useEffect(() => {
    if (!open || credited) return;
    
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        refetchProgress();
      }
    };
    
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [open, credited, refetchProgress]);

  // Check if opened window closed
  useEffect(() => {
    if (!openedWindowRef.current) return;
    
    const interval = setInterval(() => {
      if (openedWindowRef.current?.closed) {
        openedWindowRef.current = null;
        setOpening(null);
        // Refresh progress after window closes
        refetchProgress();
      }
    }, 1000);
    
    return () => clearInterval(interval);
  }, [refetchProgress]);

  const handleSurveyClick = (survey: any) => {
    if (opening || credited) return;
    
    setOpening(survey.id);
    // Open synchronously to avoid popup blockers
    const newWindow = window.open(survey.entryLink, "_blank", "noopener,noreferrer");
    openedWindowRef.current = newWindow;
    
    // Clear opening state after a delay
    setTimeout(() => {
      if (opening === survey.id) {
        setOpening(null);
      }
    }, 2000);
  };

  const surveys = feedData?.surveys ?? [];
  const networks = feedData?.networks ?? [];

  return (
    <>
      {/* Network Status (show errors if any) */}
      {networks.length > 0 && networks.some(n => !n.ok || n.reason) && (
        <section className="space-y-1">
          {networks.map((network) => (
            network.reason && (
              <div key={network.network} className="text-xs text-muted-foreground">
                <span className="capitalize">{network.network}</span>: {network.reason}
              </div>
            )
          ))}
        </section>
      )}

      {/* Feed Error */}
      {feedError && (
        <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3">
          <p className="text-sm text-destructive">
            {feedError instanceof Error ? feedError.message : "Failed to load surveys"}
          </p>
        </div>
      )}

      {/* Survey Feed */}
      <section className="space-y-3">
        <h3 className="text-sm font-bold">Pick a survey</h3>
        
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : surveys.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-8 text-center">
            <Info className="size-8 text-muted-foreground mb-2" />
            <p className="text-sm text-muted-foreground">No surveys available right now</p>
            <p className="text-xs text-muted-foreground mt-1">Check back in a few minutes</p>
          </div>
        ) : (
          <div className="space-y-2">
            {surveys.map((survey: any) => {
              const isProfile = Boolean(survey.isProfile);
              return (
                <button
                  key={`${survey.network}-${survey.id}`}
                  onClick={() => handleSurveyClick(survey)}
                  disabled={opening === survey.id || credited}
                  className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-transform active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
                    isProfile ? "border-gold/50 bg-gold/10" : "border-border bg-card"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    {isProfile ? (
                      <span className="block text-sm font-bold">Complete your profile</span>
                    ) : (
                      <span className="block text-base font-extrabold leading-tight text-gold-dark">
                        {survey.payoutCoins} coins
                      </span>
                    )}
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {SURVEY_PROVIDER_NAMES[survey.network] ?? survey.network}
                      {isProfile ? " · unlocks more surveys" : ` · ${survey.loi} min`}
                      {survey.rating ? ` · ★ ${survey.rating.toFixed(1)}` : ""}
                    </span>
                  </span>
                  <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-primary px-4 text-xs font-bold text-primary-foreground">
                    {opening === survey.id ? <Loader2 className="size-3.5 animate-spin" /> : isProfile ? "Open" : "Start"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <p className="text-center text-xs text-muted-foreground">
        A survey counts once it is completed and confirmed. You get the coins on the card plus the step reward.
      </p>
    </>
  );
}
