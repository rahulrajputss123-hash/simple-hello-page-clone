import { describe, it, expect, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { rapidoreachSdkAdapter as a } from "@/lib/sdk-offerwall/adapters/rapidoreach.server";

const KEY = "k-secret-key", SECRET = "s-secret-val", TOKEN = "Tok-Diag-123";
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const provider = { postback_ip_allowlist: ["62.171.147.161"] } as never;

describe("rapidoreach diagnoseFailure + verify", () => {
  beforeEach(() => {
    process.env["RAPIDOREACH_APP_KEY"] = KEY;
    process.env["RAPIDOREACH_APP_SECRET"] = SECRET;
    process.env["RAPIDOREACH_CALLBACK_TOKEN"] = TOKEN;
  });
  const base = (id: string, hashId = id) => ({
    transactionId: id, test: "1", token: TOKEN, offerHash: md5(hashId + KEY), txnHash: md5(hashId + SECRET),
  });
  const verify = (params: Record<string, string>) =>
    a.verifyPostback!(provider, { rawBody: "", headers: {}, sourceIp: "62.171.147.161", params }) as boolean;
  const diag = (params: Record<string, string>) =>
    a.diagnoseFailure!(provider, { sourceIp: "62.171.147.161", params }) as Record<string, any>;

  it("hash on the id exactly as received (TEST- included) passes", () => {
    expect(verify(base("TEST-Sample"))).toBe(true);
  });
  it("hash computed WITHOUT the TEST- prefix is still rejected, and diagnosed", () => {
    const p = base("TEST-Sample", "Sample");
    expect(verify(p)).toBe(false);
    const d = diag(p);
    expect(d.failedCheck).toBe("offerHash+txnHash");
    expect(d.offerHashMatchesAs.withoutTestPrefix).toBe(true);
    expect(d.offerHashMatchesAs.received).toBe(false);
  });
  it("reports missing hashes, wrong token and wrong ip distinctly", () => {
    const { offerHash: _o, txnHash: _t, ...noHash } = base("TEST-Sample");
    expect(diag(noHash).offerHashPresent).toBe(false);
    expect(diag(noHash).failedCheck).toBe("offerHash+txnHash");
    expect(diag({ ...base("TEST-Sample"), token: "bad" }).failedCheck).toBe("token");
    expect(a.diagnoseFailure!(provider, { sourceIp: "1.1.1.1", params: base("TEST-Sample") }).failedCheck).toBe("ip");
    expect(diag({ ...base("TEST-Sample"), txnHash: md5("x") }).failedCheck).toBe("txnHash");
  });
  it("diagnosis never contains secrets or hash values", () => {
    const p = base("TEST-Sample");
    const json = JSON.stringify(diag(p));
    for (const secret of [KEY, SECRET, TOKEN, p.offerHash, p.txnHash]) expect(json).not.toContain(secret);
  });
});
