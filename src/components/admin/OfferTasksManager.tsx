import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Pencil, Plus, Search, Trash2, X } from "lucide-react";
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
import { formatMoney, formatDateTime } from "@/lib/coinquest";
import {
  listOfferTasks,
  saveOfferTask,
  deleteOfferTask,
  searchOffersForTasks,
  getOfferTaskPreviewMode,
  setOfferTaskPreviewMode,
  setOfferTaskActive,
} from "@/lib/offer-tasks.functions";

type OfferTask = Awaited<ReturnType<typeof listOfferTasks>>[number];
type OfferSearchResult = Awaited<ReturnType<typeof searchOffersForTasks>>[number];

const emptyForm = {
  id: undefined as string | undefined,
  offerId: "",
  offerTitle: "",
  offerDescription: "",
  offerRequirements: "",
  offerCountries: [] as string[],
  offerDevices: [] as string[],
  networkPayout: 0,
  titleOverride: "",
  description: "",
  rewardAmount: "",
  isActive: true,
  estimatedMinutes: "",
  maxSlots: "",
  countries: [] as string[],
  devices: [] as ("android" | "ios" | "web")[],
  displayMode: "classic" as "classic" | "microtask",
  steps: [] as string[],
};

type FormState = typeof emptyForm;

export function OfferTasksManager() {
  const queryClient = useQueryClient();
  const fetchTasks = useServerFn(listOfferTasks);
  const saveTask = useServerFn(saveOfferTask);
  const removeTask = useServerFn(deleteOfferTask);
  const setActive = useServerFn(setOfferTaskActive);
  const searchOffers = useServerFn(searchOffersForTasks);
  const fetchPreviewMode = useServerFn(getOfferTaskPreviewMode);
  const savePreviewMode = useServerFn(setOfferTaskPreviewMode);

  const [form, setForm] = useState<FormState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<OfferTask | null>(null);
  const [showOfferSearch, setShowOfferSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);

  // Available providers for filtering
  const availableProviders = [
    { slug: "torox", name: "Torox" },
    { slug: "gemiad", name: "GemiAd" },
    { slug: "adbluemedia", name: "AdBlueMedia" },
    { slug: "ogads", name: "OGAds" },
    { slug: "cpalead", name: "CPAlead" },
  ];

  const tasks = useQuery({
    queryKey: ["admin-offer-tasks"],
    queryFn: () => fetchTasks({}),
  });

  const offers = useQuery({
    queryKey: ["admin-offer-search", searchQuery, selectedProviders],
    queryFn: () => searchOffers({ 
      data: { 
        query: searchQuery, 
        limit: 20,
        providerSlugs: selectedProviders.length > 0 ? selectedProviders : undefined,
      } 
    }),
    enabled: showOfferSearch,
  });

  const previewMode = useQuery({
    queryKey: ["admin-offer-task-preview-mode"],
    queryFn: () => fetchPreviewMode({}),
  });
  const togglePreview = useMutation({
    mutationFn: (enabled: boolean) => savePreviewMode({ data: { enabled } }),
    onSuccess: (res) => {
      toast.success(res.enabled ? "Task preview mode ON" : "Task preview mode OFF");
      void queryClient.invalidateQueries({ queryKey: ["admin-offer-task-preview-mode"] });
      void queryClient.invalidateQueries({ queryKey: ["offer-tasks"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-offer-tasks"] });
  };

  const save = useMutation({
    mutationFn: (state: FormState) =>
      saveTask({
        data: {
          ...(state.id ? { id: state.id } : {}),
          offerId: state.offerId,
          titleOverride: state.titleOverride.trim() || undefined,
          description: state.description.trim() || undefined,
          rewardAmount: Number(state.rewardAmount) || 0,
          isActive: state.isActive,
          estimatedMinutes: state.estimatedMinutes ? Number(state.estimatedMinutes) : null,
          maxSlots: state.maxSlots ? Number(state.maxSlots) : null,
          countries: state.countries,
          devices: state.devices,
          displayMode: state.displayMode,
          steps: state.steps.filter(s => s.trim()),
        },
      }),
    onSuccess: () => {
      toast.success("Offer task saved");
      setForm(null);
      setShowOfferSearch(false);
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const toggleActive = useMutation({
    mutationFn: (v: { id: string; isActive: boolean }) => setActive({ data: v }),
    onSuccess: (_res, v) => {
      toast.success(v.isActive ? "Offer task ON" : "Offer task OFF");
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const del = useMutation({
    mutationFn: (id: string) => removeTask({ data: { id } }),
    onSuccess: () => {
      toast.success("Offer task deleted");
      setPendingDelete(null);
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rows = tasks.data ?? [];

  const selectOffer = (offer: OfferSearchResult) => {
    setForm({
      ...emptyForm,
      offerId: offer.id,
      offerTitle: offer.title,
      offerDescription: offer.description || "",
      offerRequirements: offer.requirements || "",
      offerCountries: offer.countries || [],
      offerDevices: (offer.devices || []).map(d => d.toLowerCase()) as ("android" | "ios" | "web")[],
      networkPayout: Number(offer.network_payout) || 0,
      rewardAmount: String((Number(offer.network_payout) || 0) * 0.8),
      // Prefill countries and devices from offer (admin can restrict further)
      countries: offer.countries || [],
      devices: (offer.devices || []).map(d => d.toLowerCase()) as ("android" | "ios" | "web")[],
    });
    setShowOfferSearch(false);
    setSearchQuery("");
  };

  return (
    <div className="mt-3 space-y-3">
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Task preview mode</p>
          <p className="text-xs text-muted-foreground">
            Sab country aur device ke tasks dikhao (sirf aapko). Jo task aapki country/device ka nahi, uska Start band rahega.
          </p>
        </div>
        <Switch
          checked={previewMode.data?.enabled === true}
          disabled={previewMode.isLoading || togglePreview.isPending}
          onCheckedChange={(checked) => togglePreview.mutate(checked)}
          aria-label="Task preview mode"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="gold"
          onClick={() => {
            setForm({ ...emptyForm });
            setShowOfferSearch(true);
          }}
        >
          <Plus className="mr-1 h-4 w-4" /> New offer task
        </Button>
      </div>

      {tasks.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {!tasks.isLoading && rows.length === 0 && (
        <EmptyState
          title="No offer tasks yet"
          description="Create your first network offer microtask with fixed rewards."
        />
      )}

      <div className="space-y-2">
        {rows.map((task) => {
          const offer = task.offers;
          const provider = offer?.offer_providers;
          const networkPayout = Number(offer?.network_payout) || 0;
          const taskReward = Number(task.reward_amount);
          const margin = networkPayout > 0 ? ((networkPayout - taskReward) / networkPayout) * 100 : 0;

          return (
            <div key={task.id} className="surface-card p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1">
                  <p className="font-semibold">
                    {task.title_override || offer?.title || "Untitled"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {provider?.name || "Unknown"} · Network: {formatMoney(networkPayout)} → User:{" "}
                    {formatMoney(taskReward)} · Margin: {margin.toFixed(0)}%
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {task.completions_count || 0} completed
                  </p>
                  {task.network_state === "gone" || offer?.is_active === false ? (
                    <p className="text-xs font-semibold text-destructive">
                      Network par offer band hai. Ye task users ko nahi dikh raha.
                      {offer?.last_seen_at ? ` Aakhri baar mila: ${formatDateTime(offer.last_seen_at)}` : ""}
                    </p>
                  ) : task.network_state === "warning" ? (
                    <p className="text-xs font-semibold text-amber-600">
                      Network ne ye offer 1 din se zyada se nahi bheja, check karo. Users ko abhi dikh raha hai.
                      {offer?.last_seen_at ? ` Aakhri baar mila: ${formatDateTime(offer.last_seen_at)}` : ""}
                    </p>
                  ) : null}
                  {offer && (
                    <p className="text-xs text-muted-foreground">
                      {offer.countries?.length
                        ? `GEO: ${offer.countries.slice(0, 3).join(", ")}${offer.countries.length > 3 ? "..." : ""}`
                        : "GEO: Worldwide"}{" "}
                      · Devices:{" "}
                      {offer.devices?.length ? offer.devices.join(", ") : "All"}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={task.is_active}
                    onCheckedChange={(value) => toggleActive.mutate({ id: task.id, isActive: value })}
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => {
                      setForm({
                        id: task.id,
                        offerId: task.offer_id,
                        offerTitle: offer?.title || "",
                        networkPayout: Number(offer?.network_payout) || 0,
                        titleOverride: task.title_override || "",
                        rewardAmount: String(task.reward_amount),
                        isActive: task.is_active,
                        description: task.description || "",
                        estimatedMinutes: task.estimated_minutes ? String(task.estimated_minutes) : "",
                        maxSlots: task.max_slots ? String(task.max_slots) : "",
                        countries: (task.countries as string[]) || [],
                        devices: (task.devices as ("android" | "ios" | "web")[]) || [],
                        displayMode: (task.display_mode as "classic" | "microtask") || "classic",
                        steps: (task.steps as string[]) || [],
                      });
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" onClick={() => setPendingDelete(task)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Offer Search Dialog */}
      <Dialog open={showOfferSearch} onOpenChange={setShowOfferSearch}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Select Offer for Task</DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search offers by title..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8"
              />
            </div>

            {/* Provider Filter */}
            <div>
              <Label className="text-sm font-medium mb-2 block">Filter by Provider</Label>
              <div className="flex flex-wrap gap-2">
                {availableProviders.map((provider) => (
                  <label
                    key={provider.slug}
                    className="flex items-center gap-2 cursor-pointer rounded border px-3 py-1.5 text-sm transition-colors hover:bg-accent"
                  >
                    <Checkbox
                      checked={selectedProviders.includes(provider.slug)}
                      onCheckedChange={(checked) => {
                        setSelectedProviders(
                          checked
                            ? [...selectedProviders, provider.slug]
                            : selectedProviders.filter((s) => s !== provider.slug)
                        );
                      }}
                    />
                    <span>{provider.name}</span>
                  </label>
                ))}
              </div>
              {selectedProviders.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedProviders([])}
                  className="mt-2 h-7 text-xs"
                >
                  Clear filters
                </Button>
              )}
            </div>

            {offers.isLoading && (
              <p className="text-sm text-muted-foreground">Searching...</p>
            )}

            {offers.data && offers.data.length === 0 && (
              <EmptyState
                title="No offers found"
                description="Try a different search term or check Torox/Gemiad feeds."
              />
            )}

            <div className="space-y-2">
              {offers.data?.map((offer) => {
                const networkPayout = Number(offer.network_payout) || 0;
                const suggestedReward = networkPayout * 0.8;

                return (
                  <button
                    key={offer.id}
                    onClick={() => selectOffer(offer)}
                    disabled={offer.has_task}
                    className="w-full surface-card p-3 text-left hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <p className="font-semibold text-sm">{offer.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {offer.offer_providers?.name} · Network: {formatMoney(networkPayout)} →
                      Suggested: {formatMoney(suggestedReward)} (80%)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {offer.countries?.length
                        ? `${offer.countries.slice(0, 3).join(", ")}${offer.countries.length > 3 ? "..." : ""}`
                        : "Worldwide"}{" "}
                      · {offer.devices?.length ? offer.devices.join(", ") : "All devices"}
                    </p>
                    {offer.has_task && (
                      <p className="text-xs text-amber-500">Already has task</p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowOfferSearch(false)}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit/Create Dialog */}
      {form && !showOfferSearch && (
        <Dialog open={!!form} onOpenChange={() => setForm(null)}>
          <DialogContent className="flex max-h-[100dvh] flex-col p-0">
            <DialogHeader className="shrink-0 border-b px-6 py-4">
              <DialogTitle>{form.id ? "Edit" : "Create"} Offer Task</DialogTitle>
            </DialogHeader>

            <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-6 py-4">
              {form.offerTitle && (
                <div>
                  <Label className="text-xs text-muted-foreground">Selected Offer</Label>
                  <p className="text-sm font-medium">{form.offerTitle}</p>
                  <p className="text-xs text-muted-foreground">
                    Network Payout: {formatMoney(form.networkPayout)}
                  </p>
                </div>
              )}

              {!form.id && !form.offerId && (
                <Button onClick={() => setShowOfferSearch(true)} variant="outline">
                  <Search className="mr-2 h-4 w-4" /> Select Offer
                </Button>
              )}

              <div>
                <Label htmlFor="titleOverride">Title Override (optional)</Label>
                <Input
                  id="titleOverride"
                  placeholder="Leave empty to use offer title"
                  value={form.titleOverride}
                  onChange={(e) => setForm({ ...form, titleOverride: e.target.value })}
                />
              </div>

              <div>
                <Label htmlFor="rewardAmount">Fixed Reward Amount (USD)</Label>
                <Input
                  id="rewardAmount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="0.50"
                  value={form.rewardAmount}
                  onChange={(e) => setForm({ ...form, rewardAmount: e.target.value })}
                />
                {form.networkPayout > 0 && form.rewardAmount && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Margin:{" "}
                    {(
                      ((form.networkPayout - Number(form.rewardAmount)) / form.networkPayout) *
                      100
                    ).toFixed(0)}
                    %
                  </p>
                )}
              </div>

              {/* Display Mode Toggle */}
              <div>
                <Label>Display Mode</Label>
                <div className="flex gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, displayMode: "classic" })}
                    className={`flex-1 rounded-lg border-2 p-3 text-sm transition-colors ${
                      form.displayMode === "classic"
                        ? "border-primary bg-primary/10"
                        : "border-border"
                    }`}
                  >
                    <div className="font-semibold">Classic</div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Separate "Network Offers" section
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, displayMode: "microtask" })}
                    className={`flex-1 rounded-lg border-2 p-3 text-sm transition-colors ${
                      form.displayMode === "microtask"
                        ? "border-primary bg-primary/10"
                        : "border-border"
                    }`}
                  >
                    <div className="font-semibold">Microtask</div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Campaign-style card in main list
                    </div>
                  </button>
                </div>
              </div>

              {/* Description */}
              <div>
                <Label htmlFor="description">Description (optional)</Label>
                <Textarea
                  id="description"
                  placeholder="Leave empty to use offer description"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={3}
                />
              </div>

              {/* Steps */}
              <div>
                <Label>Steps (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Leave empty to use offer requirements
                </p>
                <div className="space-y-2">
                  {form.steps.map((step, idx) => (
                    <div key={idx} className="flex gap-2">
                      <Input
                        placeholder={`Step ${idx + 1}`}
                        value={step}
                        onChange={(e) => {
                          const newSteps = [...form.steps];
                          newSteps[idx] = e.target.value;
                          setForm({ ...form, steps: newSteps });
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        onClick={() => {
                          const newSteps = form.steps.filter((_, i) => i !== idx);
                          setForm({ ...form, steps: newSteps });
                        }}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setForm({ ...form, steps: [...form.steps, ""] })}
                  >
                    <Plus className="h-4 w-4 mr-1" /> Add Step
                  </Button>
                </div>
              </div>

              {/* Estimated Minutes */}
              <div>
                <Label htmlFor="estimatedMinutes">Estimated Minutes (optional)</Label>
                <Input
                  id="estimatedMinutes"
                  type="number"
                  min="1"
                  placeholder="5"
                  value={form.estimatedMinutes}
                  onChange={(e) => setForm({ ...form, estimatedMinutes: e.target.value })}
                />
              </div>

              {/* Max Slots */}
              <div>
                <Label htmlFor="maxSlots">Max Slots (optional)</Label>
                <Input
                  id="maxSlots"
                  type="number"
                  min="1"
                  placeholder="Leave empty for unlimited"
                  value={form.maxSlots}
                  onChange={(e) => setForm({ ...form, maxSlots: e.target.value })}
                />
              </div>

              {/* Countries */}
              <div>
                <Label htmlFor="countries">Countries (optional, comma-separated)</Label>
                <Input
                  id="countries"
                  placeholder="US, IN, GB (empty = use offer countries)"
                  value={form.countries.join(", ")}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      countries: e.target.value
                        .split(",")
                        .map((c) => c.trim().toUpperCase())
                        .filter((c) => c.length === 2),
                    })
                  }
                />
              </div>

              {/* Devices */}
              <div>
                <Label>Devices (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Empty = use offer device restrictions
                </p>
                <div className="flex gap-2">
                  {(["android", "ios", "web"] as const).map((device) => (
                    <label key={device} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.devices.includes(device)}
                        onChange={(e) => {
                          const newDevices = e.target.checked
                            ? [...form.devices, device]
                            : form.devices.filter((d) => d !== device);
                          setForm({ ...form, devices: newDevices });
                        }}
                        className="rounded"
                      />
                      <span className="text-sm capitalize">{device}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Switch
                  id="isActive"
                  checked={form.isActive}
                  onCheckedChange={(value) => setForm({ ...form, isActive: value })}
                />
                <Label htmlFor="isActive">Active</Label>
              </div>
            </div>

            <DialogFooter className="shrink-0 border-t bg-background px-6 py-4" style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}>
              <Button variant="outline" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => save.mutate(form)}
                disabled={!form.offerId || !form.rewardAmount || Number(form.rewardAmount) <= 0}
              >
                Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Delete Confirmation */}
      {pendingDelete && (
        <AlertDialog open={!!pendingDelete} onOpenChange={() => setPendingDelete(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete offer task?</AlertDialogTitle>
              <AlertDialogDescription>
                This will delete "{pendingDelete.title_override || pendingDelete.offers?.title}".
                Completion history will be preserved.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => del.mutate(pendingDelete.id)}>
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
