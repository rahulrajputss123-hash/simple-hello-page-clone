import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: vi.fn() } }));

import { withdrawalBalanceWarning } from "@/lib/coinquest.server";

describe("withdrawalBalanceWarning (admin approval)", () => {
  it("no warning when the wallet covers the withdrawal", () => {
    expect(withdrawalBalanceWarning("pending", 10, 10)).toBeNull();
    expect(withdrawalBalanceWarning("pending", 10, "25.50")).toBeNull();
  });
  it("warns when the wallet is below the amount", () => {
    expect(withdrawalBalanceWarning("pending", 10, 7.5)).toEqual({ kind: "insufficient", walletBalance: 7.5, shortBy: 2.5 });
  });
  it("warns separately when the wallet is negative", () => {
    expect(withdrawalBalanceWarning("pending", 10, -1.2)).toEqual({ kind: "negative", walletBalance: -1.2, shortBy: 11.2 });
  });
  it("only pending requests are checked; unknown balance is not a warning", () => {
    expect(withdrawalBalanceWarning("approved", 10, 0)).toBeNull();
    expect(withdrawalBalanceWarning("rejected", 10, -5)).toBeNull();
    expect(withdrawalBalanceWarning("pending", 10, null)).toBeNull();
    expect(withdrawalBalanceWarning("pending", 10, undefined)).toBeNull();
  });
});
