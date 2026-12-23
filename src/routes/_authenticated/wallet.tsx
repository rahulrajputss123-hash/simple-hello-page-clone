import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowDownToLine, ArrowRightLeft, Check, Plus, Receipt, ShieldCheck, Wallet } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { track } from "@/lib/analytics/track";

import { AppShell } from "@/components/AppShell";
import { SectionHeading } from "@/components/SectionHeading";
import { EmptyState } from "@/components/States";
import { SuccessBurst } from "@/components/SuccessBurst";
import { useCountUp } from "@/hooks/useCountUp";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { MIN_WITHDRAWAL, formatDateTime, formatMoney } from "@/lib/coinquest";
import { formatReward } from "@/lib/format-reward";
import {
  maskPayoutMethod,
  PAYOUT_METHODS,
  payoutMethodLabel,
  payoutMethodSpec,
  type PayoutFieldName,
  type PayoutMethodType,
} from "@/lib/payout-methods";
import { cancelWithdrawal, createWithdrawal, savePayoutMethod, transferEarningsToAdvertiser } from "@/lib/coinquest.functions";

export const Route = createFileRoute("/_authenticated/wallet")({
  head: () => ({
    meta: [
      { title: "Wallet — CashGPT" },
      { name: "description", content: "Track your balance, transactions and withdrawals." },
      { property: "og:title", content: "Wallet — CashGPT" },
      { property: "og:description", content: "Track your balance, transactions and withdrawals." },
    ],
  }),
  component: WalletPage,
});

/** Loose email check for the gift-card / PayPal fields. */
function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Bucket amount for privacy-preserving analytics */
function bucketAmount(amount: number): string {
  if (amount < 10) return "under_10";
  if (amount < 50) return "10_50";
  if (amount < 100) return "50_100";
  return "over_100";
}

type DraftFields = Partial<Record<PayoutFieldName, string>>;

