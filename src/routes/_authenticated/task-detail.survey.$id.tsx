import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Check, Globe, Info, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { useState } from "react";

import { AppShell } from "@/components/AppShell";
import { BackLink } from "@/components/marketplace/Preview";
import { SectionHeading } from "@/components/SectionHeading";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { toPlainText } from "@/lib/text/plain-text";
import { formatMoney } from "@/lib/coinquest";
import { formatCountryLabel } from "@/lib/format-countries";
import { getSurveyTasks, startSurveyTaskFn, checkSurveyTaskEligibility } from "@/lib/survey-tasks.functions.user";

export const Route = createFileRoute("/_authenticated/task-detail/survey/$id")({
  head: () => ({ meta: [{ title: "Survey Task — CashGPT" }] }),
  component: SurveyTaskDetailPage,
});

// Helper to make URLs in text clickable
function renderTextWithLinks(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  
  return parts.map((part, i) => {
    if (part.match(urlRegex)) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-primary underline hover:text-primary/80"
        >
          {part}
        </a>
      );
    }
    return part;
  });
}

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
      if (!eligible.allowed) {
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
        <BackLink to="/task" label="Back to Microtasks" />
        <div className="mt-8 text-center text-sm text-muted-foreground">Loading...</div>
      </AppShell>
    );
  }

  if (!task) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <BackLink to="/task" label="Back to Microtasks" />
        <p className="mt-8 text-center text-sm text-muted-foreground">That task isn't available.</p>
      </AppShell>
    );
  }

  const steps: string[] = (Array.isArray(task.steps) ? task.steps : [])
    .map((step: unknown) => toPlainText(step))
    .filter((step: string) => step.length > 0);
  const devices = task.devices || [];
  const countryFlag = (task.countries?.length || 0) === 0 ? "🌍" : "🇺🇸";
  
  // Device label helper: only android and/or ios -> "Mobile"; only web -> "Web"; empty or mixed with web -> "Any device"
  let deviceLabel = "Any device";
  if (devices.length > 0) {
    const hasAndroid = devices.includes("android");
    const hasIos = devices.includes("ios");
    const hasWeb = devices.includes("web");
    
    if ((hasAndroid || hasIos) && !hasWeb) {
      deviceLabel = "Mobile";
    } else if (hasWeb && !hasAndroid && !hasIos) {
      deviceLabel = "Web";
    }
  }

  return (
    <AppShell subtitle="Tasks" mainClass="page-fade-in">
      <BackLink to="/task" label="Back to Microtasks" />

      <section className="premium-step-in mt-3 rounded-3xl bg-jade-gradient p-5 text-primary-foreground shadow-lift">
        <span className="inline-flex items-center gap-1 rounded-full bg-primary-foreground/20 px-2.5 py-1 text-xs font-bold">
          <Check className="size-3.5" />
          Auto Verified
        </span>
        <h1 className="mt-3 text-xl leading-tight">{task.title}</h1>
        <p className="text-amount mt-2 text-3xl leading-none text-gold">{formatMoney(task.reward_amount)}</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Globe className="size-3.5" /> {countryFlag} {formatCountryLabel(task.countries || [])}
          </p>
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Smartphone className="size-3.5" /> {deviceLabel}
          </p>
        </div>
        {task.slots_left !== null && task.slots_left > 0 && (
          <p className="mt-3 text-xs opacity-90">
            {task.slots_left} slot{task.slots_left === 1 ? "" : "s"} left
          </p>
        )}
      </section>

      {toPlainText(task.description) && (
        <>
          <SectionHeading
            variant="ribbon"
            icon={Info}
            iconSrc="/icons/icon-document-info.webp"
            title="About This Task"
          />
          <div className="surface-card p-4 text-sm leading-relaxed text-foreground whitespace-pre-line">
            {renderTextWithLinks(toPlainText(task.description))}
          </div>
        </>
      )}

      {steps.length > 0 && (
        <>
          <SectionHeading
            variant="ribbon"
            icon={Info}
            iconSrc="/icons/icon-document-info.webp"
            title="How To Complete"
          />
          <div className="surface-card p-4">
            <ol className="space-y-3">
              {steps.map((step: string, idx: number) => (
                <li key={idx} className="flex gap-3 text-sm">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                    {idx + 1}
                  </span>
                  <span className="flex-1 pt-0.5 leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        </>
      )}

      <div className="mt-6 pb-28">
        <Button
          variant="jade"
          size="lg"
          className="w-full"
          onClick={handleStart}
          disabled={starting}
        >
          {starting ? "Starting..." : "Start Survey"}
        </Button>
        <p className="mt-3 text-center text-xs text-muted-foreground">
          Your reward is credited automatically after you finish.
        </p>
      </div>
    </AppShell>
  );
}
