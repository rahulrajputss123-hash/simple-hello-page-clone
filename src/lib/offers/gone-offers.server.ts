import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ttlCacheByKey } from "../ttl-cache.server";

/** Newest last_seen_at of one provider's network offers (10 min per instance). null = unknown. */
const latestSeen = ttlCacheByKey(10 * 60 * 1000, async (providerId: string) => {
  const { data, error } = await supabaseAdmin
    .from("offers")
    .select("last_seen_at")
    .eq("provider_id", providerId)
    .eq("source", "network")
    .not("last_seen_at", "is", null)
    .order("last_seen_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const t = Date.parse((data as { last_seen_at?: string } | null)?.last_seen_at ?? "");
  return Number.isFinite(t) ? t : null;
});

/** providerId -> newest last_seen_at (ms). Fails open: a provider we cannot read is left out. */
export async function providerLatestSeen(providerIds: Array<string | null | undefined>): Promise<Map<string, number>> {
  const ids = [...new Set(providerIds.filter((id): id is string => Boolean(id)))];
  const out = new Map<string, number>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const t = await latestSeen(id);
        if (t !== null) out.set(id, t);
      } catch (err) {
        console.warn("[gone-offers] latest last_seen_at unavailable:", err instanceof Error ? err.message : err);
      }
    }),
  );
  return out;
}

/** External ids of this provider's offers that have an active offer task (10 min per instance). */
const pinned = ttlCacheByKey(10 * 60 * 1000, async (providerId: string) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any)
    .from("offer_tasks")
    .select("offers!inner(external_offer_id, provider_id)")
    .eq("is_active", true)
    .eq("offers.provider_id", providerId);
  if (error) throw error;
  return new Set(
    ((data ?? []) as Array<{ offers: { external_offer_id: string | null } | null }>)
      .map((r) => r.offers?.external_offer_id)
      .filter((id): id is string => Boolean(id)),
  );
});

export async function taskPinnedExternalIds(providerId: string): Promise<Set<string>> {
  try {
    return await pinned(providerId);
  } catch (err) {
    console.warn("[gone-offers] task offers unavailable:", err instanceof Error ? err.message : err);
    return new Set();
  }
}
