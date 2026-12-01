import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Camera, Check, Globe, ImagePlus, Info, ListOrdered, Smartphone, X } from "lucide-react";
import { toast } from "sonner";
import { useRef, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { SectionHeading } from "@/components/SectionHeading";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BackLink, VerificationBadge } from "@/components/marketplace/Preview";
import { useAuth } from "@/lib/auth";
import { formatMoney } from "@/lib/coinquest";
import { listActiveCampaigns, recordClick, submitProofForCampaign, requestCampaignProofUploadUrls } from "@/lib/marketplace.functions";
import { resizeAndConvertToWebP } from "@/lib/image-resize";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/microtask/$id")({
  head: () => ({ meta: [{ title: "Task details — CashGPT" }] }),
  component: MicrotaskDetailPage,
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

function MicrotaskDetailPage() {
  const { id } = Route.useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const fetchCampaigns = useServerFn(listActiveCampaigns);
  const clickFn = useServerFn(recordClick);
  const submitProofFn = useServerFn(submitProofForCampaign);

  const campaigns = useQuery({
    queryKey: ["active-campaigns", session?.user.id],
    queryFn: () => fetchCampaigns({}),
    enabled: Boolean(session),
  });

  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  // Proof submission state
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const clickMutation = useMutation({
    mutationFn: () =>
      clickFn({
        data: {
          campaignId: id,
          userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
        },
      }),
    onSuccess: (result) => {
      setRedirectUrl(result.redirectUrl ?? null);
      if (result.redirectUrl) {
        if (popupRef.current && !popupRef.current.closed) {
          popupRef.current.location.href = result.redirectUrl;
        } else {
          window.location.href = result.redirectUrl;
        }
        toast.success("Offer opened. Complete it to earn your reward.");
      } else {
        toast.success("Task started! Complete it and your reward will be credited automatically.");
      }
    },
    onError: (err) => {
      popupRef.current?.close();
      popupRef.current = null;
      const msg = err instanceof Error ? err.message : "Something went wrong";
      const detail = msg.match(/detail[=: ]+([a-z_]+)/i)?.[1]?.toLowerCase();
      const description = msg.includes("MKT_NOT_AVAILABLE")
        ? "This campaign is no longer available."
        : msg.includes("MKT_NOT_ELIGIBLE") && detail === "country"
          ? "This campaign is not available in your country."
          : msg.includes("MKT_NOT_ELIGIBLE") && detail === "device"
            ? "This campaign does not support your device."
            : msg.includes("MKT_NOT_ELIGIBLE") && detail === "age"
              ? "You are not eligible for this campaign's age requirements."
              : msg.includes("MKT_NOT_ELIGIBLE") && detail === "linked"
                ? "You are not eligible for this campaign because of an account link."
                : msg.includes("MKT_NO_SLOTS")
                  ? "This task is full. All slots have been taken."
                  : msg.includes("MKT_ALREADY_DONE")
                    ? "You already completed this task."
                    : "We couldn't start this task. Please try again.";
      toast.error("Couldn't start task", { description });
    },
  });

  const uploadUrlsFn = useServerFn(requestCampaignProofUploadUrls);

  const proofMutation = useMutation({
    mutationFn: async () => {
      try {
        if (!session?.user.id) throw new Error("Please sign in to submit proof.");

        const c = campaigns.data?.find((campaign) => campaign.id === id);
        if (!c) throw new Error("Task not found.");

        let proofPaths: string[] = [];

        // Skip upload step if no files (text-only proof)
        if (files.length > 0) {
          // Request signed upload URLs
          setUploadProgress(`Preparing upload...`);
          const response = await uploadUrlsFn({
            data: {
              campaignId: id,
              fileCount: files.length,
            },
          });

          if (!response || !response.uploadUrls || !Array.isArray(response.uploadUrls)) {
            throw new Error("Failed to get upload URLs from server");
          }

          // Upload files in parallel
          const uploadPromises = files.map(async (file, index) => {
            const urlData = response.uploadUrls[index];
            if (!urlData || !urlData.uploadUrl || !urlData.path) {
              throw new Error(`Invalid upload URL data for file ${index + 1}`);
            }

            const { uploadUrl, path } = urlData;
            
            setUploadProgress(`Uploading ${index + 1}/${files.length}`);
            
            const uploadResponse = await fetch(uploadUrl, {
              method: "PUT",
              body: file,
              headers: {
                "Content-Type": file.type,
              },
            });

            if (!uploadResponse.ok) {
              throw new Error(`Failed to upload ${file.name}`);
            }

            return path;
          });

          proofPaths = await Promise.all(uploadPromises);
        }

        // Submit proof with paths (empty array for text-only)
        setUploadProgress("Submitting...");
        return submitProofFn({
          data: {
            campaignId: id,
            proofPaths,
            fieldValues,
            userNote: notes,
          },
        });
      } catch (err) {
        console.error("Proof submission error:", err);
        // Re-throw to let onError handle it
        throw err;
      }
    },
    onSuccess: () => {
      setUploadProgress(null);
      toast.success("Proof submitted! We'll review it soon.");
      navigate({ to: "/my-submissions" });
    },
    onError: (err) => {
      setUploadProgress(null);
      const msg = err instanceof Error ? err.message : "Could not submit proof";
      
      // Map technical errors to friendly messages
      let description = msg;
      
      // Network/upload errors
      if (msg.includes("Failed to upload") || msg.includes("Failed to fetch")) {
        description = "Upload failed. Please check your internet connection and try again.";
      } else if (msg.includes("Invalid upload URL") || msg.includes("Failed to get upload URLs")) {
        description = "Something went wrong preparing the upload. Please try again.";
      }
      // Zod validation errors - map to friendly messages
      else if (msg.includes("Expected") || msg.includes("Required") || msg.includes("Invalid")) {
        description = "Please check that you've filled in all required fields correctly.";
      }
      // Extract detail from MKT errors
      else {
        const detailMatch = msg.match(/DETAIL:\s*(.+?)(?:\n|$)/i) || msg.match(/detail[=: ]+(.+?)(?:\n|$)/i);
        const detail = detailMatch?.[1]?.trim();
        
        if (msg.includes("MKT_NO_SLOTS")) {
          description = "This task is full. All slots have been taken.";
        } else if (msg.includes("MKT_ALREADY_DONE")) {
          description = "You already completed this task.";
        } else if (msg.includes("MKT_NOT_ELIGIBLE") && detail?.toLowerCase() === "country") {
          description = "This campaign is not available in your country.";
        } else if (msg.includes("MKT_NOT_ELIGIBLE") && detail?.toLowerCase() === "device") {
          description = "This campaign does not support your device.";
        } else if (msg.includes("MKT_NOT_ELIGIBLE") && detail?.toLowerCase() === "age") {
          description = "You are not eligible for this campaign's age requirements.";
        } else if (msg.includes("MKT_NOT_ELIGIBLE") && detail?.toLowerCase() === "linked") {
          description = "You are not eligible because of an account link.";
        } else if (msg.includes("MKT_NOT_AVAILABLE")) {
          description = "This campaign is no longer available.";
        } else if (msg.includes("MKT_INVALID_PROOF") && detail) {
          description = detail; // Show the DETAIL message directly
        } else if (msg.includes("MKT_INVALID_PROOF")) {
          description = msg.replace(/^[A-Z_]+: /, "");
        }
      }
      
      setErrorMessage(description);
      toast.error("Couldn't submit proof", { description });
    },
  });

  const c = campaigns.data?.find((campaign) => campaign.id === id);

  if (campaigns.isPending) {
    return (
      <AppShell subtitle="Tasks" mainClass="page-fade-in">
        <BackLink to="/task" label="Back to Microtasks" />
        <Skeleton className="mt-3 h-48 rounded-3xl" />
        <Skeleton className="mt-3 h-32 rounded-2xl" />
      </AppShell>
    );
  }

  if (!c) {
    return (
      <AppShell subtitle="Tasks">
        <BackLink to="/task" label="Back to Microtasks" />
        <p className="mt-8 text-center text-sm text-muted-foreground">That task isn't available.</p>
      </AppShell>
    );
  }

  const proof = c.verification === "proof";
  const countryFlag = c.countries.length === 0 ? "🌍" : "🇺🇸";
  const countryLabel = c.countries.length === 0 ? "Worldwide" : c.countries.join(", ");

  // Derive proof_mode for old campaigns
  const proofMode = c.proofMode || null;
  const proofFields = c.proofFields ?? [];
  const minImages = c.proofMinImages ?? 1;
  const maxImages = c.proofMaxImages ?? 3;
  
  let derivedMode = proofMode;
  if (!derivedMode && proof) {
    const hasRequiredFields = proofFields.some((f: any) => f.required);
    if (minImages >= 1 && !hasRequiredFields) {
      derivedMode = "screenshot";
    } else if (minImages === 0 && proofFields.length > 0) {
      derivedMode = "text";
    } else {
      derivedMode = "both";
    }
  }

  const showImages = proof && derivedMode !== "text";
  const showFields = proof && derivedMode !== "screenshot";

  // Handle proof form submission
  const handleProofSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    // Validate based on proof_mode
    const hasImages = files.length > 0;
    const hasFieldValues = proofFields.some((field: any) => fieldValues[field.key]?.trim());

    if (derivedMode === "either") {
      if (!hasImages && !hasFieldValues) {
        setErrorMessage("Please provide either a screenshot or fill in the details below.");
        return;
      }
    } else if (derivedMode === "both") {
      if (files.length < minImages) {
        setErrorMessage(`Please upload at least ${minImages} image${minImages === 1 ? "" : "s"}.`);
        return;
      }
      for (const field of proofFields) {
        if (field.required && !fieldValues[field.key]?.trim()) {
          setErrorMessage(`${field.label} is required.`);
          return;
        }
      }
    } else if (derivedMode === "screenshot") {
      if (files.length < minImages) {
        setErrorMessage(`Please upload at least ${minImages} image${minImages === 1 ? "" : "s"}.`);
        return;
      }
    } else if (derivedMode === "text") {
      for (const field of proofFields) {
        if (field.required && !fieldValues[field.key]?.trim()) {
          setErrorMessage(`${field.label} is required.`);
          return;
        }
      }
    }

    // Validate max images
    if (files.length > maxImages) {
      setErrorMessage(`Maximum ${maxImages} images allowed.`);
      return;
    }

    // Validate field lengths
    for (const field of proofFields) {
      const value = fieldValues[field.key] || "";
      if (value.length > field.maxLen) {
        setErrorMessage(`${field.label} must be ${field.maxLen} characters or less.`);
        return;
      }
    }

    proofMutation.mutate();
  };

  return (
    <AppShell subtitle="Tasks" mainClass="page-fade-in">
      <BackLink to="/task" label="Back to Microtasks" />

      <section className="premium-step-in mt-3 rounded-3xl bg-jade-gradient p-5 text-primary-foreground shadow-lift">
        <VerificationBadge verification={c.verification} size="md" />
        <h1 className="mt-3 text-xl leading-tight">{c.title}</h1>
        <p className="text-amount mt-2 text-3xl leading-none text-gold">{formatMoney(c.reward)}</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Globe className="size-3.5" /> {countryFlag} {countryLabel}
          </p>
          <p className="inline-flex items-center gap-1.5 rounded-xl bg-primary-foreground/10 px-3 py-2">
            <Smartphone className="size-3.5" /> {proof ? "Mobile" : "Any device"}
          </p>
        </div>
        {c.slotsLeft !== null && c.slotsLeft > 0 && (
          <p className="mt-3 text-xs opacity-90">
            {c.slotsLeft} slot{c.slotsLeft === 1 ? "" : "s"} left
          </p>
        )}
      </section>

      <SectionHeading
        variant="ribbon"
        icon={Info}
        iconSrc="/icons/icon-document-info.webp"
        title="About This Task"
      />
      <div className="surface-card p-4 text-sm leading-relaxed text-foreground whitespace-pre-line">
        {renderTextWithLinks(c.description)}
      </div>

      {proof ? (
        <div className="mt-3">
          <SectionHeading
            variant="ribbon"
            icon={Camera}
            iconSrc="/icons/icon-cloud-upload.webp"
            title="Submit Your Proof"
          />
          <form className="surface-card space-y-4 p-4" onSubmit={handleProofSubmit}>
            {c.proofDescription && (
              <div className="space-y-1.5">
                <Label className="text-sm font-semibold">What to submit</Label>
                <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm text-primary whitespace-pre-line">
                  {renderTextWithLinks(c.proofDescription)}
                </div>
              </div>
            )}

            {derivedMode === "either" && (
              <div className="rounded-xl border border-gold/30 bg-gold/10 p-3 text-sm text-gold-dark">
                Upload a screenshot <strong>OR</strong> fill the details below. One of them is enough.
              </div>
            )}

            {c.proofExampleUrl && (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Example of a good proof:</Label>
                <div className="overflow-hidden rounded-xl border border-border">
                  <img
                    src={c.proofExampleUrl}
                    alt="Proof example"
                    className="w-full object-contain bg-background-alt"
                  />
                </div>
              </div>
            )}

            {showImages && maxImages > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="proof-file">
                  {derivedMode === "either" ? "Option 1: Screenshot" : "Screenshot"}{minImages > 1 ? "s" : ""}{" "}
                  {derivedMode === "either" ? "" : minImages > 0 && `(${minImages}-${maxImages} required)`}
                </Label>
                {preview ? (
                  <div className="relative overflow-hidden rounded-2xl border border-border">
                    <img
                      src={preview}
                      alt="Proof preview"
                      className="max-h-72 w-full object-contain bg-background-alt"
                    />
                    <button
                      type="button"
                      aria-label="Remove screenshot"
                      className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-card shadow-soft"
                      onClick={() => {
                        setPreview(null);
                        setFiles([]);
                      }}
                    >
                      <X className="size-4" />
                    </button>
                    {files.length > 1 && (
                      <div className="absolute bottom-2 right-2 rounded-full bg-card px-2 py-1 text-xs font-semibold">
                        +{files.length - 1} more
                      </div>
                    )}
                  </div>
                ) : (
                  <label
                    htmlFor="proof-file"
                    data-testid="proof-upload"
                    className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-border bg-background-alt px-4 py-8 text-center"
                  >
                    <ImagePlus className="size-7 text-primary" />
                    <span className="text-sm font-semibold">
                      Tap to add screenshot{maxImages > 1 ? "s" : ""}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      PNG, JPG or WebP · up to {maxImages} images, 5 MB each
                    </span>
                  </label>
                )}
                <input
                  id="proof-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple={maxImages > 1}
                  className="sr-only"
                  onChange={async (e) => {
                    const selected = Array.from(e.target.files ?? []);
                    const maxSize = 5 * 1024 * 1024; // 5MB
                    
                    // Validate file types and sizes
                    const valid = selected.filter((file) => {
                      const validType = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
                      const validSize = file.size <= maxSize;
                      
                      if (!validType) {
                        setErrorMessage("Please upload only JPEG, PNG, or WebP images.");
                        return false;
                      }
                      if (!validSize) {
                        setErrorMessage(`Each image must be 5 MB or smaller. "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB.`);
                        return false;
                      }
                      return true;
                    }).slice(0, maxImages);
                    
                    if (valid.length === 0) {
                      return;
                    }
                    
                    if (selected.length > maxImages) {
                      setErrorMessage(`Maximum ${maxImages} images allowed.`);
                    }
                    
                    // Compress images
                    setUploadProgress(`Compressing ${valid.length} image${valid.length > 1 ? 's' : ''}...`);
                    try {
                      const compressed = await Promise.all(
                        valid.map(file => resizeAndConvertToWebP(file, 1600, 0.8))
                      );
                      
                      setFiles(compressed);
                      setPreview(compressed[0] ? URL.createObjectURL(compressed[0]) : null);
                      if (compressed.length > 0) {
                        setErrorMessage(null);
                      }
                      setUploadProgress(null);
                    } catch (error) {
                      setErrorMessage("Failed to compress images. Please try again.");
                      setUploadProgress(null);
                    }
                  }}
                />
              </div>
            )}

            {showFields && proofFields.length > 0 && (
              <div className="space-y-3">
                {derivedMode === "either" && (
                  <Label className="text-sm font-medium">Option 2: Fill in the details</Label>
                )}
                {proofFields.map((field: any) => (
                  <div key={field.key} className="space-y-1.5">
                    <Label htmlFor={`field-${field.key}`}>
                      {field.label} {derivedMode !== "either" && field.required && <span className="text-destructive">*</span>}
                    </Label>
                    <Input
                      id={`field-${field.key}`}
                      maxLength={field.maxLen}
                      placeholder={field.label}
                      value={fieldValues[field.key] || ""}
                      onChange={(e) => setFieldValues({ ...fieldValues, [field.key]: e.target.value })}
                      required={field.required}
                    />
                    <p className="text-[11px] text-muted-foreground">Max {field.maxLen} characters</p>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="proof-notes">Notes (optional)</Label>
              <Textarea
                id="proof-notes"
                rows={3}
                maxLength={500}
                placeholder="Anything the reviewer should know?"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            {errorMessage && (
              <p className="text-sm text-destructive">{errorMessage}</p>
            )}

            <Button
              type="submit"
              variant="gold"
              size="lg"
              className="w-full"
              disabled={proofMutation.isPending || uploadProgress !== null}
              data-testid="proof-submit"
            >
              {uploadProgress || (proofMutation.isPending ? "Submitting..." : "Submit proof")}
            </Button>
            
            <p className="text-xs text-center text-muted-foreground">
              Your reward is credited after approval, usually within 48 hours.
            </p>
          </form>
        </div>
      ) : (
        <div className="mt-6">
          <Button
            variant="jade"
            size="lg"
            className="w-full"
            data-testid="start-task-btn"
            onClick={() => {
              popupRef.current =
                c.verification === "auto" ? window.open("about:blank", "_blank") : null;
              clickMutation.mutate();
            }}
            disabled={clickMutation.isPending}
          >
            {clickMutation.isPending ? "Starting..." : "Start Task"}
          </Button>
          {redirectUrl && (
            <a
              href={redirectUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 block text-center text-sm font-semibold text-primary underline"
            >
              Open offer
            </a>
          )}
          <p className="mt-3 text-center text-xs text-muted-foreground">
            Your reward is credited automatically after you finish.
          </p>
        </div>
      )}

      <p className="mt-6 text-center text-[11px] text-muted-foreground">
        Have a submission that was rejected?{" "}
        <Link to="/my-submissions" className="font-semibold text-primary">
          See My Submissions
        </Link>
      </p>
    </AppShell>
  );
}
