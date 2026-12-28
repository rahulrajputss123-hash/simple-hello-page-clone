/**
 * Admin-only "Task preview mode" for offer tasks.
 *
 * Stored per admin in app_settings under `offer_task_preview_admin:<admin user id>` (service-role only,
 * never readable by clients). Preview is active ONLY when BOTH are true, checked on the server:
 *   1. the caller has the `admin` role (has_role RPC), and
 *   2. that admin's own flag is ON.
 * A client flag / URL param is never consulted. Any error fails closed (preview off).
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const OFFER_TASK_PREVIEW_KEY_PREFIX = "offer_task_preview_admin:";

export function offerTaskPreviewKey(userId: string): string {
  return `${OFFER_TASK_PREVIEW_KEY_PREFIX}${userId}`;
}

type RoleClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown }> };

export async function isAdminUser(supabase: RoleClient, userId: string): Promise<boolean> {
  try {
    const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
    return data === true;
  } catch {
    return false;
  }
}

function flagFromValue(value: unknown): boolean {
  if (value === true || value === "true") return true;
  if (value && typeof value === "object" && (value as { enabled?: unknown }).enabled === true) return true;
  return false;
}

/** The admin's stored flag only (no role check). Use isOfferTaskPreviewActive for gating. */
export async function readOfferTaskPreviewFlag(userId: string): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", offerTaskPreviewKey(userId))
      .maybeSingle();
    return flagFromValue((data as { value?: unknown } | null)?.value);
  } catch {
    return false;
  }
}

/** True only for an admin whose own preview flag is ON. */
export async function isOfferTaskPreviewActive(supabase: RoleClient, userId: string): Promise<boolean> {
  if (!userId) return false;
  if (!(await isAdminUser(supabase, userId))) return false;
  return readOfferTaskPreviewFlag(userId);
}

export async function writeOfferTaskPreviewFlag(userId: string, enabled: boolean): Promise<void> {
  const { error } = await supabaseAdmin
    .from("app_settings")
    .upsert({ key: offerTaskPreviewKey(userId), value: enabled }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}
