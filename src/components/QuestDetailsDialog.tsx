import { AlertTriangle, ArrowUpRight, Check, ExternalLink, Info, Loader2, Play, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { AppBottomSheet } from "@/components/AppBottomSheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatReward } from "@/lib/format-reward";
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
import { useAuth } from "@/lib/auth";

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
        <div className="flex items-start gap-3">
          {accent && (
            <span
              aria-hidden
              className="grid size-10 shrink-0 place-items-center rounded-xl text-white"
              style={{
                background: accent.tile,
                boxShadow: `0 6px 14px -4px ${accent.tileShadow}`,
              }}
            >
              <accent.icon className="size-5" strokeWidth={2} />
            </span>
          )}
          <div className="min-w-0 flex-1 text-left">
            <p className="text-amount text-sm text-gold-dark" data-testid="quest-details-reward">
              {(() => {
                if (quest.quest_type === "ads") {
                  return formatReward(completionBonus);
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
                  return formatReward(totalStepRewards + completionBonus);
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
                  return formatReward(totalStepRewards + completionBonus);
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
                return formatReward(totalStepRewards + completionBonus);
              })()}
            </p>
            {accent && (
              <span
                data-testid="quest-details-badge"
                className="mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.07em]"
                style={{ background: accent.badgeBg, color: accent.badgeInk }}
              >
                {accent.label}
              </span>
            )}
            {isTier1User && (
              <span className="mt-1 block text-[10px] font-semibold text-primary/70">
                🌍 Your country reward
              </span>
            )}
          </div>
        </div>

        {view && (
          <section className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              About this quest
            </p>
            <p className="text-sm leading-relaxed" data-testid="quest-details-description">
              {view.description}
            </p>
          </section>
        )}

        {view && (quest.quest_type === "shortlink" || quest.quest_type === "locker" || quest.quest_type === "feed_ptc" || quest.quest_type === "feed_shortlink" || quest.quest_type === "feed_article") && (
          <section className="space-y-2" data-testid="quest-details-rewards">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Rewards
            </p>
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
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
          </section>
        )}

        {/* Checkin-specific rewards breakdown */}
        {view && quest.quest_type === "checkin" && (
          <section className="space-y-2" data-testid="quest-details-checkin-rewards">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Daily Rewards
            </p>
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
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
          </section>
        )}

        {view && started && (
          <section className="space-y-1" data-testid="quest-details-progress">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Your progress
            </p>
            {quest.quest_type === "active_time" && activeTimeProgress ? (
              <ActiveTimeProgress
                totalMinutes={activeTimeProgress.total_seconds / 60}
                targetMinutes={quest.target_minutes ?? 30}
                todayMinutes={activeTimeProgress.today_seconds / 60}
                dailyCapMinutes={quest.daily_cap_minutes ?? 120}
                isPaused={false}
              />
            ) : (
              <p className="text-sm leading-relaxed">
                <span className="font-semibold [font-variant-numeric:tabular-nums]">
                  {view.progress} / {view.total}
                </span>{" "}
                <span className="text-muted-foreground">
                  complete — {view.remaining} more to finish.
                </span>
              </p>
            )}
          </section>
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

        {quest.quest_type !== "active_time" && quest.quest_type !== "checkin" && (
          <section
            className="space-y-1 rounded-xl border border-destructive/30 bg-destructive/5 p-3"
            data-testid="quest-details-rules"
          >
            <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-destructive">
              <AlertTriangle className="size-3.5" />
              Before you start
            </p>
            <p className="text-sm leading-relaxed text-destructive">
              Complete the required action fully — closing early won&apos;t count. No VPN, no multiple
              accounts and no emulators, or the reward may be withheld.
            </p>
          </section>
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

  const handleProviderClick = async (providerId: string) => {
    if (opening || credited) return;

    setOpening(providerId);

    try {
      // Pre-open the tab synchronously to avoid popup blockers
      const newWindow = window.open("about:blank", "_blank");
      openedWindowRef.current = newWindow;

      // Get the offerwall URL
      const result = await openNetwork({ data: { questKey: quest.key, providerId } });

      if ("url" in result && result.url) {
        // Navigate the pre-opened tab to the actual URL
        if (newWindow) {
          newWindow.location.href = result.url;
        }
      } else {
        // Close the tab if we couldn't get a URL
        newWindow?.close();
        
        const errorMsg = "error" in result ? result.error : "Failed to open network";
        toast.error(errorMsg);
      }

      // Refetch progress after a delay
      setTimeout(() => {
        void refetch();
      }, 1000);
    } catch (error) {
      openedWindowRef.current?.close();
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

  return (
    <>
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
                  relative flex min-h-[80px] flex-col items-center justify-center gap-2 rounded-xl border p-3 transition-all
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

      {/* Rewards section */}
      <section className="space-y-2" data-testid="quest-details-network-rewards">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Rewards
        </p>
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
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
      </section>

      {/* Instructions */}
      <section
        className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary"
        data-testid="quest-details-network-info"
      >
        <Info className="size-4 shrink-0" />
        <span>
          Tap a network above to open its offerwall. Complete an <strong>offer, survey, or task</strong> inside the network.
          {quest.min_qualifying_usd > 0 && (
            <> Choose an offer that pays at least <strong>${quest.min_qualifying_usd.toFixed(2)}</strong> so it counts.</>
          )}
        </span>
      </section>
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
  const { session } = useAuth();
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
  const { data: progress, refetch: refetchProgress } = useQuery({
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
  const completed = progress?.completed ?? 0;
  const required = progress?.required ?? quest.required_surveys ?? 5;

  return (
    <>
      {/* Progress */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Survey Progress</span>
          <span className="text-xs text-muted-foreground">
            {completed} / {required} completed
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-all duration-300"
            style={{ width: `${Math.min(100, (completed / required) * 100)}%` }}
          />
        </div>
      </section>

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
        <h3 className="text-sm font-semibold">Available Surveys</h3>
        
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
              // Special rendering for Timewall wall card
              if (survey.network === "timewall" && survey.id === "timewall-wall") {
                return (
                  <button
                    key={`${survey.network}-${survey.id}`}
                    onClick={() => handleSurveyClick(survey)}
                    disabled={opening === survey.id || credited}
                    className="w-full flex items-center justify-between rounded-lg border border-primary/30 bg-primary/5 p-3 transition-colors hover:bg-primary/10 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <div>
                      <p className="font-medium text-sm">Timewall Surveys</p>
                      <p className="text-xs text-muted-foreground">Browse more surveys</p>
                    </div>
                    {opening === survey.id ? (
                      <Loader2 className="size-5 shrink-0 animate-spin text-primary" />
                    ) : (
                      <ArrowUpRight className="size-5 text-primary" />
                    )}
                  </button>
                );
              }

              // Regular survey card
              return (
                <button
                  key={`${survey.network}-${survey.id}`}
                  onClick={() => handleSurveyClick(survey)}
                  disabled={opening === survey.id || credited}
                  className="w-full flex items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <span className="font-medium text-sm line-clamp-1">{survey.title}</span>
                      <span className="shrink-0 font-semibold text-primary">
                        +${survey.payoutUsd.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground">
                      <span>{survey.loi} min</span>
                      {survey.rating && <span>★ {survey.rating.toFixed(1)}</span>}
                      <span className="capitalize">{survey.network.replace("research", "")}</span>
                    </div>
                  </div>
                  {opening === survey.id ? (
                    <Loader2 className="size-4 shrink-0 animate-spin text-primary mt-0.5" />
                  ) : (
                    <ExternalLink className="size-4 shrink-0 text-muted-foreground mt-0.5" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Standalone Timewall Card - Always Shows When Timewall Allowed */}
      {quest.allowed_networks?.includes("timewall") && session?.user?.id && (
        <section>
          <button
            onClick={() => {
              // Get Timewall app_id from environment or use default
              const timewallAppId = "b6537df755dd96d2";
              const userId = session.user.id;
              const timewallUrl = `https://timewall.io/users/login?oid=${timewallAppId}&uid=${encodeURIComponent(userId)}`;
              window.open(timewallUrl, "_blank", "noopener,noreferrer");
              toast.success("Timewall opened in new tab");
            }}
            disabled={credited}
            className="w-full flex items-center justify-between rounded-lg border border-primary/30 bg-primary/5 p-3 transition-colors hover:bg-primary/10 disabled:opacity-50"
          >
            <div>
              <p className="font-medium text-sm">Timewall Surveys</p>
              <p className="text-xs text-muted-foreground">Browse more surveys</p>
            </div>
            <ArrowUpRight className="size-5 text-primary" />
          </button>
        </section>
      )}

      {/* Info */}
      <section className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-primary">
        <Info className="size-4 shrink-0" />
        <span>
          Complete surveys from the list above. You'll earn <strong>80% of the survey payout</strong>{" "}
          plus a <strong>${(quest.step_reward ?? 0).toFixed(2)} step reward</strong> per survey.
          After completing all {required} surveys, you'll receive a{" "}
          <strong>${completionBonus.toFixed(2)} completion bonus</strong>.
        </span>
      </section>
    </>
  );
}
