/**
 * Postal code validation shared by the survey profile form (save) and the survey networks (send).
 * Pure module, safe for client and server.
 */

// Postal code validation patterns per country
export const POSTAL_CODE_PATTERNS: Record<string, RegExp> = {
  US: /^\d{5}(-\d{4})?$/, // 12345 or 12345-6789
  IN: /^\d{6}$/, // 110001
  GB: /^[A-Z]{1,2}\d{1,2}[A-Z]?\s?\d[A-Z]{2}$/i, // SW1A 1AA
  CA: /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/i, // K1A 0B1
  AU: /^\d{4}$/, // 2000
  // Add more as needed
};

/** Form rule (unchanged): known country -> its pattern; unknown country -> any non-empty value. */
export function validatePostalCode(code: string, country: string): boolean {
  const pattern = POSTAL_CODE_PATTERNS[country];
  if (!pattern) return code.trim().length > 0;
  return pattern.test(code);
}

/** Loose shape check for countries without a pattern: 3-10 letters/digits/spaces/dashes, 1+ digit. */
const GENERIC_POSTAL = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9 -]{1,8}[A-Za-z0-9]$/;

/**
 * Postal code to SEND to a survey network for `country`, or undefined when it should be left out
 * (missing, saved for a different country, or not a valid format). Sending an invalid code makes
 * TheoremReach reject the whole call with 422 "Invalid Postal Code".
 */
export function postalCodeForNetwork(
  code: string | null | undefined,
  country: string,
  profileCountry?: string | null,
): string | undefined {
  const value = (code ?? "").trim();
  if (!value) return undefined;
  if (profileCountry && profileCountry.toUpperCase() !== country.toUpperCase()) return undefined;
  const pattern = POSTAL_CODE_PATTERNS[country.toUpperCase()];
  const ok = pattern ? pattern.test(value) : GENERIC_POSTAL.test(value);
  return ok ? value : undefined;
}
