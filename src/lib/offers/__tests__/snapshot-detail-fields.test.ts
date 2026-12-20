/**
 * Phase C: detail fields stored on snapshot items (buildSnapshotDetailFields).
 */
import { describe, it, expect } from "vitest";
import {
  SNAPSHOT_DETAIL_LIMITS as L,
  buildSnapshotDetailFields,
  extractStepsFromRawPayload,
  stripHtml,
} from "../offer-detail-fields";
import { pickBestClaim } from "../claim-status";

const base = {
  providerSlug: "torox",
  rawPayload: null as unknown,
  rewardAmount: 2,
  revenueShare: 0.5,
  defaultRevenueShare: 0.6,
  description: "",
  requirements: "",
  notAllowed: "",
};

function toroxEvents(n: number, labelLen = 10) {
  return {
    events: Array.from({ length: n }, (_, i) => ({
      orderId: n - i, // reverse order: extraction sorts by orderId
      eventName: `Step&amp;${"x".repeat(labelLen)}<b>${i}</b>`,
      payout: 1 + i,
    })),
    secretInternal: "should never be copied",
  };
}

describe("buildSnapshotDetailFields", () => {
  it("strips HTML exactly like getOfferById and keeps short text unchanged", () => {
    const out = buildSnapshotDetailFields({
      ...base,
      description: "<p>Install&nbsp;the <b>app</b></p><br/>Then open",
      requirements: "Reach &lt;level 5&gt;",
      notAllowed: "No VPN<br>No bots",
    });
    expect(out.description).toBe(stripHtml("<p>Install&nbsp;the <b>app</b></p><br/>Then open"));
    expect(out.description).toBe("Install the app\nThen open");
    // Existing stripHtml decodes &lt;..&gt; before removing tags (getOfferById does the same).
    expect(out.requirements).toBe(stripHtml("Reach &lt;level 5&gt;"));
    expect(out.not_allowed).toBe("No VPN\nNo bots");
    expect(out.has_detail).toBe(true);
  });

  it("truncates description / requirements / not_allowed and marks has_detail false", () => {
    const out = buildSnapshotDetailFields({
      ...base,
      description: "d".repeat(2000),
      requirements: "r".repeat(601),
      notAllowed: "n".repeat(401),
    });
    expect(out.description.length).toBeLessThanOrEqual(L.description);
    expect(out.requirements.length).toBeLessThanOrEqual(L.requirements);
    expect(out.not_allowed.length).toBeLessThanOrEqual(L.notAllowed);
    expect(out.description.endsWith("…")).toBe(true);
    expect(out.has_detail).toBe(false);
  });

  it("text exactly at the limit is kept whole", () => {
    const out = buildSnapshotDetailFields({ ...base, description: "a".repeat(L.description) });
    expect(out.description).toBe("a".repeat(L.description));
    expect(out.has_detail).toBe(true);
  });

  it("steps: same as extractStepsFromRawPayload when <= 10, capped to 10 otherwise", () => {
    const small = buildSnapshotDetailFields({ ...base, rawPayload: toroxEvents(4) });
    expect(small.steps).toEqual(extractStepsFromRawPayload("torox", toroxEvents(4), 2, 0.5, 0.6));
    expect(small.has_detail).toBe(true);

    const big = buildSnapshotDetailFields({ ...base, rawPayload: toroxEvents(14) });
    expect(big.steps).toHaveLength(L.steps);
    expect(big.has_detail).toBe(false);
  });

  it("step labels are capped at 120 chars", () => {
    const out = buildSnapshotDetailFields({ ...base, rawPayload: toroxEvents(2, 300) });
    for (const s of out.steps ?? []) expect(s.label.length).toBeLessThanOrEqual(L.stepLabel);
    expect(out.has_detail).toBe(false);
  });

  it("never returns raw_payload or any payload key", () => {
    const out = buildSnapshotDetailFields({ ...base, rawPayload: toroxEvents(3) });
    const json = JSON.stringify(out);
    expect(Object.keys(out).sort()).toEqual(
      ["description", "has_detail", "not_allowed", "requirements", "steps"].sort(),
    );
    expect(json).not.toContain("secretInternal");
    expect(json).not.toContain("raw_payload");
    expect(json).not.toContain("orderId");
  });

  it("no steps key when the provider has none; difficulty only for adswedmedia", () => {
    const none = buildSnapshotDetailFields({ ...base, providerSlug: "ogads", rawPayload: { level: "Hard" } });
    expect("steps" in none).toBe(false);
    expect("difficulty" in none).toBe(false);
    const asm = buildSnapshotDetailFields({ ...base, providerSlug: "adswedmedia", rawPayload: { level: " Hard " } });
    expect(asm.difficulty).toBe("Hard");
  });
});

describe("pickBestClaim (browser claim status)", () => {
  it("approved > pending > started > rejected, newest first on ties", () => {
    expect(pickBestClaim([])).toEqual({ claim_status: null, claim_reject_reason: null });
    expect(
      pickBestClaim([
        { status: "rejected", reject_reason: "new" },
        { status: "started", reject_reason: null },
      ]),
    ).toEqual({ claim_status: "started", claim_reject_reason: null });
    expect(
      pickBestClaim([
        { status: "rejected", reject_reason: "newest" },
        { status: "rejected", reject_reason: "older" },
      ]),
    ).toEqual({ claim_status: "rejected", claim_reject_reason: "newest" });
    expect(
      pickBestClaim([
        { status: "pending", reject_reason: null },
        { status: "approved", reject_reason: null },
      ]).claim_status,
    ).toBe("approved");
  });
});
