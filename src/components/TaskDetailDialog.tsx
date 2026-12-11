/**
 * TaskDetailDialog - Detail view for survey and offer tasks in microtask mode
 * 
 * Shows title, description, numbered steps, reward, and Start button.
 * No proof upload - uses existing survey/offer start logic.
 */

import { Globe, Info, ListOrdered, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatReward } from "@/lib/format-reward";
import { cn } from "@/lib/utils";

type TaskDetailDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: {
    id: string;
    title: string;
    description: string;
    reward: number;
    estimatedTime: string;
    country: string;
    countryFlag: string;
    device: string;
    slotsLeft: number | null;
    steps?: string[];
    type: "survey" | "offer";
  };
  onStart: () => void;
  starting: boolean;
};

export function TaskDetailDialog({
  open,
  onOpenChange,
  task,
  onStart,
  starting,
}: TaskDetailDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0">
        <div className="max-h-[85vh] overflow-y-auto">
          {/* Header */}
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-4">
            <h2 className="text-lg font-bold">Task Details</h2>
            <button
              onClick={() => onOpenChange(false)}
              className="grid size-8 place-items-center rounded-full hover:bg-muted"
              aria-label="Close"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Content */}
          <div className="space-y-4 p-5">
            {/* Reward Banner */}
            <section className="rounded-2xl bg-jade-gradient p-5 text-primary-foreground shadow-lift">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-xl font-bold leading-tight">{task.title}</h3>
                <p className="text-amount shrink-0 text-right text-3xl leading-none text-gold">
                  {formatReward(task.reward)}
                </p>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
                  <Globe className="size-3.5" /> {task.countryFlag} {task.country}
                </p>
                <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
                  <Smartphone className="size-3.5" /> {task.device}
                </p>
              </div>
              <div className="mt-3 flex items-center gap-3 text-xs opacity-90">
                <span>{task.estimatedTime}</span>
                {task.slotsLeft !== null && (
                  <>
                    <span>•</span>
                    <span>
                      {task.slotsLeft} slot{task.slotsLeft === 1 ? "" : "s"} left
                    </span>
                  </>
                )}
              </div>
            </section>

            {/* Description */}
            <section className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Info className="size-4 text-primary" />
                <span>About This Task</span>
              </div>
              <div className="surface-card whitespace-pre-line p-4 text-sm leading-relaxed">
                {task.description}
              </div>
            </section>

            {/* Steps */}
            {task.steps && task.steps.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <ListOrdered className="size-4 text-primary" />
                  <span>How to Complete</span>
                </div>
                <ol className="surface-card space-y-3 p-4">
                  {task.steps.map((step, index) => (
                    <li key={index} className="flex gap-3 text-sm">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                        {index + 1}
                      </span>
                      <span className="flex-1 leading-relaxed">{step}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* Start Button */}
            <Button
              variant="jade"
              size="lg"
              className="w-full"
              onClick={onStart}
              disabled={starting}
            >
              {starting ? "Starting..." : "Start Task"}
            </Button>

            <p className="text-center text-xs text-muted-foreground">
              {task.type === "survey" 
                ? "Your reward is credited automatically when you complete qualifying surveys." 
                : "Your reward is credited automatically after you complete the offer."}
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
