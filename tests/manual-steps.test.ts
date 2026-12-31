import { describe, expect, it } from "vitest";
import { parseManualSteps } from "@/lib/offers/manual-steps";

describe("parseManualSteps", () => {
  it("one step per line, bullets and numbers removed, Proof line separated", () => {
    expect(parseManualSteps("1. Open the link\n- Join the channel\nStep 3: Take a screenshot\nProof: your username and Joined")).toEqual({
      steps: ["Open the link", "Join the channel", "Take a screenshot"],
      proofHint: "your username and Joined",
    });
  });
  it("splits a single numbered or arrow line", () => {
    expect(parseManualSteps("1. Open 2. Join 3. Stay").steps).toEqual(["Open", "Join", "Stay"]);
    expect(parseManualSteps("Open → Join").steps).toEqual(["Open", "Join"]);
  });
  it("keeps plain sentences and amounts whole", () => {
    expect(parseManualSteps("Deposit $1.50 and play version 2.0 today").steps).toEqual(["Deposit $1.50 and play version 2.0 today"]);
    expect(parseManualSteps("10 friends must join").steps).toEqual(["10 friends must join"]);
    expect(parseManualSteps(null)).toEqual({ steps: [], proofHint: null });
  });
});
