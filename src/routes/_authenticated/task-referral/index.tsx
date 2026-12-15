import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack:react-query";
import { supabase } from "@/integrations/supabase/client";
import { ArrowRight, Users, DollarSign } from "lucide-react";
import { formatMoney } from "@/lib/coinquest";

export const Route = createFileRoute("/_authenticated/task-referral/")({
  component: TaskReferralIndex,
});

const TASK_TYPES = [
  {
    type: "tier1",
    flag: "🌟",
    title: "Tier 1 Referral",
    shortDescription: "Invite friends from US, Canada, UK, Australia, and more",
    defaultReward: 1.5,
  },
  {
    type: "all_countries",
    flag: "🌍",
    title: "All Countries Referral",
    shortDescription: "Invite friends from anywhere in the world",
    defaultReward: 0.5,
  },
];

function TaskReferralIndex() {
  // Fetch both task configs
  const { data: configs } = useQuery({
    queryKey: ["task-referral-configs"],
    queryFn: async () => {
      const { data } = await supabase
        .from("task_referral_config")
        .select("*")
        .in("task_type", ["tier1", "all_countries"]);
      return data || [];
    },
  });

  return (
    <div className="container max-w-2xl py-6 space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold">Task Referrals</h1>
        <p className="text-muted-foreground mt-2">
          Invite friends and earn when they complete their first task!
        </p>
      </div>

      {/* Task Cards */}
      <div className="space-y-4">
        {TASK_TYPES.map((task) => {
          const dbConfig = configs?.find((c) => c.task_type === task.type);
          const isEnabled = dbConfig?.enabled ?? false;
          const reward = dbConfig?.reward_usd ?? task.defaultReward;

          if (!isEnabled) return null;

          return (
            <Link
              key={task.type}
              to="/task-referral/$taskType"
              params={{ taskType: task.type }}
              className="block"
            >
              <div className="surface-card p-5 hover:ring-2 hover:ring-primary/50 transition-all cursor-pointer">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-3xl" role="img" aria-label="flag">
                        {task.flag}
                      </span>
                      <h2 className="text-xl font-bold truncate">{task.title}</h2>
                    </div>
                    <p className="text-sm text-muted-foreground mb-3">
                      {task.shortDescription}
                    </p>
                    <div className="flex items-center gap-4 text-sm">
                      <div className="flex items-center gap-1 text-green-600 font-semibold">
                        <DollarSign className="h-4 w-4" />
                        <span>${formatMoney(reward)} per friend</span>
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="h-6 w-6 text-muted-foreground shrink-0 mt-2" />
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      {/* How it Works */}
      <div className="surface-card p-5">
        <h2 className="font-bold text-lg mb-4 flex items-center gap-2">
          <Users className="h-5 w-5" />
          How Task Referrals Work
        </h2>
        <ol className="space-y-3 text-sm text-muted-foreground">
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">1.</span>
            <span>Choose a referral task above and get your unique link</span>
          </li>
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">2.</span>
            <span>Share the link with friends who match the task requirements</span>
          </li>
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">3.</span>
            <span>When they sign up and complete their first qualifying task, you get paid!</span>
          </li>
          <li className="flex gap-3">
            <span className="font-bold text-primary shrink-0">4.</span>
            <span>Track your friends and earnings on each task's detail page</span>
          </li>
        </ol>
      </div>

      {/* Qualifying Tasks Info */}
      <div className="surface-card p-5 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800">
        <h3 className="font-semibold mb-2">Qualifying Tasks</h3>
        <p className="text-sm text-muted-foreground">
          Your friends qualify you when they complete: <strong>offer tasks</strong> (excluding games and multi-step offers), <strong>surveys</strong>, <strong>microtasks</strong>, <strong>quests</strong>, or <strong>special tasks</strong>. Regular offer feed offers don't count.
        </p>
      </div>
    </div>
  );
}
