import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { useState } from "react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/coinquest";
import { 
  Settings, 
  Users, 
  CheckCircle, 
  XCircle, 
  Clock, 
  Search,
  Save,
  RotateCcw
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

      {/* Counts for Referral Toggles */}
      <div className="space-y-4">
        <h2 className="text-xl font-semibold">Task Eligibility Overrides</h2>
        <div className="surface-card p-5">
          <h3 className="font-semibold mb-3">Offer Tasks (counts_for_referral)</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Control which offer tasks count for task referrals. By default, games and multi-step offers are excluded.
          </p>
          <div className="space-y-3">
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
              <div className="flex-1">
                <div className="font-medium text-sm">Auto (null)</div>
                <div className="text-xs text-muted-foreground">Exclude games & multi-step offers automatically</div>
              </div>
            </div>
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
              <div className="flex-1">
                <div className="font-medium text-sm">Yes (true)</div>
                <div className="text-xs text-muted-foreground">Always count this offer task</div>
              </div>
            </div>
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
              <div className="flex-1">
                <div className="font-medium text-sm">No (false)</div>
                <div className="text-xs text-muted-foreground">Never count this offer task</div>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            💡 Set per offer task in the offer_tasks table: counts_for_referral column (null / true / false)
          </p>
        </div>

        <div className="surface-card p-5">
          <h3 className="font-semibold mb-3">Special Tasks (tasks.counts_for_referral)</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Control which special tasks count for task referrals. Not available for referral_* and offer_completion task types.
          </p>
          <div className="space-y-3">
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
              <div className="flex-1">
                <div className="font-medium text-sm">Enabled (true)</div>
                <div className="text-xs text-muted-foreground">This special task counts for referrals</div>
              </div>
            </div>
            <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
              <div className="flex-1">
                <div className="font-medium text-sm">Disabled (false, default)</div>
                <div className="text-xs text-muted-foreground">This special task does not count</div>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            💡 Set per special task in the tasks table: counts_for_referral column (true / false). Default: false.
          </p>
          <p className="text-xs text-yellow-600 dark:text-yellow-400 mt-2">
            ⚠️ Not allowed for task types: referral_*, offer_completion
          </p>
        </div>
      </div>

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
