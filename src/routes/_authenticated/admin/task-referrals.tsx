import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { useState } from "react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/coinquest";
import {
  adminListSpecialTasks,
  adminUpdateSpecialTaskCounts,
  adminListOfferTasks,
  adminUpdateOfferTaskCounts,
} from "@/lib/coinquest.functions";
import { 
  Settings, 
  Users, 
  CheckCircle, 
  XCircle, 
  Clock, 
  Search,
  Save,
  RotateCcw,
  AlertTriangle
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/admin/task-referrals")({
  component: TaskReferralsAdmin,
});

type TaskConfig = {
  task_type: "tier1" | "all_countries";
  title: string;
  description: string;
  enabled: boolean;
  reward_usd: number;
  eligible_countries: string[];
  require_vpn_check: boolean;
  allowed_types: string[];
  min_friend_earning_usd: number;
  max_friends_per_user: number | null;
  max_friends_per_day: number | null;
  total_budget_usd: number | null;
  budget_used_usd: number;
};

type TaskSignup = {
  id: string;
  referrer_id: string;
  friend_id: string;
  task_type: string;
  referral_code: string;
  signup_country: string | null;
  vpn_status: string;
  status: string;
  status_reason: string | null;
  completion_type: string | null;
  reward_paid_usd: number | null;
  created_at: string;
  qualified_at: string | null;
  paid_at: string | null;
  profiles?: { username: string }[];
};

