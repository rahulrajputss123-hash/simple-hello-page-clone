/**
 * Format country codes for display in task cards and details
 * 
 * @param countries - Array of ISO 2-letter country codes (e.g. ["US", "IN", "GB"])
 * @returns Formatted string with appropriate icon/text
 */
export function formatCountryLabel(countries: string[] | null | undefined): string {
  const codes = countries || [];
  
  // Worldwide: empty array or 40+ countries
  if (codes.length === 0 || codes.length >= 40) {
    return "🌍 Worldwide";
  }
  
  // 1-3 countries: show codes
  if (codes.length <= 3) {
    return codes.join(", ");
  }
  
  // 4-39 countries: show count
  return `${codes.length} countries`;
}

/**
 * Get just the icon for country display (used in compact layouts)
 */
export function getCountryIcon(countries: string[] | null | undefined): string {
  const codes = countries || [];
  return codes.length === 0 || codes.length >= 40 ? "🌍" : "🇺🇸";
}
