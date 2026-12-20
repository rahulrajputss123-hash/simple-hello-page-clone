import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { MaintenanceScreen } from "./MaintenanceScreen";

/** Poll interval while the tab is visible. Also re-checked on focus / when the tab becomes visible. */
const POLL_MS = 180_000;
/** Skip a focus/visibility re-check if the last one was this recent. */
const MIN_GAP_MS = 15_000;

type MaintenanceData = { enabled: boolean; message: string };

/**
 * Reads the maintenance flag straight from Supabase with the browser client via the existing
 * get_maintenance_status() RPC (security definer, executable by anon + authenticated, returns only
 * { enabled, message } from app_settings 'maintenance_mode'). No Vercel server function is invoked.
 * Server-side enforcement (claim/start paths calling the same RPC) is unchanged.
 */
export function MaintenanceCheck({ children }: { children: React.ReactNode }) {
  const { roles } = useAuth();
  const [maintenanceData, setMaintenanceData] = useState<MaintenanceData>({
    enabled: false,
    message: "",
  });

  const isAdmin = roles.includes("admin");

  useEffect(() => {
    let cancelled = false;
    let lastCheck = 0;
    let timer: ReturnType<typeof setInterval> | null = null;

    const checkStatus = async () => {
      lastCheck = Date.now();
      try {
        // Generated types predate get_maintenance_status (it exists; server code calls it too).
        const rpc = supabase.rpc as unknown as (
          fn: "get_maintenance_status",
        ) => Promise<{ data: unknown; error: { message: string } | null }>;
        const { data, error } = await rpc.call(supabase, "get_maintenance_status");
        if (error) throw error;
        const status = (data ?? null) as { enabled?: unknown; message?: unknown } | null;
        if (!cancelled) {
          setMaintenanceData({
            enabled: status?.enabled === true,
            message: typeof status?.message === "string" ? status.message : "",
          });
        }
      } catch (error) {
        // FAIL OPEN: if the status call errors, don't block anyone
        console.error("Failed to check maintenance status:", error);
        if (!cancelled) setMaintenanceData({ enabled: false, message: "" });
      }
    };

    const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

    const startPolling = () => {
      if (timer) return;
      timer = setInterval(() => {
        if (visible()) void checkStatus();
      }, POLL_MS);
    };
    const stopPolling = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };

    const onVisibleOrFocus = () => {
      if (!visible()) {
        stopPolling();
        return;
      }
      startPolling();
      if (Date.now() - lastCheck >= MIN_GAP_MS) void checkStatus();
    };

    void checkStatus();
    if (visible()) startPolling();
    document.addEventListener("visibilitychange", onVisibleOrFocus);
    window.addEventListener("focus", onVisibleOrFocus);

    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibleOrFocus);
      window.removeEventListener("focus", onVisibleOrFocus);
    };
  }, []);

  // If maintenance is enabled and user is not admin, show maintenance screen
  if (maintenanceData.enabled && !isAdmin) {
    return <MaintenanceScreen message={maintenanceData.message} />;
  }

  return <>{children}</>;
}
