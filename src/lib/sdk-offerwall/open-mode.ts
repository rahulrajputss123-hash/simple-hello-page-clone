/** How a provider's wall opens. Admin sets it per provider (extra_config.open_mode). */
export type OpenMode = "new_tab" | "iframe";
export const OPEN_MODES = ["new_tab", "iframe"] as const;

/** Anything other than an explicit "iframe" opens in a new tab (the safe default). */
export function openModeOf(extraConfig: unknown): OpenMode {
  const value = (extraConfig as { open_mode?: unknown } | null | undefined)?.open_mode;
  return value === "iframe" ? "iframe" : "new_tab";
}
