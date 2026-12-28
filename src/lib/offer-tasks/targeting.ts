/**
 * Pure country/device targeting helpers for offer tasks (no I/O, safe for client and server).
 * Same rules as the task list and start validation:
 *  - task.countries / task.devices override the network offer's values when non-empty
 *  - no country restriction = worldwide; a restricted task needs a KNOWN matching country (fail-closed)
 *  - no device restriction or unknown viewer device = allowed; "mobile" matches android and ios
 */

type TargetingSource = {
  countries?: string[] | null;
  devices?: string[] | string | null;
};

export function effectiveTargeting(
  task: TargetingSource,
  offer: TargetingSource | null | undefined,
): { countries: string[]; devices: string[] } {
  const taskCountries = Array.isArray(task.countries) ? task.countries : [];
  const offerCountries = Array.isArray(offer?.countries) ? (offer?.countries as string[]) : [];
  const taskDevices = Array.isArray(task.devices) ? task.devices : [];
  const rawOfferDevices = offer?.devices;
  const offerDevices = Array.isArray(rawOfferDevices) ? rawOfferDevices : rawOfferDevices ? [rawOfferDevices] : [];
  return {
    countries: taskCountries.length > 0 ? taskCountries : offerCountries,
    devices: taskDevices.length > 0 ? taskDevices : offerDevices,
  };
}

export function countryMatches(countries: string[], viewerCountry: string | null | undefined): boolean {
  if (countries.length === 0) return true;
  if (!viewerCountry) return false;
  const viewer = viewerCountry.toUpperCase();
  return countries.some((c) => String(c).toUpperCase() === viewer);
}

export function deviceMatches(devices: string[], viewerDevice: string | null | undefined): boolean {
  if (devices.length === 0 || !viewerDevice) return true;
  const list = devices.map((d) => String(d).toLowerCase());
  const viewer = viewerDevice.toLowerCase();
  return list.includes(viewer) || ((viewer === "android" || viewer === "ios") && list.includes("mobile"));
}

export function taskMatchesViewer(
  task: TargetingSource,
  offer: TargetingSource | null | undefined,
  viewer: { country: string | null | undefined; device: string | null | undefined },
): boolean {
  const t = effectiveTargeting(task, offer);
  return countryMatches(t.countries, viewer.country) && deviceMatches(t.devices, viewer.device);
}