function TaskReferralsAdmin() {
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedTaskType, setSelectedTaskType] = useState<string>("all");
  const [selectedStatus, setSelectedStatus] = useState<string>("all");
  const [editingConfig, setEditingConfig] = useState<Partial<TaskConfig> | null>(null);

  // Fetch configs
  const { data: configs, isLoading: loadingConfigs } = useQuery({
    queryKey: ["admin-task-referral-configs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("task_referral_config")
        .select("*")
        .order("task_type");
      if (error) throw error;
      return data as TaskConfig[];
    },
  });

  // Fetch signups
  const { data: signups, isLoading: loadingSignups } = useQuery({
    queryKey: ["admin-task-referral-signups", selectedTaskType, selectedStatus, searchTerm],
    queryFn: async () => {
      let query = supabase
        .from("task_referral_signups")
        .select("*, profiles!task_referral_signups_friend_id_fkey(username)")
        .order("created_at", { ascending: false })
        .limit(100);

      if (selectedTaskType !== "all") {
        query = query.eq("task_type", selectedTaskType);
      }

      if (selectedStatus !== "all") {
        query = query.eq("status", selectedStatus);
      }

      if (searchTerm) {
        // Search by friend username or referral code
        query = query.or(`referral_code.ilike.%${searchTerm}%`);
      }

      const { data, error } = await query;
      if (error) throw error;
      return data as TaskSignup[];
    },
  });

  // Update config mutation
  const updateConfigMutation = useMutation({
    mutationFn: async (config: Partial<TaskConfig>) => {
      const { error } = await supabase
        .from("task_referral_config")
        .update(config)
        .eq("task_type", config.task_type!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-task-referral-configs"] });
      toast.success("Configuration updated successfully");
      setEditingConfig(null);
    },
    onError: (error) => {
      toast.error(`Failed to update: ${error.message}`);
    },
  });

  // Admin action mutation (approve/reject/reverse)
  const adminActionMutation = useMutation({
    mutationFn: async ({ signupId, action, reason }: { signupId: string; action: string; reason: string }) => {
      // This needs to be a server function that calls admin_task_referral_action
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase.rpc("admin_task_referral_action", {
        p_admin_id: user.id,
        p_signup_id: signupId,
        p_action: action,
        p_reason: reason,
      });

      if (error) throw error;
      return data;
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["admin-task-referral-signups"] });
      toast.success(`Action completed: ${result || "success"}`);
    },
    onError: (error) => {
      toast.error(`Action failed: ${error.message}`);
    },
  });

  const handleSaveConfig = (config: Partial<TaskConfig>) => {
    updateConfigMutation.mutate(config);
  };

  const handleAdminAction = (signupId: string, action: string) => {
    const reason = prompt(`Enter reason for ${action}:`);
    if (!reason || reason.trim() === "") {
      toast.error("Reason is required");
      return;
    }
    adminActionMutation.mutate({ signupId, action, reason });
  };

  const filteredConfigs = configs || [];
  const filteredSignups = signups || [];

  return (
    <div className="container max-w-6xl py-6 space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-3">
          <Settings className="h-8 w-8" />
          Task Referral Management
        </h1>
        <p className="text-muted-foreground mt-2">
          Configure task referral settings and manage signups
        </p>
      </div>

      {/* Config Management */}
      <div className="space-y-4">
        <h2 className="text-xl font-semibold">Task Configurations</h2>
        {loadingConfigs ? (
          <div className="surface-card p-8 text-center text-muted-foreground">
            Loading configurations...
          </div>
        ) : (
          <div className="space-y-4">
            {filteredConfigs.map((config) => (
              <div key={config.task_type} className="surface-card p-5">
                {editingConfig?.task_type === config.task_type ? (
                  // Edit mode
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-bold">{config.title}</h3>
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleSaveConfig(editingConfig)}
                          className="px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 flex items-center gap-2"
                          disabled={updateConfigMutation.isPending}
                        >
                          <Save className="h-4 w-4" />
                          Save
                        </button>
                        <button
                          onClick={() => setEditingConfig(null)}
                          className="px-4 py-2 bg-muted rounded-lg hover:bg-muted/80"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium mb-1">Enabled</label>
                        <input
                          type="checkbox"
                          checked={editingConfig.enabled ?? false}
                          onChange={(e) =>
                            setEditingConfig({ ...editingConfig, enabled: e.target.checked })
                          }
                          className="h-5 w-5"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium mb-1">Reward (USD)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={editingConfig.reward_usd ?? 0}
                          onChange={(e) =>
                            setEditingConfig({ ...editingConfig, reward_usd: parseFloat(e.target.value) })
                          }
                          className="w-full px-3 py-2 border rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium mb-1">Min Friend Earning (USD)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={editingConfig.min_friend_earning_usd ?? 0}
                          onChange={(e) =>
                            setEditingConfig({ ...editingConfig, min_friend_earning_usd: parseFloat(e.target.value) })
                          }
                          className="w-full px-3 py-2 border rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium mb-1">Max Friends Per User</label>
                        <input
                          type="number"
                          value={editingConfig.max_friends_per_user ?? ""}
                          placeholder="Unlimited"
                          onChange={(e) =>
                            setEditingConfig({
                              ...editingConfig,
                              max_friends_per_user: e.target.value ? parseInt(e.target.value) : null,
                            })
                          }
                          className="w-full px-3 py-2 border rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium mb-1">Max Friends Per Day</label>
                        <input
                          type="number"
                          value={editingConfig.max_friends_per_day ?? ""}
                          placeholder="Unlimited"
                          onChange={(e) =>
                            setEditingConfig({
                              ...editingConfig,
                              max_friends_per_day: e.target.value ? parseInt(e.target.value) : null,
                            })
                          }
                          className="w-full px-3 py-2 border rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium mb-1">Total Budget (USD)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={editingConfig.total_budget_usd ?? ""}
                          placeholder="Unlimited"
                          onChange={(e) =>
                            setEditingConfig({
                              ...editingConfig,
                              total_budget_usd: e.target.value ? parseFloat(e.target.value) : null,
                            })
                          }
                          className="w-full px-3 py-2 border rounded-lg"
                        />
                      </div>
                    </div>

                    {config.task_type === "tier1" && (
                      <div>
                        <label className="block text-sm font-medium mb-1">Eligible Countries (comma-separated)</label>
                        <input
                          type="text"
                          value={editingConfig.eligible_countries?.join(", ") ?? ""}
                          onChange={(e) =>
                            setEditingConfig({
                              ...editingConfig,
                              eligible_countries: e.target.value.split(",").map((c) => c.trim().toUpperCase()),
                            })
                          }
                          className="w-full px-3 py-2 border rounded-lg font-mono text-sm"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  // View mode
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-lg font-bold">{config.title}</h3>
                        <p className="text-sm text-muted-foreground">{config.task_type}</p>
                      </div>
                      <div className="flex items-center gap-4">
                        <span
                          className={`px-3 py-1 rounded-full text-sm font-medium ${
                            config.enabled
                              ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300"
                              : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"
                          }`}
                        >
                          {config.enabled ? "Enabled" : "Disabled"}
                        </span>
                        <button
                          onClick={() => setEditingConfig(config)}
                          className="px-4 py-2 bg-muted rounded-lg hover:bg-muted/80"
                        >
                          Edit
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-4 text-sm">
                      <div>
                        <div className="text-muted-foreground">Reward</div>
                        <div className="font-semibold text-green-600">${formatMoney(config.reward_usd)}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Budget Used</div>
                        <div className="font-semibold">
                          ${formatMoney(config.budget_used_usd)}
                          {config.total_budget_usd && ` / $${formatMoney(config.total_budget_usd)}`}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Min Earning</div>
                        <div className="font-semibold">${formatMoney(config.min_friend_earning_usd)}</div>
                      </div>
                    </div>

                    {/* Warning for unlimited spending */}
                    {config.enabled && !config.max_friends_per_user && !config.total_budget_usd && (
                      <div className="mt-3 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                        <p className="text-sm text-yellow-800 dark:text-yellow-200 font-medium">
                          ⚠️ Warning: No per-user limit and no budget cap set. This task can spend unlimited funds.
                        </p>
                      </div>
                    )}

                    {config.task_type === "tier1" && config.eligible_countries.length > 0 && (
                      <div className="mt-3 pt-3 border-t">
                        <div className="text-xs text-muted-foreground mb-1">Eligible Countries:</div>
                        <div className="text-sm font-mono">{config.eligible_countries.join(", ")}</div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Special Tasks Controls */}
      <SpecialTasksSection />

      {/* Offer Tasks Controls */}
      <OfferTasksSection />

      {/* Special Tasks Controls */}
      <SpecialTasksSection />

      {/* Offer Tasks Controls */}
      <OfferTasksSection />

      {/* Signup Log */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Users className="h-6 w-6" />
            Signup Log
          </h2>
        </div>

        {/* Filters */}
        <div className="surface-card p-4 flex flex-wrap gap-4">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-sm font-medium mb-1">Search</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Referral code..."
                className="w-full pl-10 pr-3 py-2 border rounded-lg"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Task Type</label>
            <select
              value={selectedTaskType}
              onChange={(e) => setSelectedTaskType(e.target.value)}
              className="px-3 py-2 border rounded-lg"
            >
              <option value="all">All</option>
              <option value="tier1">Tier 1</option>
              <option value="all_countries">All Countries</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Status</label>
            <select
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="px-3 py-2 border rounded-lg"
            >
              <option value="all">All</option>
              <option value="joined">Joined</option>
              <option value="qualified">Qualified</option>
              <option value="paid">Paid</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        </div>

        {/* Signups Table */}
        {loadingSignups ? (
          <div className="surface-card p-8 text-center text-muted-foreground">
            Loading signups...
          </div>
        ) : filteredSignups.length === 0 ? (
          <div className="surface-card p-8 text-center text-muted-foreground">
            No signups found
          </div>
        ) : (
          <div className="surface-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b">
                  <tr>
                    <th className="text-left p-3 font-medium">Friend</th>
                    <th className="text-left p-3 font-medium">Task Type</th>
                    <th className="text-left p-3 font-medium">Code</th>
                    <th className="text-left p-3 font-medium">Country</th>
                    <th className="text-left p-3 font-medium">VPN</th>
                    <th className="text-left p-3 font-medium">Status</th>
                    <th className="text-left p-3 font-medium">Reward</th>
                    <th className="text-left p-3 font-medium">Date</th>
                    <th className="text-left p-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredSignups.map((signup) => (
                    <tr key={signup.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-medium">
                          {signup.profiles?.[0]?.username || "Unknown"}
                        </div>
                      </td>
                      <td className="p-3">
                        <span className="text-xs font-mono">{signup.task_type}</span>
                      </td>
                      <td className="p-3">
                        <span className="text-xs font-mono">{signup.referral_code}</span>
                      </td>
                      <td className="p-3">
                        <span className="text-xs">{signup.signup_country || "—"}</span>
                      </td>
                      <td className="p-3">
                        <span
                          className={`text-xs px-2 py-1 rounded ${
                            signup.vpn_status === "clean"
                              ? "bg-green-100 text-green-700"
                              : signup.vpn_status === "detected"
                              ? "bg-red-100 text-red-700"
                              : "bg-yellow-100 text-yellow-700"
                          }`}
                        >
                          {signup.vpn_status}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          {signup.status === "paid" && <CheckCircle className="h-4 w-4 text-green-500" />}
                          {signup.status === "rejected" && <XCircle className="h-4 w-4 text-red-500" />}
                          {signup.status === "qualified" && <Clock className="h-4 w-4 text-yellow-500" />}
                          <span className="text-xs">{signup.status}</span>
                        </div>
                        {signup.status_reason && (
                          <div className="text-xs text-muted-foreground mt-1">{signup.status_reason}</div>
                        )}
                      </td>
                      <td className="p-3">
                        {signup.reward_paid_usd ? (
                          <span className="text-green-600 font-semibold">
                            ${formatMoney(signup.reward_paid_usd)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="p-3 text-xs text-muted-foreground">
                        {new Date(signup.created_at).toLocaleDateString()}
                      </td>
                      <td className="p-3">
                        <div className="flex gap-2">
                          {signup.vpn_status !== "clean" && signup.status === "joined" && (
                            <button
                              onClick={() => handleAdminAction(signup.id, "approve")}
                              className="text-xs px-2 py-1 bg-green-100 text-green-700 rounded hover:bg-green-200"
                              title="Approve (mark VPN clean)"
                            >
                              Approve
                            </button>
                          )}
                          {signup.status !== "rejected" && (
                            <button
                              onClick={() => handleAdminAction(signup.id, "reject")}
                              className="text-xs px-2 py-1 bg-red-100 text-red-700 rounded hover:bg-red-200"
                              title="Reject"
                            >
                              Reject
                            </button>
                          )}
                          {signup.status === "paid" && (
                            <button
                              onClick={() => handleAdminAction(signup.id, "reverse")}
                              className="text-xs px-2 py-1 bg-orange-100 text-orange-700 rounded hover:bg-orange-200"
                              title="Reverse payment"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


// Special Tasks Section Component
function SpecialTasksSection() {
  const queryClient = useQueryClient();

  const { data: tasks, isLoading } = useQuery({
    queryKey: ["admin-special-tasks"],
    queryFn: async () => {
      const result = await adminListSpecialTasks();
      return result;
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ taskId, countsForReferral }: { taskId: string; countsForReferral: boolean }) => {
      return adminUpdateSpecialTaskCounts({ data: { taskId, countsForReferral } });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-special-tasks"] });
      toast.success("Special task updated successfully");
    },
    onError: (error: Error) => {
      toast.error(`Failed to update: ${error.message}`);
    },
  });

  const handleToggle = (taskId: string, currentValue: boolean) => {
    updateMutation.mutate({ taskId, countsForReferral: !currentValue });
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <h2 className="text-xl font-semibold">Special Tasks (counts_for_referral)</h2>
        <div className="surface-card p-8 text-center text-muted-foreground">
          Loading special tasks...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold">Special Tasks (counts_for_referral)</h2>
      <div className="surface-card p-5">
        <div className="mb-4">
          <p className="text-sm text-muted-foreground mb-2">
            Control which special tasks count toward task referrals. Toggle on to allow completion of this task to qualify referrals.
          </p>
          <p className="text-xs text-yellow-600 dark:text-yellow-400">
            ⚠️ Switch disabled for task types: referral_* and offer_completion
          </p>
        </div>

        <div className="space-y-3">
          {!tasks || tasks.length === 0 ? (
            <div className="text-center text-muted-foreground py-4">No special tasks found</div>
          ) : (
            tasks.map((task: any) => {
              const isDisabled = task.task_type.startsWith("referral_") || task.task_type === "offer_completion";
              const hasNoLimit = !task.per_user_limit;

              return (
                <div
                  key={task.id}
                  className={`flex items-center justify-between p-4 border rounded-lg ${
                    isDisabled ? "bg-muted/50 opacity-60" : "hover:bg-muted/30"
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="font-medium truncate">{task.title}</div>
                      <span className="text-xs font-mono text-muted-foreground">({task.task_type})</span>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      <span>Reward: ${formatMoney(task.reward_usd)}</span>
                      {hasNoLimit && (
                        <span className="flex items-center gap-1 text-yellow-600 dark:text-yellow-400">
                          <AlertTriangle className="h-3 w-3" />
                          No per-user limit
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={task.counts_for_referral}
                        disabled={isDisabled || updateMutation.isPending}
                        onChange={() => handleToggle(task.id, task.counts_for_referral)}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/20 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"></div>
                    </label>
                    <span className="text-xs font-medium min-w-[40px]">
                      {task.counts_for_referral ? "YES" : "NO"}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {tasks && tasks.some((t: any) => t.counts_for_referral && !t.per_user_limit) && (
          <div className="mt-4 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
            <p className="text-sm text-yellow-800 dark:text-yellow-200 font-medium">
              ⚠️ Warning: Some enabled tasks have no per-user limit. Users could repeatedly refer friends who complete these tasks.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// Offer Tasks Section Component
function OfferTasksSection() {
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");

  const { data: tasks, isLoading } = useQuery({
    queryKey: ["admin-offer-tasks"],
    queryFn: async () => {
      const result = await adminListOfferTasks();
      return result;
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ offerTaskId, countsForReferral }: { offerTaskId: string; countsForReferral: boolean | null }) => {
      return adminUpdateOfferTaskCounts({ data: { offerTaskId, countsForReferral } });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-offer-tasks"] });
      toast.success("Offer task updated successfully");
    },
    onError: (error: Error) => {
      toast.error(`Failed to update: ${error.message}`);
    },
  });

  const handleChange = (offerTaskId: string, value: "auto" | "count" | "dont_count") => {
    const countsForReferral = value === "auto" ? null : value === "count" ? true : false;
    updateMutation.mutate({ offerTaskId, countsForReferral });
  };

  const filteredTasks = tasks?.filter((task: any) => {
    if (!searchTerm) return true;
    const searchLower = searchTerm.toLowerCase();
    return (
      task.title_override?.toLowerCase().includes(searchLower) ||
      task.offers?.title?.toLowerCase().includes(searchLower)
    );
  }) || [];

  if (isLoading) {
    return (
      <div className="space-y-4">
        <h2 className="text-xl font-semibold">Offer Tasks (counts_for_referral)</h2>
        <div className="surface-card p-8 text-center text-muted-foreground">
          Loading offer tasks...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold">Offer Tasks (counts_for_referral)</h2>
      <div className="surface-card p-5">
        <div className="mb-4">
          <p className="text-sm text-muted-foreground mb-3">
            Control which offer tasks count toward task referrals. Auto mode excludes games and multi-step offers automatically.
          </p>

          <div className="flex gap-2 mb-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search offer tasks..."
                className="w-full pl-10 pr-3 py-2 border rounded-lg text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs mb-4">
            <div className="p-2 bg-blue-50 dark:bg-blue-900/20 rounded border border-blue-200 dark:border-blue-800">
              <div className="font-semibold mb-1">Auto (null)</div>
              <div className="text-muted-foreground">Excludes games & multi-step</div>
            </div>
            <div className="p-2 bg-green-50 dark:bg-green-900/20 rounded border border-green-200 dark:border-green-800">
              <div className="font-semibold mb-1">Count (true)</div>
              <div className="text-muted-foreground">Always counts</div>
            </div>
            <div className="p-2 bg-red-50 dark:bg-red-900/20 rounded border border-red-200 dark:border-red-800">
              <div className="font-semibold mb-1">Don't Count (false)</div>
              <div className="text-muted-foreground">Never counts</div>
            </div>
          </div>
        </div>

        <div className="space-y-2 max-h-[500px] overflow-y-auto">
          {filteredTasks.length === 0 ? (
            <div className="text-center text-muted-foreground py-8">
              {searchTerm ? "No matching offer tasks found" : "No offer tasks found"}
            </div>
          ) : (
            filteredTasks.map((task: any) => {
              const displayTitle = task.title_override || task.offers?.title || "Untitled Offer";
              const currentValue = task.counts_for_referral === null ? "auto" : task.counts_for_referral ? "count" : "dont_count";

              return (
                <div
                  key={task.id}
                  className="flex items-center justify-between p-3 border rounded-lg hover:bg-muted/30"
                >
                  <div className="flex-1 min-w-0 mr-4">
                    <div className="font-medium text-sm truncate mb-1">{displayTitle}</div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground">
                      <span>Reward: ${formatMoney(task.reward_usd)}</span>
                      <span className={`${task.auto_counts ? "text-green-600" : "text-gray-500"}`}>
                        Auto: {task.auto_counts ? "✓ Counts" : "✗ Excluded"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={currentValue}
                      onChange={(e) => handleChange(task.id, e.target.value as any)}
                      disabled={updateMutation.isPending}
                      className="text-sm px-3 py-1.5 border rounded-lg bg-background"
                    >
                      <option value="auto">Auto</option>
                      <option value="count">Count</option>
                      <option value="dont_count">Don't Count</option>
                    </select>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="mt-4 text-xs text-muted-foreground">
          Showing {filteredTasks.length} of {tasks?.length || 0} offer tasks
        </div>
      </div>
    </div>
  );
}
