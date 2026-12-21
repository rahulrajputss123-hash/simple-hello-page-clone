import { describe, it, expect, beforeEach } from "vitest";
import { isOwnStorageUrl, isPublicIp } from "../image-upload.server";

describe("isPublicIp (SSRF guard)", () => {
  it("refuses private, loopback, link-local, CGNAT, multicast and reserved IPv4", () => {
    for (const ip of [
      "0.0.0.0", "10.1.2.3", "127.0.0.1", "100.64.0.1", "100.127.255.255", "169.254.169.254",
      "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.0.8", "198.18.0.1", "224.0.0.1",
      "240.0.0.1", "255.255.255.255",
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });
  it("refuses private IPv6 and v4-mapped private addresses", () => {
    for (const ip of ["::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "2001:db8::1", "64:ff9b::1"]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });
  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPublicIp(ip), ip).toBe(true);
    }
  });
  it("rejects malformed input", () => {
    expect(isPublicIp("999.1.1.1")).toBe(false);
    expect(isPublicIp("1.2.3")).toBe(false);
  });
});

describe("isOwnStorageUrl", () => {
  beforeEach(() => {
    process.env["SUPABASE_URL"] = "https://abc123.supabase.co";
  });
  it("true only for our project's public storage objects", () => {
    expect(isOwnStorageUrl("https://abc123.supabase.co/storage/v1/object/public/offer-images/w360/x.webp")).toBe(true);
    expect(isOwnStorageUrl("https://other.supabase.co/storage/v1/object/public/offer-images/x.webp")).toBe(false);
    expect(isOwnStorageUrl("https://abc123.supabase.co/rest/v1/offers")).toBe(false);
    expect(isOwnStorageUrl("https://cdn.gemiad.com/a.png")).toBe(false);
    expect(isOwnStorageUrl(null)).toBe(false);
  });
});
