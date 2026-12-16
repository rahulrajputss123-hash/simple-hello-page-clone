import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Copy, Check, ArrowLeft, Users, DollarSign, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/coinquest";
import {
  generateTaskReferralLink,
  getTaskReferralStats,
  getTaskReferralFriends,
} from "@/lib/coinquest.functions";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/task-referral/$taskType")({
  component: TaskReferralDetail,
});

const TASK_CONFIG = {
  tier1: {
    title: "Tier 1 Referral",
    description: "Invite friends from US, Canada, UK, Australia, New Zealand, Ireland, Germany, France, Netherlands, Belgium, Austria, Switzerland, Sweden, Norway, Denmark, or Finland. Earn when they complete their first task!",
    flag: "🌟",
    defaultReward: 1.5,
  },
  all_countries: {
    title: "All Countries Referral",
    description: "Invite friends from anywhere in the world. Earn when they complete their first task!",
    flag: "🌍",
    defaultReward: 0.5,
  },
};

function TaskReferralDetail() {
  const { taskType } = Route.useParams();
  const [copied, setCopied] = useState(false);
  const [referralLink, setReferralLink] = useState<string | null>(null);
  const generateLink = useServerFn(generateTaskReferralLink);
  const getStats = useServerFn(getTaskReferralStats);
  const getFriends = useServerFn(getTaskReferralFriends);

  const config = TASK_CONFIG[taskType as keyof typeof TASK_CONFIG];

  // Fetch task config from database
  const { data: dbConfig } = useQuery({
    queryKey: ["task-referral-config", taskType],
    queryFn: async () => {
      const { data } = await supabase
        .from("task_referral_config")
        .select("*")
        .eq("task_type", taskType)
        .single();
      return data;
    },
  });

  // Fetch stats
  const { data: stats } = useQuery({
    queryKey: ["task-referral-stats"],
    queryFn: async () => getStats(),
  });

  // Fetch friends list
  const { data: friends } = useQuery({
    queryKey: ["task-referral-friends"],
    queryFn: async () => getFriends(),
  });

  // Generate and store the referral link on mount
  useQuery({
    queryKey: ["task-referral-link", taskType],
    queryFn: async () => {
      const link = await generateLink({ data: { taskType: taskType as "tier1" | "all_countries" } });
      setReferralLink(link);
      return link;
    },
  });

  const currentStats = stats?.[taskType as keyof typeof stats];
  const reward = dbConfig?.reward_usd ?? config.defaultReward;

  const handleCopyLink = async () => {
    try {
      const link = referralLink || await generateLink({ data: { taskType: taskType as "tier1" | "all_countries" } });
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Link copied to clipboard!");
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      toast.error("Failed to copy link");
    }
  };

  const filteredFriends = friends?.filter((f) => f.taskType === taskType) || [];

  return (
    <div className="container max-w-2xl py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => window.history.back()}
          className="p-2 hover:bg-accent rounded-lg transition-colors"
          aria-label="Go back"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <div className="flex items-center gap-2">
            <span className="text-3xl" role="img" aria-label="flag">
              {config.flag}
            </span>
            <h1 className="text-2xl font-bold">{config.title}</h1>
          </div>
        </div>
      </div>

      {/* Description */}
      <div className="surface-card p-4">
        <p className="text-sm text-muted-foreground">{config.description}</p>
        <div className="mt-4 flex items-center gap-2 text-sm font-semibold text-primary">
          <DollarSign className="h-5 w-5" />
          <span>Earn ${formatMoney(reward)} per friend</span>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3">
        <div className="surface-card p-4 text-center">
          <div className="text-2xl font-bold">{currentStats?.signups || 0}</div>
          <div className="text-xs text-muted-foreground mt-1">Signups</div>
        </div>
        <div className="surface-card p-4 text-center">
          <div className="text-2xl font-bold">{currentStats?.completions || 0}</div>
          <div className="text-xs text-muted-foreground mt-1">Completions</div>
        </div>
        <div className="surface-card p-4 text-center">
          <div className="text-2xl font-bold text-green-600">${formatMoney(currentStats?.earned || 0)}</div>
          <div className="text-xs text-muted-foreground mt-1">Earned</div>
        </div>
      </div>

      {/* Referral Link */}
      <div className="surface-card p-4">
        <h2 className="font-semibold mb-3">Your Referral Link</h2>
        <button
          onClick={handleCopyLink}
          className="w-full flex items-center justify-between p-3 bg-accent rounded-lg hover:bg-accent/80 transition-colors"
        >
          <span className="text-sm font-mono truncate">
            {referralLink || "Loading..."}
          </span>
          {copied ? (
            <Check className="h-5 w-5 text-green-500 shrink-0" />
          ) : (
            <Copy className="h-5 w-5 text-muted-foreground shrink-0" />
          )}
        </button>
      </div>

      {/* How it Works */}
      <div className="surface-card p-4">
        <h2 className="font-semibold mb-3">How it Works</h2>
        <ol className="space-y-3 text-sm text-muted-foreground">
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">1.</span>
            <span>Share your referral link with friends</span>
          </li>
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">2.</span>
            <span>They sign up using your link</span>
          </li>
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">3.</span>
            <span>When they complete their first qualifying task, you earn ${formatMoney(reward)}</span>
          </li>
        </ol>
      </div>

      {/* Friends List */}
      {filteredFriends.length > 0 && (
        <div className="surface-card p-4">
          <h2 className="font-semibold mb-3 flex items-center gap-2">
            <Users className="h-5 w-5" />
            Your Friends ({filteredFriends.length})
          </h2>
          <div className="space-y-2">
            {filteredFriends.map((friend) => (
              <div
                key={friend.id}
                className="flex items-center justify-between p-3 bg-accent/50 rounded-lg"
              >
                <div className="flex items-center gap-3">
                  {friend.status === "completed" ? (
                    <UserCheck className="h-5 w-5 text-green-500" />
                  ) : (
                    <Users className="h-5 w-5 text-muted-foreground" />
                  )}
                  <div>
                    <div className="font-medium text-sm">{friend.friendName}</div>
                    <div className="text-xs text-muted-foreground">
                      Joined {new Date(friend.signupAt).toLocaleDateString()}
                    </div>
                  </div>
                </div>
                {friend.rewardPaid && (
                  <div className="text-sm font-semibold text-green-600">
                    +${formatMoney(friend.rewardPaid)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Qualifying Tasks Note */}
      <div className="surface-card p-4 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800">
        <h3 className="font-semibold text-sm mb-2">Qualifying Tasks</h3>
        <p className="text-xs text-muted-foreground">
          Rewards are paid when your friend completes: offer tasks (excluding games and multi-step offers), surveys, microtasks, quests, or special tasks. Offer feed offers don't count.
        </p>
      </div>
    </div>
  );
}
