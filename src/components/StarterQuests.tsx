import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { track } from "@/lib/analytics/track";

import { QuestCard, type QuestCardQuest, type QuestSessionView } from "@/components/QuestCard";
import { ErrorState } from "@/components/States";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { playRewardedAd } from "@/lib/ads";
import { reportAdWatched, startQuest } from "@/lib/coinquest.functions";
import {
  listActiveQuests,
  startLockerQuest,
  startShortlinkStep,
  ensureCheckinSession,
  updateUserTimezone,
  getActiveTimeQuestKey,
  issueSponsorHandoff,
  startVideoStep,
} from "@/lib/quests.functions";
import { formatLockReason } from "@/lib/lock-state";
import { syncTimezoneIfChanged } from "@/lib/timezone-sync";
import { isNativePlatform } from "@/lib/platform";
import { useActiveTime } from "@/contexts/ActiveTimeContext";
import { ActiveTimeStillHereDialog } from "@/components/ActiveTimeStillHereDialog";

// Lazy-load dialog (only shown on click)
const QuestDetailsDialog = lazy(() =>
  import("@/components/QuestDetailsDialog").then((m) => ({ default: m.QuestDetailsDialog })),
);

export function StarterQuests() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  /** Quest awaiting confirmation in the details dialog. Nothing external runs until Continue. */
  const [pendingQuest, setPendingQuest] = useState<QuestCardQuest | null>(null);
  const start = useServerFn(startQuest);
  const report = useServerFn(reportAdWatched);
  const fetchQuests = useServerFn(listActiveQuests);
  const openStep = useServerFn(startShortlinkStep);
  const openLocker = useServerFn(startLockerQuest);
  const ensureSession = useServerFn(ensureCheckinSession);
  const setTimezone = useServerFn(updateUserTimezone);
  const fetchActiveTimeKey = useServerFn(getActiveTimeQuestKey);

  const quests = useQuery({
    queryKey: ["quests-active"],
    enabled: Boolean(session),
    queryFn: () => fetchQuests({ data: { isNative: isNativePlatform() } }),
    // Quest definitions rarely change in a session; completions invalidate this key explicitly.
    staleTime: 10 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });

  // Track home_quest_view when quests are loaded
  useEffect(() => {
    if (quests.data && quests.data.length > 0) {
      track("home_quest_view", {
        quest_count: quests.data.length,
      });
    }
  }, [quests.data]);

  const sessions = useQuery({
    queryKey: ["quest-sessions", session?.user.id],
    enabled: Boolean(session),
    queryFn: async () => {
      const { data } = await supabase
        .from("quest_sessions")
        .select(
          `
          *,
          checkin_days:quest_checkin_days(local_date, active_seconds, last_ping_at, completed_at)
        `,
        )
        .order("started_at", { ascending: false });
      return (data ?? []) as unknown as QuestSessionView[];
    },
  });

  // Get active time quest key if user has one in progress
  const activeTimeQuestKey = useQuery({
    queryKey: ["active-time-quest-key", session?.user.id],
    enabled: Boolean(session),
    queryFn: () => fetchActiveTimeKey({}),
    staleTime: 30_000, // Cache for 30s
    select: (data) => data.questKey,
  });

  // Get initial token from active time progress
  const activeTimeProgress = useQuery({
    queryKey: ["active-time-progress", activeTimeQuestKey.data],
    enabled: Boolean(activeTimeQuestKey.data),
    queryFn: async () => {
      if (!activeTimeQuestKey.data) return null;
      const { data } = await supabase
        .from("quest_active_time_progress")
        .select("last_ping_token, total_seconds, today_seconds")
        .eq("user_id", session!.user.id)
        .eq("quest_key", activeTimeQuestKey.data)
        .maybeSingle();
      return data;
    },
    staleTime: 10_000,
  });

  // Get active time tracking from context
  const activeTime = useActiveTime();

  // Auto-start tracking when quest becomes active
  useEffect(() => {
    if (activeTimeQuestKey.data && !activeTime.state?.isTracking) {
      activeTime.startTracking(activeTimeQuestKey.data);
    }
  }, [activeTimeQuestKey.data, activeTime.state?.isTracking]);

  // Detect and update browser timezone on first load
  useEffect(() => {
    if (!session) return;

    // Only when the timezone changed since the last value sent from this device (or after login).
    void syncTimezoneIfChanged(session.user.id, (timezone) => setTimezone({ data: { timezone } }));
  }, [session?.user.id]); // Only run once per user

  // Initialize check-in sessions after quests load
  useEffect(() => {
    if (!session || !quests.data) return;

    const initializeCheckinSessions = async () => {
      const checkinQuests = quests.data.filter((q) => q.quest_type === "checkin");

      for (const quest of checkinQuests) {
        try {
          await ensureSession({ data: { questKey: quest.key } });
        } catch (err) {
          console.error(`[checkin] Failed to ensure session for ${quest.key}:`, err);
        }
      }

      // Refresh sessions after initialization
      void queryClient.invalidateQueries({ queryKey: ["quest-sessions", session.user.id] });
    };

    initializeCheckinSessions();
  }, [quests.data, session?.user.id]);

  const runAd = useMutation({
    mutationFn: async (questKey: string) => {
      // Track quest start
      track("quest_start", {
        quest_key: questKey,
        quest_type: "ads",
      });
      
      const questSession = await start({ data: { questKey } });
      const result = await playRewardedAd();

      // If no ad SDK is available, don't proceed
      if (!result.completed) {
        throw new Error("ADS_NOT_AVAILABLE");
      }

      return report({
        data: {
          sessionId: (questSession as { id: string }).id,
          provider: result.provider,
        },
      });
    },
    onSuccess: (result: unknown) => {
      const r = result as { credited?: boolean };
      if (r.credited) {
        // Track quest complete
        track("quest_complete", {
          quest_type: "ads",
        });
        toast.success("Quest complete — wallet credited!");
      }
      else toast.success("Ad verified. Keep going!");
      void queryClient.invalidateQueries({ queryKey: ["quest-sessions", session?.user.id] });
      void queryClient.invalidateQueries({ queryKey: ["quests-active"] });
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
      void queryClient.invalidateQueries({ queryKey: ["transactions"] });
      void queryClient.invalidateQueries({ queryKey: ["offer-claims"] });
    },
    onError: (error: Error) => {
      console.error(error);
      if (error.message === "ADS_NOT_AVAILABLE") {
        toast.error("Ads are not available yet, try again later.");
      } else {
        toast.error(error.message || "That ad couldn't be verified.");
      }
    },
    onSettled: () => setBusy(null),
  });

  const runShortlink = useMutation({
    mutationFn: async ({ questKey, step }: { questKey: string; step: number }) => {
      // Track quest start (only on step 1)
      if (step === 1) {
        const q = quests.data?.find((quest) => quest.key === questKey);
        track("quest_start", {
          quest_key: questKey,
          quest_type: q?.quest_type || "shortlink",
        });
      }
      
      await start({ data: { questKey } });
      return openStep({ data: { questKey, step, isNative: isNativePlatform() } });
    },
    onSuccess: (result) => {
      // The admin may publish a quest before its links exist. That's an expected
      // state, so it reads as "coming soon" rather than an error.
      if ("unavailable" in result) {
        toast.info("Link coming soon — this quest isn't quite ready yet.");
      } else if (result.url) {
        window.open(result.url, "_blank", "noopener,noreferrer");
        toast.info(`Complete the step — you'll be sent back automatically.`);
      } else {
        toast.error("This step has no URL configured.");
      }
      void queryClient.invalidateQueries({ queryKey: ["quest-sessions", session?.user.id] });
    },
    onError: (error: Error) => {
      console.error(error);
      toast.error(error.message || "Could not start this step.");
    },
    onSettled: () => setBusy(null),
  });

  const runLocker = useMutation({
    mutationFn: async (questKey: string) => {
      // Track quest start
      const q = quests.data?.find((quest) => quest.key === questKey);
      track("quest_start", {
        quest_key: questKey,
        quest_type: q?.quest_type || "locker",
      });
      
      return openLocker({ data: { questKey, isNative: isNativePlatform() } });
    },
    onSuccess: (result) => {
      // No lockers configured yet — see the note in runShortlink.
      if ("unavailable" in result) {
        toast.info("Link coming soon — this quest isn't quite ready yet.");
      } else if (result.lockerUrl) {
        window.open(result.lockerUrl, "_blank", "noopener,noreferrer");
        // Multi-locker quests tell the user where they are in the chain.
        toast.info(
          result.total > 1
            ? `Locker ${result.step} of ${result.total} — complete it, then return to CashGPT.`
            : "Complete the partner challenge, then return to CashGPT.",
        );
      } else {
        toast.error("This locker has no URL configured.");
      }
      void queryClient.invalidateQueries({ queryKey: ["quest-sessions", session?.user.id] });
    },
    onError: (error: Error) => {
      console.error(error);
      toast.error(error.message || "Could not open this locker.");
    },
    onSettled: () => setBusy(null),
  });

  const runFeedQuest = useMutation({
    mutationFn: async ({ questKey, step }: { questKey: string; step: number }) => {
      const { startFeedQuest, openFeedQuestStep } = await import("@/lib/quests.functions");
      
      // Track quest start (only on step 1)
      if (step === 1) {
        const q = quests.data?.find((quest) => quest.key === questKey);
        track("quest_start", {
          quest_key: questKey,
          quest_type: q?.quest_type || "feed",
        });
      }
      
      // First call: create session if needed
      if (step === 1) {
        const questSession = await startFeedQuest({ data: { questKey } }); // Renamed to avoid shadowing
        // Session created, now get step 1 URL
        return openFeedQuestStep({ data: { questKey, step: 1 } });
      }
      
      // Continue with existing session
      return openFeedQuestStep({ data: { questKey, step } });
    },
    onSuccess: (result) => {
      if (result.error) {
        toast.error(result.error);
      } else if (result.url) {
        window.open(result.url, "_blank", "noopener,noreferrer");
        toast.info("Complete the task — you'll be sent back automatically.");
      } else if (result.completed) {
        toast.success("Feed quest complete!");
      } else {
        toast.error("No URL available for this step.");
      }
      void queryClient.invalidateQueries({ queryKey: ["quest-sessions", session?.user.id] });
    },
    onError: (error: Error) => {
      console.error(error);
      if (error.message.includes("Not enough campaigns available")) {
        toast.error("No campaigns available right now, try again later.");
      } else {
        toast.error(error.message || "Could not start this quest.");
      }
    },
    onSettled: () => setBusy(null),
  });

  /**
   * Session-derived runtime bits for a quest, so the card and handleContinue
   * always agree on which step comes next.
   */
  const questRuntime = (q: QuestCardQuest) => {
    const active = sessions.data?.find((s) => s.quest_key === q.key && s.status === "started");
    const credited =
      sessions.data?.some((s) => s.quest_key === q.key && s.status === "credited") ?? false;
    
    // Feed quests use steps_count from the quest definition
    const isFeedQuest = q.quest_type === "feed_ptc" || q.quest_type === "feed_shortlink" || q.quest_type === "feed_article";
    const total = isFeedQuest 
      ? (q.steps_count ?? 10)
      : q.quest_type === "shortlink" 
        ? Math.max(1, q.shortlink_steps.length) 
        : 1;
    
    const currentStep = Number(active?.current_step ?? 0);
    const nextStep = credited ? total : Math.min(currentStep + 1, total);
    return { active, credited, nextStep };
  };

  // Stable handlers using useCallback - MUST be above all early returns
  const createOpenDetailsHandler = useCallback(
    (questKey: string) => () => {
      const q = quests.data?.find((quest) => quest.key === questKey);
      if (q) setPendingQuest(q as QuestCardQuest);
    },
    [quests.data],
  );

  const createLockedHandler = useCallback(
    (lockLabel: string | null) => () => {
      toast.info(
        lockLabel ? `This quest is locked. ${lockLabel}.` : "This quest is currently locked.",
      );
    },
    [],
  );

  /**
   * Dispatches the real quest action. Only reachable from the details dialog's
   * Continue button — the card itself no longer triggers anything external.
   */
  const handleContinue = () => {
    const q = pendingQuest;
    if (!q) return;
    const { credited, nextStep } = questRuntime(q);
    if (Boolean(q.is_locked) || credited) return;

    // Track quest click
    track("home_quest_click", {
      quest_key: q.key,
      quest_type: q.quest_type,
      step: nextStep,
    });

    setBusy(q.key);
    if (q.quest_type === "timed_ptc") {
      // Navigate to timed PTC page
      navigate({
        to: "/timed-ptc/$questKey/$step",
        params: { questKey: q.key, step: String(nextStep) },
      });
      setPendingQuest(null);
    } else if (q.quest_type === "sponsor_ptc") {
      // Issue sponsor handoff and redirect to sponsor subdomain
      issueSponsorHandoff({ data: { questKey: q.key, stepIndex: nextStep } })
        .then((result) => {
          window.location.href = result.url;
        })
        .catch((err) => {
          console.error("Failed to issue sponsor handoff:", err);
          toast.error(err.message || "Failed to start sponsor quest");
          setBusy(null);
        });
      setPendingQuest(null);
    } else if (q.quest_type === "video") {
      // Start video step and open Terabox URL
      startVideoStep({ data: { questKey: q.key, stepIndex: nextStep } })
        .then((result) => {
          if ("url" in result && result.url) {
            window.open(result.url, "_blank");
            toast.success(`Step ${result.step}/${result.total}: ${result.title}`);
          } else if ("error" in result) {
            toast.error(result.error);
          }
          setBusy(null);
        })
        .catch((err) => {
          console.error("Failed to start video step:", err);
          toast.error(err.message || "Failed to start video quest");
          setBusy(null);
        });
      setPendingQuest(null);
    } else if (q.quest_type === "shortlink") {
      runShortlink.mutate({ questKey: q.key, step: nextStep });
    } else if (q.quest_type === "locker") {
      runLocker.mutate(q.key);
    } else if (q.quest_type === "feed_ptc" || q.quest_type === "feed_shortlink" || q.quest_type === "feed_article") {
      runFeedQuest.mutate({ questKey: q.key, step: nextStep });
    } else {
      runAd.mutate(q.key);
    }
    setPendingQuest(null);
  };

  if (quests.isLoading || sessions.isLoading) {
    return (
      <div className="flex gap-4 overflow-hidden pb-2" data-testid="quests-loading">
        {[0, 1].map((item) => (
          <Skeleton key={item} className="h-[340px] w-[240px] min-w-[240px] rounded-[18px]" />
        ))}
      </div>
    );
  }
  if (quests.isError || sessions.isError) {
    return (
      <ErrorState
        onRetry={() => {
          void quests.refetch();
          void sessions.refetch();
        }}
      />
    );
  }
  if (!quests.data?.length) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="quests-empty">
        No quests configured yet.
      </p>
    );
  }

  const pendingRuntime = pendingQuest ? questRuntime(pendingQuest) : null;

  return (
    <>
      <div
        className="stagger-children flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth pb-3 pr-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="starter-quests-scroll"
      >
        {quests.data
          .filter((quest) => {
            // Hide timed_ptc, sponsor_ptc, and video quests from native app (web only)
            if ((quest.quest_type === "timed_ptc" || quest.quest_type === "sponsor_ptc" || quest.quest_type === "video") && isNativePlatform()) {
              return false;
            }
            return true;
          })
          .map((quest) => {
            const q = quest as QuestCardQuest;
            const isLocked: boolean = Boolean(q.is_locked);
            const unlockReason = q.unlock_reason ?? null;

            // Shared formatter so Quest cards and the Task list word locks identically.
            const lockLabel = isLocked ? formatLockReason(unlockReason) : null;

            const { active, credited } = questRuntime(q);
            const isBusy = busy === quest.key;

            return (
              <QuestCard
                key={quest.key}
                quest={q}
                active={active}
                credited={Boolean(credited)}
                busy={isBusy}
                lockLabel={lockLabel}
                onLocked={createLockedHandler(lockLabel)}
                onOpenDetails={createOpenDetailsHandler(quest.key)}
                activeTimeQuestKey={activeTimeQuestKey.data}
                activeTimeProgress={
                  quest.quest_type === "active_time" && activeTime.state
                    ? {
                        last_ping_token: '',
                        total_seconds: activeTime.state.totalSeconds,
                        today_seconds: activeTime.state.todaySeconds,
                      }
                    : undefined
                }
                activeTimeTracking={
                  quest.quest_type === "active_time" && activeTime.state
                    ? {
                        isTracking: activeTime.state.isTracking,
                        isPaused: activeTime.state.isPaused,
                        showStillHerePrompt: activeTime.state.showStillHerePrompt,
                        lastPingAt: activeTime.state.lastServerSync,
                        pingToken: null,
                        error: activeTime.state.error,
                      }
                    : undefined
                }
              />
            );
          })}
      </div>

      {pendingQuest && (
        <Suspense fallback={null}>
          <QuestDetailsDialog
            quest={pendingQuest}
            {...(pendingRuntime?.active ? { active: pendingRuntime.active } : {})}
            credited={pendingRuntime?.credited ?? false}
            open={Boolean(pendingQuest)}
            onOpenChange={(open) => !open && setPendingQuest(null)}
            onContinue={handleContinue}
            isSubmitting={Boolean(pendingQuest) && busy === pendingQuest?.key}
            activeTimeQuestKey={activeTimeQuestKey.data}
            activeTimeProgress={
              pendingQuest?.quest_type === "active_time" && activeTime.state
                ? {
                    last_ping_token: '',
                    total_seconds: activeTime.state.totalSeconds,
                    today_seconds: activeTime.state.todaySeconds,
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {/* Active Time "Still Here?" Dialog */}
      <ActiveTimeStillHereDialog
        open={activeTime.state?.showStillHerePrompt || false}
        onConfirm={activeTime.confirmStillHere}
      />
    </>
  );
}
