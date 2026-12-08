import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Pencil, Plus, Trash2 } from "lucide-react";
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
  network: "cpx" as "cpx" | "theoremreach",
  rewardAmount: "0.50",
  isActive: true,
  dailyLimit: "5",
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
          network: state.network,
          rewardAmount: Number(state.rewardAmount) || 0,
          isActive: state.isActive,
          dailyLimit: Number(state.dailyLimit) || 0,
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
                    {task.completions_count} completed
                  </p>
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
                        network: task.network,
                        rewardAmount: String(task.reward_amount),
                        isActive: task.is_active,
                        dailyLimit: String(task.daily_limit),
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
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit survey task" : "New survey task"}</DialogTitle>
          </DialogHeader>
          {form && (
            <div className="space-y-3">
              <div>
                <Label>Title</Label>
                <Input
                  value={form.title}
                  placeholder="e.g. CPX Research Survey"
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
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
                <Label>Daily Limit</Label>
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
                  <li>• Provider revenue logged admin-only</li>
                </ul>
              </div>
            </div>
          )}
          <DialogFooter>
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
