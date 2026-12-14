/**
 * Task Referral System - Phase 1 Tests
 * Tests the SQL payment function and completion hooks
 */

import { describe, it, expect, beforeAll } from "vitest";

describe("Task Referral System - Phase 1", () => {
  describe("SQL Migration", () => {
    it("should have created task_referral_config table", () => {
      // This test requires database connection
      // For now, verify the SQL file exists and has correct structure
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("CREATE TABLE IF NOT EXISTS public.task_referral_config");
      expect(sqlContent).toContain("enabled boolean NOT NULL DEFAULT false");
      expect(sqlContent).toContain("eligible_countries text[]");
      expect(sqlContent).toContain("min_friend_earning_usd");
      expect(sqlContent).toContain("max_friends_per_user");
      expect(sqlContent).toContain("max_friends_per_day");
      expect(sqlContent).toContain("total_budget_usd");
    });

    it("should have created task_referral_signups table with signup_country", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("CREATE TABLE IF NOT EXISTS public.task_referral_signups");
      expect(sqlContent).toContain("signup_country text");
      expect(sqlContent).toContain("signup_vpn_status text NOT NULL DEFAULT 'pending'");
      expect(sqlContent).toContain("CHECK (signup_vpn_status IN ('clean', 'detected', 'pending', 'check_failed'))");
    });

    it("should have created task_referral_completions table", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("CREATE TABLE IF NOT EXISTS public.task_referral_completions");
      expect(sqlContent).toContain("wallet_transaction_id uuid");
      expect(sqlContent).toContain("UNIQUE (signup_id)");
    });

    it("should have pay_task_referral_reward function with SET search_path", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("CREATE OR REPLACE FUNCTION public.pay_task_referral_reward");
      expect(sqlContent).toContain("SET search_path = ''");
      expect(sqlContent).not.toContain("SET search_path = '' inside the body");
      expect(sqlContent).toContain("p_signup_id uuid");
      expect(sqlContent).toContain("REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM PUBLIC");
      expect(sqlContent).toContain("GRANT EXECUTE ON FUNCTION public.pay_task_referral_reward TO service_role");
    });

    it("should seed both tasks as disabled", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("enabled, \n  false");
      expect(sqlContent).toMatch(/INSERT INTO public\.task_referral_config.*false.*false/s);
    });

    it("should use p_reference_id as uuid, not text", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      expect(sqlContent).toContain("p_reference_id := p_signup_id");
      expect(sqlContent).not.toContain("p_signup_id::text");
    });

    it("should check VPN status correctly (clean, pending, check_failed, detected)", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      // Pay only when clean
      expect(sqlContent).toMatch(/signup_vpn_status = 'detected'/);
      expect(sqlContent).toMatch(/signup_vpn_status IN \('pending', 'check_failed'\)/);
      expect(sqlContent).toContain("VPN check incomplete, retry later");
    });

    it("should use admin-editable country list from config", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      // Check against config array, not hardcoded
      expect(sqlContent).toContain("ANY(v_config.eligible_countries)");
      expect(sqlContent).not.toContain("IN ('US', 'CA'"); // Should not be hardcoded in function
    });

    it("should check limits without permanent rejection", () => {
      const fs = require("fs");
      const path = require("path");
      const sqlPath = path.join(__dirname, "../supabase/migrations/20270912000000_task_referral_system.sql");
      const sqlContent = fs.readFileSync(sqlPath, "utf-8");
      
      // Limits return error but don't UPDATE status to rejected
      expect(sqlContent).toContain("User limit reached");
      expect(sqlContent).toContain("Daily limit reached");
      expect(sqlContent).toContain("Budget exhausted");
      
      // Should NOT permanently reject on limit
      expect(sqlContent).not.toMatch(/max_friends_per_user.*rejected/s);
    });
  });

  describe("Completion Hooks", () => {
    it("should trace offer_task completion path correctly", () => {
      // File: torox-postback.server.ts, Line: ~575
      const fs = require("fs");
      const path = require("path");
      const toroxPath = path.join(__dirname, "../src/lib/offers/torox-postback.server.ts");
      const content = fs.readFileSync(toroxPath, "utf-8");
      
      expect(content).toContain("processTaskReferralCompletion");
      expect(content).toContain("completionType: \"offer_task\"");
    });

    it("should trace quest completion path correctly", () => {
      // File: coinquest.server.ts, creditWallet function
      const fs = require("fs");
      const path = require("path");
      const cqPath = path.join(__dirname, "../src/lib/coinquest.server.ts");
      const content = fs.readFileSync(cqPath, "utf-8");
      
      expect(content).toContain("processTaskReferralCompletion");
      expect(content).toContain("completionType: \"quest\"");
    });

    it("should trace microtask completion path correctly", () => {
      // File: coinquest.server.ts, creditWallet function
      const fs = require("fs");
      const path = require("path");
      const cqPath = path.join(__dirname, "../src/lib/coinquest.server.ts");
      const content = fs.readFileSync(cqPath, "utf-8");
      
      expect(content).toContain("completionType: \"microtask\"");
      expect(content).toContain("[\"quest\", \"task\"].includes(source)");
    });

    it("should NOT trigger on offer feed (source='offer')", () => {
      const fs = require("fs");
      const path = require("path");
      const cqPath = path.join(__dirname, "../src/lib/coinquest.server.ts");
      const content = fs.readFileSync(cqPath, "utf-8");
      
      // Should only trigger on quest and task, not offer
      const creditWalletMatch = content.match(/if \(!result\.duplicate && \["quest", "task"\]\.includes\(source\)\)/);
      expect(creditWalletMatch).toBeTruthy();
      expect(content).not.toContain("\"offer\", \"quest\", \"task\"");
    });

    it("should hook Torox offer task completions", () => {
      const fs = require("fs");
      const path = require("path");
      const toroxPath = path.join(__dirname, "../src/lib/offers/torox-postback.server.ts");
      const content = fs.readFileSync(toroxPath, "utf-8");
      
      // Line ~575-585
      expect(content).toContain("Process task referral if this was an offer task completion");
      expect(content).toContain("processTaskReferralCompletion");
    });

    it("should hook Gemiad offer task completions", () => {
      const fs = require("fs");
      const path = require("path");
      const gemiadPath = path.join(__dirname, "../src/lib/offers/gemiad-postback.server.ts");
      const content = fs.readFileSync(gemiadPath, "utf-8");
      
      // Line ~545-560
      expect(content).toContain("Process task referral if this was an offer task completion");
      expect(content).toContain("processTaskReferralCompletion");
    });
  });

  describe("Server-side IP and Country Detection", () => {
    it("should extract IP from request headers", () => {
      const fs = require("fs");
      const path = require("path");
      const cqPath = path.join(__dirname, "../src/lib/coinquest.server.ts");
      const content = fs.readFileSync(cqPath, "utf-8");
      
      expect(content).toContain("function getIpFromRequest");
      expect(content).toContain("cf-connecting-ip");
      expect(content).toContain("x-real-ip");
      expect(content).toContain("x-forwarded-for");
    });

    it("should extract country from request headers", () => {
      const fs = require("fs");
      const path = require("path");
      const cqPath = path.join(__dirname, "../src/lib/coinquest.server.ts");
      const content = fs.readFileSync(cqPath, "utf-8");
      
      expect(content).toContain("function getCountryFromRequest");
      expect(content).toContain("cf-ipcountry");
      expect(content).toContain("signup_country: signupCountry");
    });

    it("should NOT fetch IP from client", () => {
      const fs = require("fs");
      const path = require("path");
      const authPath = path.join(__dirname, "../src/lib/auth.tsx");
      const content = fs.readFileSync(authPath, "utf-8");
      
      expect(content).not.toContain("api.ipify.org");
      expect(content).not.toContain("ipAddress:");
    });
  });
});
