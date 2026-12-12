import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, ArrowLeft, Check, Globe, ListOrdered, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { useState } from "react";

import { AppShell } from "@/components/AppShell";
import { SectionHeading } from "@/components/SectionHeading";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { formatMoney } from "@/lib/coinquest";
import { formatCountryLabel } from "@/lib/format-countries";
import { getSurveyTasks, startSurveyTaskFn, checkSurveyTaskEligibility } from "@/lib/survey-tasks.functions.user";

export const Route = createFileRoute("/_authenticated/task-detail/survey/$id")({
  head: () => ({ meta: [{ title: "Survey Task — CashGPT" }] }),
  component: SurveyTaskDetailPage,
});

function SurveyTaskDetailPage() {
  const { id } = Route.useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const fetchTasks = useServerFn(getSurveyTasks);
  const startTask = useServerFn(startSurveyTaskFn);
  const checkEligibility = useServerFn(checkSurveyTaskEligibility);
  const [starting, setStarting] = useState(false);

  const tasks = useQuery({
    queryKey: ["survey-tasks", session?.user.id],
    queryFn: () => fetchTasks({}),
    enabled: Boolean(session),
  });

  const task = tasks.data?.find((t: any) => t.id === id);

  const handleStart = async () => {
    if (!task) return;
    
    setStarting(true);
    try {
      // Check eligibility first
      const eligible = await checkEligibility({ data: { taskId: id } });
      if (!eligible.canStart) {
        toast.error(eligible.reason || "Cannot start this task");
        setStarting(false);
        return;
      }

      // Start task
      const result = await startTask({ data: { taskId: id } });
      if (result.url) {
        window.open(result.url, "_blank", "noopener,noreferrer");
        toast.success("Survey opened! Complete it to earn your reward.");
      } else {
        toast.error("Could not start survey");
      }
    } catch (error) {
      console.error("Failed to start survey:", error);
      toast.error(error instanceof Error ? error.message : "Failed to start survey");
    } finally {
      setStarting(false);
    }
  };

  if (tasks.isLoading) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <div className="flex items-center justify-center py-12">
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </AppShell>
    );
  }

  if (!task) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <div className="surface-card flex flex-col items-center gap-3 p-8 text-center">
          <AlertTriangle className="h-12 w-12 text-muted-foreground" />
          <div>
            <h2 className="text-lg font-semibold">Task Not Available</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              This survey task is no longer available or you are not eligible to complete it.
            </p>
          </div>
          <Button asChild className="mt-2">
            <Link to="/task">
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to Tasks
            </Link>
          </Button>
        </div>
      </AppShell>
    );
  }

  const steps = Array.isArray(task.steps) ? task.steps : [];
  const devices = task.devices || [];
  const deviceLabel = devices.length === 0 
    ? "Any device" 
    : devices.length === 1 
    ? devices[0].charAt(0).toUpperCase() + devices[0].slice(1)
    : devices.map((d: string) => d.charAt(0).toUpperCase() + d.slice(1)).join(", ");

  return (
    <AppShell subtitle="Tasks" mainClass="page-fade-in">
      <Link
        to="/task"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to tasks
      </Link>

      {/* Header Card */}
      <div className="surface-card overflow-hidden p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-mint/20 px-2.5 py-1 text-xs font-semibold text-primary">
              <Check className="h-3.5 w-3.5" />
              Auto Verified
            </div>
            <h1 className="text-xl font-bold">{task.title}</h1>
          </div>
          <div className="shrink-0 text-right">
            <div className="rounded-xl bg-gold/10 px-4 py-2">
              <div className="text-2xl font-extrabold text-gold-dark">
                {formatMoney(task.reward_amount)}
              </div>
              <div className="text-xs text-muted-foreground">Reward</div>
            </div>
          </div>
        </div>
      </div>

      {/* Info Grid */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="surface-card p-4">
          <div className="flex items-center gap-2 text-sm">
            <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="line-clamp-1 font-medium">
              {formatCountryLabel(task.countries)}
            </span>
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="flex items-center gap-2 text-sm">
            <Smartphone className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="line-clamp-1 font-medium">{deviceLabel}</span>
          </div>
        </div>
        {task.estimated_minutes && (
          <div className="surface-card p-4">
            <div className="text-sm">
              <span className="text-muted-foreground">Time: </span>
              <span className="font-medium">{task.estimated_minutes} min</span>
            </div>
          </div>
        )}
        {task.slots_left !== null && (
          <div className="surface-card p-4">
            <div className="text-sm">
              <span className="text-muted-foreground">Slots: </span>
              <span className="font-medium">{task.slots_left} left</span>
            </div>
          </div>
        )}
      </div>

      {/* Description */}
      {task.description && (
        <div className="surface-card mt-4 p-5">
          <SectionHeading icon={ListOrdered} title="About" size="sm" />
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
            {task.description}
          </p>
        </div>
      )}

      {/* Steps */}
      {steps.length > 0 && (
        <div className="surface-card mt-4 p-5">
          <SectionHeading icon={ListOrdered} title="How to complete" size="sm" />
          <ol className="mt-3 space-y-2">
            {steps.map((step, idx) => (
              <li key={idx} className="flex gap-3 text-sm">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                  {idx + 1}
                </span>
                <span className="flex-1 pt-0.5 leading-relaxed">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Start Button */}
      <div className="mt-6">
        <Button
          className="w-full"
          size="lg"
          disabled={starting}
          onClick={handleStart}
        >
          {starting ? "Starting..." : "Start Survey"}
        </Button>
      </div>
    </AppShell>
  );
}
