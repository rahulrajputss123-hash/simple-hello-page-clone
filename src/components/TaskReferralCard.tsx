import { useState, memo } from "react";
import { Link } from "@tanstack/react-router";
import { Users, Copy, Check } from "lucide-react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/coinquest";
import { useServerFn } from "@tanstack/react-start";
import { generateTaskReferralLink } from "@/lib/coinquest.functions";

type TaskReferralCardProps = {
  taskType: "tier1" | "all_countries";
  reward: number;
  title: string;
  description: string;
  flag: string;
};

export const TaskReferralCard = memo(function TaskReferralCard({
  taskType,
  reward,
  title,
  description,
  flag,
}: TaskReferralCardProps) {
  const [copied, setCopied] = useState(false);
  const generateLink = useServerFn(generateTaskReferralLink);

  const handleCopyLink = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    
    try {
      const link = await generateLink({ data: { taskType } });
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Link copied to clipboard!");
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      toast.error("Failed to copy link");
    }
  };

  return (
    <Link
      to="/task-referral/$taskType"
      params={{ taskType }}
      className="surface-card hover-lift press-feedback block p-4"
      data-testid={`task-referral-card-${taskType}`}
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-2xl" role="img" aria-label="flag">
            {flag}
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            <Users className="h-4 w-4 text-muted-foreground shrink-0" />
            <h3 className="font-semibold text-sm truncate">{title}</h3>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleCopyLink}
            className="p-1.5 hover:bg-accent rounded-md transition-colors"
            aria-label="Copy referral link"
          >
            {copied ? (
              <Check className="h-4 w-4 text-green-500" />
            ) : (
              <Copy className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
          <span className="font-bold text-primary text-lg">${formatMoney(reward)}</span>
        </div>
      </div>

      <p className="mt-2 text-xs text-muted-foreground line-clamp-2">{description}</p>

      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Check className="h-3.5 w-3.5" />
        <span>Auto verify</span>
      </div>
    </Link>
  );
});