function MoveToCampBalanceSection({
  balance,
  pending,
  onSuccess,
}: {
  balance: number;
  pending: number;
  onSuccess: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const transfer = useServerFn(transferEarningsToAdvertiser);

  const available = balance - pending;
  const requestedAmount = Number(amount) || 0;
  const canTransfer = requestedAmount >= 5 && requestedAmount <= available && confirmed;

  const transferMutation = useMutation({
    mutationFn: () =>
      transfer({
        data: {
          amount: requestedAmount,
          idempotencyKey,
        },
      }),
    onSuccess: () => {
      toast.success(
        `${formatMoney(requestedAmount)} moved to Campaign Balance. You can now use it to fund campaigns.`,
      );
      setOpen(false);
      setAmount("");
      setConfirmed(false);
      onSuccess();
    },
    onError: (error: Error) => {
      // Handle "no advertiser account" error - redirect to onboarding
      if (
        error.message.includes("advertiser account") ||
        error.message.includes("advertiser onboarding")
      ) {
        toast.error(error.message, {
          action: {
            label: "Start Onboarding",
            onClick: () => {
              window.location.href = "/advertiser/onboarding";
            },
          },
          duration: 10000,
        });
      } else {
        toast.error(error.message || "Transfer failed");
      }
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className="mt-4 w-full gap-2"
          disabled={available < 5}
        >
          <ArrowRightLeft className="size-4" />
          Move to Campaign Balance
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to Campaign Balance</DialogTitle>
          <DialogDescription>
            Transfer earnings to fund your advertiser campaigns. This is one-way and cannot be
            reversed.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-xl bg-muted/50 p-3 space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Available:</span>
              <span className="font-semibold">{formatMoney(available)}</span>
            </div>
            {pending > 0 && (
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Pending (cannot move):</span>
                <span>{formatMoney(pending)}</span>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="transfer-amount">Amount to move ($5 minimum)</Label>
            <div className="flex gap-2">
              <Input
                id="transfer-amount"
                type="number"
                inputMode="decimal"
                placeholder="5.00"
                min="5"
                max={available}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={transferMutation.isPending}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setAmount(available.toFixed(2))}
                disabled={available < 5 || transferMutation.isPending}
              >
                Max
              </Button>
            </div>
            {requestedAmount > 0 && requestedAmount < 5 && (
              <p className="text-xs text-destructive">Minimum transfer is $5.00</p>
            )}
            {requestedAmount > available && (
              <p className="text-xs text-destructive">
                Insufficient balance (available: {formatMoney(available)})
              </p>
            )}
          </div>

          <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 p-3 space-y-3">
            <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
              ⚠️ One-Way Transfer
            </p>
            <p className="text-xs text-amber-800 dark:text-amber-200">
              Money moved to Campaign Balance can only be used to fund campaigns. It cannot be moved
              back to your earnings wallet or withdrawn.
            </p>
            <div className="flex items-start gap-2">
              <Checkbox
                id="confirm-one-way"
                checked={confirmed}
                onCheckedChange={(checked) => setConfirmed(checked === true)}
                disabled={transferMutation.isPending}
              />
              <label
                htmlFor="confirm-one-way"
                className="text-xs leading-relaxed text-amber-900 dark:text-amber-100 cursor-pointer"
              >
                I understand this is one-way. Moved money cannot return to my earnings or be
                withdrawn.
              </label>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={transferMutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="default"
            onClick={() => transferMutation.mutate()}
            disabled={!canTransfer || transferMutation.isPending}
          >
            {transferMutation.isPending ? "Moving..." : `Move ${formatMoney(requestedAmount)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CancelReason = "waited_too_long" | "change_amount" | "other";
const CANCEL_REASONS: Array<{ value: CancelReason; label: string }> = [
  { value: "waited_too_long", label: "Waited too long" },
  { value: "change_amount", label: "Need to change the amount" },
  { value: "other", label: "Other" },
];

function WalletPage() {
  const { session, profile } = useAuth();
  const queryClient = useQueryClient();
  const withdraw = useServerFn(createWithdrawal);
  const cancel = useServerFn(cancelWithdrawal);
  const savePayout = useServerFn(savePayoutMethod);
  const [amount, setAmount] = useState("");
  const [methodId, setMethodId] = useState<string>("");
  const [methodOpen, setMethodOpen] = useState(false);
  /** Pending withdrawal the user is about to cancel + optional reason (analytics only). */
  const [cancelTarget, setCancelTarget] = useState<{ id: string; reason: CancelReason | "" } | null>(null);
  const withdrawViewed = useRef(false);
  /** Bumped on a successful withdrawal to replay the one-shot burst. Display-only. */
  const [burstKey, setBurstKey] = useState(0);
  // Add-payout-method draft state.
  const [draftType, setDraftType] = useState<PayoutMethodType>("upi");
  const [draftLabel, setDraftLabel] = useState("");
  const [draftFields, setDraftFields] = useState<DraftFields>({});

  const balance = Number(profile?.wallet_balance ?? 0);
  const pending = Number(profile?.held_balance ?? 0);
  const lifetime = Number(profile?.lifetime_earned ?? 0);
  // Display-only count-up for the headline balance.
  const shownBalance = useCountUp(balance);

  // Track wallet view when page loads
  useEffect(() => {
    track("wallet_view", {
      balance_bucket: bucketAmount(balance),
    });
  }, []); // Only track once on mount

  const transactions = useQuery({
    queryKey: ["transactions", session?.user.id],
    enabled: Boolean(session),
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase
        .from("wallet_transactions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(50);
      return data ?? [];
    },
  });

  const methods = useQuery({
    queryKey: ["payout-methods", session?.user.id],
    enabled: Boolean(session),
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase.from("payout_methods").select("*");
      return data ?? [];
    },
  });

  const withdrawals = useQuery({
    queryKey: ["withdrawals", session?.user.id],
    enabled: Boolean(session),
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase
        .from("withdrawal_requests")
        .select("*")
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const addMethod = useMutation({
    mutationFn: async (values: { type: PayoutMethodType; label: string; fields: DraftFields }) => {
      await savePayout({
        data: {
          methodType: values.type,
          label: values.label.trim() || payoutMethodLabel(values.type),
          holderName: values.fields["holder_name"]?.trim() || null,
          upiId: values.fields["upi_id"]?.trim() || null,
          paypalEmail: values.fields["paypal_email"]?.trim() || null,
          accountNumber: values.fields["account_number"]?.trim() || null,
          countryBankCode: values.fields["country_bank_code"]?.trim() || null,
          bankName: values.fields["bank_name"]?.trim() || null,
          country: values.fields["country"]?.trim() || null,
          giftCardRecipientEmail: values.fields["gift_card_recipient_email"]?.trim() || null,
          walletAddress: values.fields["wallet_address"]?.trim() || null,
          binancePayId: values.fields["binance_pay_id"]?.trim() || null,
        },
      });
    },
    onSuccess: () => {
      toast.success("Payout method saved.");
      setMethodOpen(false);
      setDraftFields({});
      setDraftLabel("");
      void queryClient.invalidateQueries({ queryKey: ["payout-methods"] });
    },
    onError: (error: Error) => toast.error(error.message || "Couldn't save that payout method."),
  });

  const requestWithdrawal = useMutation({
    mutationFn: () => {
      const withdrawAmount = Number(amount);
      
      
      return withdraw({ data: { amount: withdrawAmount, payoutMethodId: methodId } });
    },
    onSuccess: () => {
      const withdrawAmount = Number(amount);
      
      // Track withdraw submit success
      track("withdraw_submit", {
        amount_bucket: bucketAmount(withdrawAmount),
      });
      
      toast.success("Withdrawal requested — we'll review it shortly.");
      setAmount("");
      setBurstKey((key) => key + 1);
      window.setTimeout(() => setBurstKey(0), 900);
      void queryClient.invalidateQueries({ queryKey: ["withdrawals", session?.user.id] });
      void queryClient.invalidateQueries({ queryKey: ["transactions", session?.user.id] });
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
    },
    onError: (error: Error) => toast.error(error.message || "Withdrawal failed."),
  });

  const cancelRequest = useMutation({
    mutationFn: (vars: { id: string; reason: CancelReason | "" }) => cancel({ data: { id: vars.id } }),
    onSuccess: (_data, vars) => {
      track("withdraw_cancel", { reason: vars.reason || "none" });
      setCancelTarget(null);
      toast.success("Request cancelled and funds returned.");
      void queryClient.invalidateQueries({ queryKey: ["withdrawals", session?.user.id] });
      void queryClient.invalidateQueries({ queryKey: ["transactions", session?.user.id] });
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
    },
    onError: (error: Error) => toast.error(error.message || "Couldn't cancel that request."),
  });

  const canWithdraw =
    Number(amount) >= MIN_WITHDRAWAL && Number(amount) <= balance - pending && Boolean(methodId);

  // Calculate network fee preview for crypto methods
  const selectedMethod = methods.data?.find((m) => m.id === methodId);
  const selectedSpec = selectedMethod ? payoutMethodSpec(selectedMethod.method_type) : null;
  const networkFee = selectedSpec?.networkFeeUsd ?? 0;
  const methodMinimum = selectedSpec?.minWithdrawalUsd ?? MIN_WITHDRAWAL;
  const netAmount = Number(amount) > 0 ? Number(amount) - networkFee : 0;

  return (
    <AppShell subtitle="Wallet" mainClass="page-fade-in">
      <section className="wallet-balance-glow rounded-3xl bg-jade-gradient p-5 text-primary-foreground">
        <p className="text-sm opacity-80">Available balance</p>
        <p className="text-amount mt-1 text-4xl">{formatMoney(shownBalance)}</p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-2xl bg-primary-foreground/10 px-3 py-2">
            <p className="opacity-75">Pending</p>
            <p className="text-amount">{formatMoney(pending)}</p>
          </div>
          <div className="rounded-2xl bg-primary-foreground/10 px-3 py-2">
            <p className="opacity-75">Lifetime</p>
            <p className="text-amount">{formatMoney(lifetime)}</p>
          </div>
        </div>
      </section>

      {/* Move to Campaign Balance section */}
      <MoveToCampBalanceSection
        balance={balance}
        pending={pending}
        onSuccess={() => {
          void queryClient.invalidateQueries({ queryKey: ["profile"] });
          void queryClient.invalidateQueries({ queryKey: ["transactions"] });
        }}
      />

      <div className="surface-card mt-4 flex items-start gap-3 p-4">
        <ShieldCheck className="mt-0.5 size-5 text-primary" />
        <div>
          <p className="font-semibold">Manual payout review</p>
          <p className="text-xs text-muted-foreground">
            Every withdrawal is reviewed by our team, usually within 48 hours.
          </p>
        </div>
      </div>

      <SectionHeading
        variant="ribbon"
        icon={Wallet}
        iconSrc="/icons/icon-wallet.webp"
        title="Withdraw"
        action={
          <Dialog open={methodOpen} onOpenChange={setMethodOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline" className="gap-1">
                <Plus className="size-3.5" /> Method
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add payout method</DialogTitle>
                <DialogDescription>Where should we send your money?</DialogDescription>
              </DialogHeader>
              <form
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  const spec = payoutMethodSpec(draftType);
                  if (!spec?.available) {
                    toast.error("Choose an available payout method.");
                    return;
                  }
                  const missing = spec.fields.find((f) => !(draftFields[f.name] ?? "").trim());
                  if (missing) {
                    toast.error(`${missing.label} is required.`);
                    return;
                  }
                  const emailField = spec.fields.find(
                    (f) => f.inputType === "email" && !isEmail(draftFields[f.name] ?? ""),
                  );
                  if (emailField) {
                    toast.error(`Enter a valid ${emailField.label.toLowerCase()}.`);
                    return;
                  }
                  addMethod.mutate({ type: spec.type, label: draftLabel, fields: draftFields });
                }}
              >
                {/* Card-based method picker (replaces the old dropdown). */}
                <div className="space-y-2">
                  <Label>Payout method</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {PAYOUT_METHODS.map((spec) => {
                      const selected = draftType === spec.type;
                      return (
                        <button
                          key={spec.type}
                          type="button"
                          aria-pressed={selected}
                          aria-disabled={!spec.available}
                          data-testid={`payout-method-${spec.type}`}
                          onClick={() => {
                            if (!spec.available) {
                              toast.info(spec.comingSoonMessage ?? `${spec.label} is coming soon.`);
                              return;
                            }
                            setDraftType(spec.type);
                            setDraftFields({});
                          }}
                          className={`relative flex items-start gap-2 rounded-2xl border p-2.5 text-left transition-all ${
                            !spec.available
                              ? "cursor-not-allowed border-border bg-background-alt opacity-70"
                              : selected
                                ? "border-primary bg-primary/5 shadow-soft"
                                : "border-border bg-card hover:border-primary/40"
                          }`}
                        >
                          <span
                            aria-hidden
                            className={`grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold ${spec.iconClass}`}
                          >
                            {spec.monogram}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-semibold leading-tight">
                              {spec.label}
                            </span>
                            <span className="mt-0.5 block text-[10px] leading-tight text-muted-foreground">
                              {spec.tagline}
                            </span>
                          </span>
                          {selected && spec.available && (
                            <Check
                              className="absolute right-2 top-2 size-3.5 text-primary"
                              aria-hidden
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="label">Label</Label>
                  <Input
                    id="label"
                    value={draftLabel}
                    onChange={(e) => setDraftLabel(e.target.value)}
                    maxLength={60}
                    placeholder="e.g. My main account"
                  />
                </div>

                {/* Type-specific fields. */}
                {(payoutMethodSpec(draftType)?.fields ?? []).map((field) => (
                  <div key={field.name} className="space-y-1.5">
                    <Label htmlFor={`field-${field.name}`}>{field.label}</Label>
                    <Input
                      id={`field-${field.name}`}
                      type={field.inputType ?? "text"}
                      maxLength={field.maxLength}
                      placeholder={field.placeholder}
                      value={draftFields[field.name] ?? ""}
                      onChange={(e) =>
                        setDraftFields((current) => ({ ...current, [field.name]: e.target.value }))
                      }
                      data-testid={`payout-field-${field.name}`}
                    />
                    {/* Binance Pay helper text */}
                    {draftType === "binance_pay" && field.name === "binance_pay_id" && (
                      <p className="text-xs text-muted-foreground">
                        Sent in USDT to your Binance Pay ID. No network fee. Make sure the ID is correct, payouts cannot be reversed.
                      </p>
                    )}
                  </div>
                ))}

                {/* Crypto network warning */}
                {payoutMethodSpec(draftType)?.networkWarning && (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 p-3 text-xs text-amber-900 dark:text-amber-100">
                    {payoutMethodSpec(draftType)?.networkWarning}
                  </div>
                )}

                {/* Method info for crypto */}
                {payoutMethodSpec(draftType)?.networkLabel && (
                  <div className="rounded-xl bg-primary/5 border border-primary/10 p-3 space-y-1 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Network:</span>
                      <span className="font-semibold">{payoutMethodSpec(draftType)?.networkLabel}</span>
                    </div>
                    {payoutMethodSpec(draftType)?.minWithdrawalUsd && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Minimum withdrawal:</span>
                        <span className="font-semibold">{formatMoney(payoutMethodSpec(draftType)!.minWithdrawalUsd!)}</span>
                      </div>
                    )}
                    {payoutMethodSpec(draftType)?.networkFeeUsd && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Network fee:</span>
                        <span className="font-semibold">{formatMoney(payoutMethodSpec(draftType)!.networkFeeUsd!)}</span>
                      </div>
                    )}
                  </div>
                )}

                <DialogFooter>
                  <Button
                    type="submit"
                    variant="jade"
                    disabled={addMethod.isPending}
                    data-testid="payout-save-method"
                  >
                    Save method
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />

      <div className="surface-card relative space-y-4 p-4">
        <div className="space-y-1.5">
          <Label htmlFor="amount">Amount (min {formatMoney(MIN_WITHDRAWAL)})</Label>
          <Input
            id="amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            onFocus={() => {
              // User started a withdrawal: count it once per page visit.
              if (withdrawViewed.current) return;
              withdrawViewed.current = true;
              track("withdraw_view", { balance_bucket: bucketAmount(balance) });
            }}
            placeholder="5.00"
          />
        </div>

        {/* Saved methods first — pick one without re-entering details. */}
        {(methods.data ?? []).length > 0 && (
          <div className="space-y-1.5">
            <Label>Saved payout methods</Label>
            <ul className="grid gap-2" data-testid="wallet-saved-methods">
              {(methods.data ?? []).map((method) => {
                const spec = payoutMethodSpec(method.method_type);
                const selected = methodId === method.id;
                return (
                  <li key={method.id}>
                    <button
                      type="button"
                      onClick={() => setMethodId(method.id)}
                      aria-pressed={selected}
                      data-testid={`wallet-saved-method-${method.id}`}
                      className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-all ${
                        selected
                          ? "border-primary bg-primary/5 shadow-soft"
                          : "border-border bg-card hover:border-primary/40"
                      }`}
                    >
                      <span
                        aria-hidden
                        className={`grid size-9 shrink-0 place-items-center rounded-full text-sm font-bold ${
                          spec?.iconClass ?? "bg-background-alt text-muted-foreground"
                        }`}
                      >
                        {spec?.monogram ?? "?"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">
                          {method.label || payoutMethodLabel(method.method_type)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {payoutMethodLabel(method.method_type)} ·{" "}
                          {maskPayoutMethod(method) || "No details"}
                        </span>
                      </span>
                      {selected && <Check className="size-4 shrink-0 text-primary" aria-hidden />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Crypto network warning */}
        {selectedSpec?.networkWarning && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 p-3 text-xs text-amber-900 dark:text-amber-100">
            {selectedSpec.networkWarning}
          </div>
        )}

        {/* Network fee preview for crypto */}
        {networkFee > 0 && Number(amount) > 0 && (
          <div className="rounded-xl bg-primary/5 border border-primary/10 p-3 space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Withdrawal amount:</span>
              <span className="font-semibold">{formatMoney(Number(amount))}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Network fee:</span>
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                −{formatMoney(networkFee)}
              </span>
            </div>
            <div className="flex justify-between text-sm border-t border-primary/10 pt-1 mt-1">
              <span className="font-semibold">You receive:</span>
              <span className="font-bold text-primary">{formatMoney(netAmount)}</span>
            </div>
          </div>
        )}

        {/* Method-specific minimum */}
        {selectedSpec && methodMinimum > MIN_WITHDRAWAL && Number(amount) < methodMinimum && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            ⚠️ Minimum withdrawal for {selectedSpec.label} is {formatMoney(methodMinimum)}
          </p>
        )}

        <Button
          variant="gold"
          className="w-full gap-2"
          disabled={!canWithdraw || requestWithdrawal.isPending || Number(amount) < methodMinimum}
          onClick={() => requestWithdrawal.mutate()}
          data-testid="wallet-request-withdrawal"
        >
          <ArrowDownToLine className="size-4" /> Request withdrawal
        </Button>
        {!methods.data?.length && (
          <p className="text-center text-xs text-muted-foreground">
            Add a payout method above to withdraw.
          </p>
        )}
        {burstKey > 0 && <SuccessBurst key={burstKey} />}
        <Dialog open={cancelTarget !== null} onOpenChange={(o) => !o && !cancelRequest.isPending && setCancelTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Cancel this withdrawal?</DialogTitle>
              <DialogDescription>
                Funds return to your wallet. Why are you cancelling? (optional)
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2" data-testid="withdraw-cancel-reasons">
              {CANCEL_REASONS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={cancelTarget?.reason === r.value}
                  onClick={() => setCancelTarget((t) => (t ? { ...t, reason: r.value } : t))}
                  className={`rounded-2xl border p-3 text-left text-sm transition-all ${
                    cancelTarget?.reason === r.value
                      ? "border-primary bg-primary/5"
                      : "border-border bg-card hover:border-primary/40"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCancelTarget(null)} disabled={cancelRequest.isPending}>
                Keep request
              </Button>
              <Button
                variant="destructive"
                disabled={cancelRequest.isPending}
                onClick={() => cancelTarget && cancelRequest.mutate(cancelTarget)}
              >
                {cancelRequest.isPending ? "Cancelling..." : "Cancel request"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <SectionHeading
        variant="ribbon"
        icon={ArrowDownToLine}
        iconSrc="/icons/icon-download-receive.webp"
        title="Withdrawals"
      />
      {!withdrawals.data?.length ? (
        <EmptyState
          icon={ArrowDownToLine}
          title="No withdrawals yet"
          description={`Reach ${formatMoney(MIN_WITHDRAWAL)} to make your first cash-out.`}
        />
      ) : (
        <ul className="space-y-2">
          {withdrawals.data.map((request) => (
            <li key={request.id} className="surface-card p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-amount">{formatMoney(request.amount)}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(request.created_at)}
                  </p>
                  {request.network_fee && Number(request.network_fee) > 0 && (
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Network fee: {formatMoney(request.network_fee)} · You receive:{" "}
                      {formatMoney(request.amount - Number(request.network_fee))}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-background-alt px-2.5 py-1 text-[11px] font-semibold capitalize">
                    {request.status}
                  </span>
                  {request.status === "pending" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setCancelTarget({ id: request.id, reason: "" })}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <SectionHeading
        variant="ribbon"
        icon={Receipt}
        iconSrc="/icons/icon-wallet-transactions.webp"
        title="Transactions"
      />
      {transactions.isLoading ? (
        <Skeleton className="h-24 w-full rounded-2xl" />
      ) : !transactions.data?.length ? (
        <EmptyState
          icon={Receipt}
          title="No transactions yet"
          description="Watch an ad or finish a task to see your first credit here."
        />
      ) : (
        <ul className="stagger-fade-children space-y-2">
          {transactions.data.map((tx) => (
            <li key={tx.id} className="surface-card flex items-center justify-between p-3">
              <div className="min-w-0">
                <p className="truncate font-semibold">{tx.description || tx.kind}</p>
                <p className="text-xs text-muted-foreground">{formatDateTime(tx.created_at)}</p>
              </div>
              <span
                className={
                  Number(tx.amount) >= 0
                    ? "text-amount text-accent-foreground"
                    : "text-amount text-destructive"
                }
              >
                {Number(tx.amount) >= 0 ? "+" : "−"}
                {/* Show 3 decimals for earnings, 2 decimals for withdrawals */}
                {tx.kind === 'earned' || tx.kind === 'bonus' || tx.kind === 'held'
                  ? formatReward(Math.abs(Number(tx.amount)))
                  : formatMoney(Math.abs(Number(tx.amount)))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </AppShell>
  );
}
