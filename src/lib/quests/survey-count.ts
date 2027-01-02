/**
 * Does a credited conversion count as ONE survey of a survey quest? (pure)
 *
 * TimeWall posts everything to one URL: surveys, screen-outs, tasks, daily streak, bonus clicks.
 * Only a real survey counts: its offer name says "survey", or it came from the Survey API placement
 * (signed with that placement's secret), and it is never a screen-out.
 */
const NOT_COMPLETED = /screen\s*-?\s*out|disqualif|quota|terminat/i;

export function countsAsSurveyCompletion(
  providerSlug: string,
  raw: Record<string, unknown> | null | undefined,
  fromSurveyPlacement: boolean,
): boolean {
  if (providerSlug !== "timewall" && providerSlug !== "time-wall") return true;
  const name = String(raw?.["offername"] ?? "");
  if (NOT_COMPLETED.test(name)) return false;
  return fromSurveyPlacement || /survey/i.test(name);
}

/** TimeWall offer names repeat ("Timesurveys"), so each transaction is its own survey. */
export function surveyDedupId(providerSlug: string, offerId: string | undefined, transactionId: string): string {
  if (providerSlug === "timewall" || providerSlug === "time-wall") return transactionId;
  return offerId || transactionId;
}
