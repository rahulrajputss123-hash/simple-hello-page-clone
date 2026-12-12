import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/States";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/coinquest";
import {
  listSurveyTasks,
  saveSurveyTask,
  deleteSurveyTask,
  toggleSurveyTask,
} from "@/lib/survey-tasks.functions";

type SurveyTask = Awaited<ReturnType<typeof listSurveyTasks>>[number];

const emptyForm = {
  id: undefined as string | undefined,
  title: "",
  description: "",
  network: "cpx" as "cpx" | "theoremreach",
  rewardAmount: "0.50",
  isActive: true,
  dailyLimit: "5",
  estimatedMinutes: "",
  maxSlots: "",
  countries: [] as string[],
  devices: [] as ("android" | "ios" | "web")[],
  displayMode: "classic" as "classic" | "microtask",
  steps: [] as string[],
};

type FormState = typeof emptyForm;

export function SurveyTasksManager() {
  const queryClient = useQueryClient();
  const fetchTasks = useServerFn(listSurveyTasks);
  const saveTask = useServerFn(saveSurveyTask);
  const toggleTask = useServerFn(toggleSurveyTask);
  const removeTask = useServerFn(deleteSurveyTask);

  const [form, setForm] = useState<FormState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SurveyTask | null>(null);

  const tasks = useQuery({
    queryKey: ["admin-survey-tasks"],
    queryFn: () => fetchTasks({}),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-survey-tasks"] });
  };

  const save = useMutation({
    mutationFn: (state: FormState) =>
      saveTask({
        data: {
          ...(state.id ? { id: state.id } : {}),
          title: state.title.trim(),
          description: state.description.trim() || undefined,
          network: state.network,
          rewardAmount: Number(state.rewardAmount) || 0,
          isActive: state.isActive,
          dailyLimit: Number(state.dailyLimit) || 0,
          estimatedMinutes: state.estimatedMinutes ? Number(state.estimatedMinutes) : null,
          maxSlots: state.maxSlots ? Number(state.maxSlots) : null,
          countries: state.countries,
          devices: state.devices,
          displayMode: state.displayMode,
          steps: state.steps.filter(s => s.trim()),
        },
      }),
    onSuccess: () => {
      toast.success("Survey task saved");
      setForm(null);
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const toggle = useMutation({
    mutationFn: (vars: { id: string; isActive: boolean }) => toggleTask({ data: vars }),
    onSuccess: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });

  const del = useMutation({
    mutationFn: (id: string) => removeTask({ data: { id } }),
    onSuccess: () => {
      toast.success("Survey task deleted");
      setPendingDelete(null);
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rows = tasks.data ?? [];

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="gold" onClick={() => setForm({ ...emptyForm })}>
          <Plus className="mr-1 h-4 w-4" /> New survey task
        </Button>
      </div>

      {tasks.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {!tasks.isLoading && rows.length === 0 && (
        <EmptyState
          title="No survey tasks yet"
          description="Create your first auto-approved survey microtask."
        />
      )}

      <div className="space-y-2">
        {rows.map((task) => {
          return (
            <div key={task.id} className="surface-card p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{task.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {task.network === "cpx" ? "CPX Research" : "TheoremReach"} ·{" "}
                    {formatMoney(Number(task.reward_amount))} · Daily limit:{" "}
                    {task.daily_limit === 0 ? "Unlimited" : task.daily_limit}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Display: {task.display_mode} · Slots:{" "}
                    {task.stats?.slots_max ? `${task.stats.slots_used}/${task.stats.slots_max}` : "∞"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Starts: {task.stats?.total_starts || 0} · Completions:{" "}
                    {task.stats?.total_completions || 0} · Rate:{" "}
                    {task.stats?.completion_rate?.toFixed(1) || 0}%
                  </p>
                  {task.stats?.by_display_mode && (
                    <p className="text-xs text-muted-foreground">
                      Classic: {task.stats.by_display_mode.classic.starts}→
                      {task.stats.by_display_mode.classic.completions} (
                      {task.stats.by_display_mode.classic.rate.toFixed(1)}%) · Microtask:{" "}
                      {task.stats.by_display_mode.microtask.starts}→
                      {task.stats.by_display_mode.microtask.completions} (
                      {task.stats.by_display_mode.microtask.rate.toFixed(1)}%)
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={task.is_active}
                    onCheckedChange={(value) => toggle.mutate({ id: task.id, isActive: value })}
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => {
                      setForm({
                        id: task.id,
                        title: task.title,
                        description: task.description || "",
                        network: task.network,
                        rewardAmount: String(task.reward_amount),
                        isActive: task.is_active,
                        dailyLimit: String(task.daily_limit),
                        estimatedMinutes: task.estimated_minutes ? String(task.estimated_minutes) : "",
                        maxSlots: task.max_slots ? String(task.max_slots) : "",
                        countries: task.countries || [],
                        devices: task.devices || [],
                        displayMode: task.display_mode,
                        steps: Array.isArray(task.steps) ? task.steps : [],
                      });
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="outline" onClick={() => setPendingDelete(task)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Dialog open={Boolean(form)} onOpenChange={(open) => !open && setForm(null)}>
        <DialogContent className="flex max-h-[100dvh] flex-col p-0">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-4">
            <DialogTitle>{form?.id ? "Edit survey task" : "New survey task"}</DialogTitle>
          </DialogHeader>
          {form && (
            <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
              <div>
                <Label>Display Mode</Label>
                <select
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                  value={form.displayMode}
                  onChange={(e) => setForm({ ...form, displayMode: e.target.value as "classic" | "microtask" })}
                >
                  <option value="classic">Classic (separate section)</option>
                  <option value="microtask">Microtask style (campaign card)</option>
                </select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Classic = Quick Surveys section. Microtask = Available Tasks list with campaign-style card.
                </p>
              </div>
              
              <div>
                <Label>Title</Label>
                <Input
                  value={form.title}
                  placeholder="e.g. CPX Research Survey"
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </div>
              
              <div>
                <Label>Description (optional)</Label>
                <Textarea
                  value={form.description}
                  placeholder="Describe what users need to do"
                  rows={3}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Used in microtask cards and detail view
                </p>
              </div>
              
              <div>
                <Label>Steps (optional)</Label>
                <div className="space-y-2">
                  {form.steps.map((step, index) => (
                    <div key={index} className="flex gap-2">
                      <Input
                        value={step}
                        placeholder={`Step ${index + 1}`}
                        onChange={(e) => {
                          const newSteps = [...form.steps];
                          newSteps[index] = e.target.value;
                          setForm({ ...form, steps: newSteps });
                        }}
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        onClick={() => {
                          const newSteps = form.steps.filter((_, i) => i !== index);
                          setForm({ ...form, steps: newSteps });
                        }}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setForm({ ...form, steps: [...form.steps, ""] })}
                  >
                    <Plus className="mr-1 h-3 w-3" /> Add Step
                  </Button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Numbered steps shown in detail view
                </p>
              </div>
              
              <div>
                <Label>Network</Label>
                <select
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                  value={form.network}
                  onChange={(e) => setForm({ ...form, network: e.target.value as "cpx" | "theoremreach" })}
                >
                  <option value="cpx">CPX Research</option>
                  <option value="theoremreach">TheoremReach</option>
                </select>
              </div>
              
              <div>
                <Label>Fixed Reward ($)</Label>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="e.g. 0.50"
                  value={form.rewardAmount}
                  onChange={(e) => setForm({ ...form, rewardAmount: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Users receive this fixed amount regardless of survey payout
                </p>
              </div>
              
              <div>
                <Label>Estimated Minutes (optional)</Label>
                <Input
                  type="number"
                  min="1"
                  placeholder="e.g. 5"
                  value={form.estimatedMinutes}
                  onChange={(e) => setForm({ ...form, estimatedMinutes: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Shown as "X min" in task cards
                </p>
              </div>
              
              <div>
                <Label>Daily Limit Per User</Label>
                <Input
                  type="number"
                  min="0"
                  placeholder="0 = unlimited"
                  value={form.dailyLimit}
                  onChange={(e) => setForm({ ...form, dailyLimit: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  How many times a user can complete this task per day (0 = unlimited)
                </p>
              </div>
              
              <div>
                <Label>Max Slots (Total) (optional)</Label>
                <Input
                  type="number"
                  min="1"
                  placeholder="Leave empty for unlimited"
                  value={form.maxSlots}
                  onChange={(e) => setForm({ ...form, maxSlots: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Maximum completions across all users (empty = unlimited)
                </p>
              </div>
              
              <div>
                <Label>Countries (optional)</Label>
                <Input
                  value={form.countries.join(", ")}
                  placeholder="e.g. US, CA, GB (empty = worldwide)"
                  onChange={(e) => {
                    const countries = e.target.value
                      .split(",")
                      .map(c => c.trim().toUpperCase())
                      .filter(c => c);
                    setForm({ ...form, countries });
                  }}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Comma-separated country codes (empty = worldwide)
                </p>
              </div>
              
              <div>
                <Label>Devices</Label>
                <div className="mt-2 flex flex-wrap gap-3">
                  {(["android", "ios", "web"] as const).map((device) => (
                    <label key={device} className="flex items-center gap-2">
                      <Checkbox
                        checked={form.devices.includes(device)}
                        onCheckedChange={(checked) => {
                          const newDevices = checked
                            ? [...form.devices, device]
                            : form.devices.filter(d => d !== device);
                          setForm({ ...form, devices: newDevices });
                        }}
                      />
                      <span className="text-sm capitalize">{device}</span>
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Empty = all devices allowed
                </p>
              </div>
              
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={form.isActive}
                    onCheckedChange={(v) => setForm({ ...form, isActive: v })}
                  />
                  Active
                </label>
              </div>
              
              <div className="rounded-lg border border-dashed border-blue-300 bg-blue-50/50 p-3 dark:border-blue-700 dark:bg-blue-950/20">
                <p className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                  💡 How Survey Tasks Work
                </p>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  <li>• Auto-approved, no proof required</li>
                  <li>• Fixed reward amount (not survey payout)</li>
                  <li>• One-time token per user/task/provider</li>
                  <li>• Geo/device filtering with fail-closed logic</li>
                </ul>
              </div>
            </div>
          )}
          <DialogFooter className="shrink-0 border-t border-border px-6 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button
              variant="jade"
              disabled={save.isPending || !form?.title.trim()}
              onClick={() => form && save.mutate(form)}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this survey task?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.title} will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingDelete && del.mutate(pendingDelete.id)}
              disabled={del.isPending}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
