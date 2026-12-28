import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/coinquest";
import {
  adminListTaskReferralConfigs,
  adminUpdateTaskReferralConfig,
  adminListTaskReferralSignups,
  adminOverrideTaskReferral,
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

function TaskReferralsAdmin() {
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedTaskType, setSelectedTaskType] = useState<string>("all");
  const [selectedStatus, setSelectedStatus] = useState<string>("all");
  const [editingConfig, setEditingConfig] = useState<Partial<TaskConfig> | null>(null);

  // Fetch configs via server function
  const { data: configs, isLoading: loadingConfigs } = useQuery({
    queryKey: ["admin-task-referral-configs"],
    queryFn: async () => {
      const data = await adminListTaskReferralConfigs();
      return data as TaskConfig[];
    },
  });

  // Fetch signups via server function
  const { data: signups, isLoading: loadingSignups } = useQuery({
    queryKey: ["admin-task-referral-signups", selectedTaskType, selectedStatus, searchTerm],
    queryFn: async () => {
      return adminListTaskReferralSignups({
        data: {
          taskType: selectedTaskType,
          status: selectedStatus,
          search: searchTerm || undefined,
          limit: 100,
        },
      });
    },
  });

  // Update config mutation via server function
  const updateConfigMutation = useMutation({
    mutationFn: async (config: Partial<TaskConfig>) => {
      if (!config.task_type) throw new Error("Task type required");
      
      return adminUpdateTaskReferralConfig({
        data: {
          taskType: config.task_type,
          enabled: config.enabled,
          title: config.title,
          description: config.description,
          rewardUsd: config.reward_usd,
          eligibleCountries: config.eligible_countries,
          requireVpnCheck: config.require_vpn_check,
          allowedTypes: config.allowed_types,
          minFriendEarningUsd: config.min_friend_earning_usd,
          maxFriendsPerUser: config.max_friends_per_user,
          maxFriendsPerDay: config.max_friends_per_day,
          totalBudgetUsd: config.total_budget_usd,
        },
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-task-referral-configs"] });
      toast.success("Configuration updated successfully");
      setEditingConfig(null);
    },
    onError: (error: Error) => {
      toast.error(`Failed to update: ${error.message}`);
    },
  });

  // Admin action mutation via server function
  const adminActionMutation = useMutation({
    mutationFn: async ({ signupId, action, reason }: { signupId: string; action: string; reason: string }) => {
      return adminOverrideTaskReferral({
        data: {
          signupId,
          action: action as "approve" | "reject" | "reverse",
          reason,
        },
      });
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["admin-task-referral-signups"] });
      toast.success(`Action completed: ${result?.result || "success"}`);
    },
    onError: (error: Error) => {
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

  return (
    <AppShell subtitle="Admin">
    <div className="container max-w-6xl py-6 space-y-8">
      <Link to="/admin" className="text-sm text-muted-foreground underline">
        ← Back to admin
      </Link>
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
                        <label className="block text-sm font-medium mb-1">Require VPN Check</label>
                        <input
                          type="checkbox"
                          checked={editingConfig.require_vpn_check ?? true}
                          onChange={(e) =>
                            setEditingConfig({ ...editingConfig, require_vpn_check: e.target.checked })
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

                    {/* Allowed Types */}
                    <div>
                      <label className="block text-sm font-medium mb-2">Allowed Task Types</label>
                      <div className="grid grid-cols-3 gap-2">
                        {["offer_task", "survey_task", "microtask", "quest", "special_task"].map((type) => (
                          <label key={type} className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={editingConfig.allowed_types?.includes(type) ?? false}
                              onChange={(e) => {
                                const current = editingConfig.allowed_types || [];
                                const updated = e.target.checked
                                  ? [...current, type]
                                  : current.filter((t) => t !== type);
                                setEditingConfig({ ...editingConfig, allowed_types: updated });
                              }}
                              className="h-4 w-4"
                            />
                            <span>{type.replace("_", " ")}</span>
                          </label>
                        ))}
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
                      <div>
                        <div className="text-muted-foreground">VPN Check</div>
                        <div className="font-semibold">{config.require_vpn_check ? "Required" : "Not Required"}</div>
                      </div>
                      <div className="col-span-2">
                        <div className="text-muted-foreground">Allowed Types</div>
                        <div className="font-semibold text-xs">{config.allowed_types.join(", ")}</div>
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
        ) : !signups || signups.length === 0 ? (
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
                  {signups.map((signup: any) => (
                    <tr key={signup.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-medium">{signup.friendUsername}</div>
                      </td>
                      <td className="p-3">
                        <span className="text-xs font-mono">{signup.taskType}</span>
                      </td>
                      <td className="p-3">
                        <span className="text-xs font-mono">{signup.referralCode}</span>
                      </td>
                      <td className="p-3">
                        <span className="text-xs">{signup.signupCountry || "—"}</span>
                      </td>
                      <td className="p-3">
                        <span
                          className={`text-xs px-2 py-1 rounded ${
                            signup.vpnStatus === "clean"
                              ? "bg-green-100 text-green-700"
                              : signup.vpnStatus === "detected"
                              ? "bg-red-100 text-red-700"
                              : "bg-yellow-100 text-yellow-700"
                          }`}
                        >
                          {signup.vpnStatus}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          {signup.status === "paid" && <CheckCircle className="h-4 w-4 text-green-500" />}
                          {signup.status === "rejected" && <XCircle className="h-4 w-4 text-red-500" />}
                          {signup.status === "qualified" && <Clock className="h-4 w-4 text-yellow-500" />}
                          <span className="text-xs">{signup.status}</span>
                        </div>
                        {signup.statusReason && (
                          <div className="text-xs text-muted-foreground mt-1">{signup.statusReason}</div>
                        )}
                      </td>
                      <td className="p-3">
                        {signup.rewardPaidUsd ? (
                          <span className="text-green-600 font-semibold">
                            ${formatMoney(signup.rewardPaidUsd)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="p-3 text-xs text-muted-foreground">
                        {new Date(signup.createdAt).toLocaleDateString()}
                      </td>
                      <td className="p-3">
                        <div className="flex gap-2">
                          {signup.vpnStatus !== "clean" && signup.status === "joined" && (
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
    </AppShell>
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
                      <span>Reward: ${formatMoney(task.reward)}</span>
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
                      <span>Reward: ${formatMoney(task.reward_amount)}</span>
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
