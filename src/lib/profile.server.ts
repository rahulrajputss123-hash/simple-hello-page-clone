/**
 * Profile management server functions
 * Handles user profile updates including country tracking
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { detectCountryFromRequest } from "./offers/geo.server";

export type DeviceType = "android" | "ios" | "web";
const DEVICE_TYPES: readonly string[] = ["android", "ios", "web"];

/**
 * Update the user's country and device type if they changed (one read, at most one write).
 * Called on the authenticated feed request. `platform` comes from detectPlatformFromRequest();
 * null/unknown never overwrites a stored device.
 * Never throws - logs and continues.
 */
export async function updateUserCountryIfChanged(
  userId: string,
  platform?: DeviceType | null,
): Promise<void> {
  try {
    const requestCountry = detectCountryFromRequest();
    const requestDevice = platform && DEVICE_TYPES.includes(platform) ? platform : null;
    if (!requestCountry && !requestDevice) return;

    let { data: profile, error } = await (supabaseAdmin as any)
      .from("profiles")
      .select("country, device_type")
      .eq("id", userId)
      .maybeSingle();
    let hasDeviceColumn = true;
    if (error) {
      // device_type column missing (migration not applied): keep country tracking working.
      hasDeviceColumn = false;
      ({ data: profile } = await supabaseAdmin
        .from("profiles")
        .select("country")
        .eq("id", userId)
        .maybeSingle());
    }
    if (!profile) return;

    const update: Record<string, string> = {};
    if (requestCountry && profile.country !== requestCountry) {
      update.country = requestCountry;
      update.country_updated_at = new Date().toISOString();
    }
    if (hasDeviceColumn && requestDevice && profile.device_type !== requestDevice) {
      update.device_type = requestDevice;
    }
    if (Object.keys(update).length === 0) return;

    const { error: updateError } = await supabaseAdmin
      .from("profiles")
      .update(update as never)
      .eq("id", userId);
    if (updateError) console.warn("[profile] country/device update failed:", updateError.message);
  } catch (error) {
    // Never block on failure - just log
    console.error("[profile] Failed to update user country:", error);
  }
}

/**
 * Stored device for offer/survey task filtering. Any error (e.g. the column is missing) is logged
 * as a warning and returns null, which means "unknown device -> show all offers".
 */
export async function getUserDeviceType(
  client: { from: (table: string) => any },
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await client
      .from("profiles")
      .select("device_type")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      console.warn("[profile] device_type read failed, showing all devices:", error.message);
      return null;
    }
    const value = (data as { device_type?: string | null } | null)?.device_type;
    return typeof value === "string" && value ? value : null;
  } catch (err) {
    console.warn("[profile] device_type read failed, showing all devices:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Get user's country from profile
 * Used as fallback when request country is not available
 */
export async function getUserCountry(userId: string): Promise<string | null> {
  try {
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("country")
      .eq("id", userId)
      .maybeSingle();
    
    return profile?.country ?? null;
  } catch (error) {
    console.error("[profile] Failed to get user country:", error);
    return null;
  }
}
