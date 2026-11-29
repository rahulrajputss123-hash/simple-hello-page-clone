/**
 * Security test: Verify that video quest secret codes are NOT exposed to regular users.
 * 
 * This test verifies the fix for the security vulnerability where secret_code was
 * stored in quests.video_steps (readable by authenticated users) instead of in a
 * separate quest_video_secrets table (service role only).
 */

import { describe, it, expect } from "vitest";
import { createClient } from "@supabase/supabase-js";

describe("Video Quest Security", () => {
  it("should NOT expose secret codes in quests table to authenticated users", async () => {
    const supabaseUrl = process.env.VITE_SUPABASE_URL || "http://localhost:54321";
    const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || "";
    
    if (!supabaseAnonKey) {
      console.warn("Skipping security test: VITE_SUPABASE_ANON_KEY not set");
      return;
    }

    // Create client as regular authenticated user (not service role)
    const supabase = createClient(supabaseUrl, supabaseAnonKey);

    // Try to query video quests (should succeed but without secret codes)
    const { data: quests, error } = await supabase
      .from("quests")
      .select("key, quest_type, video_steps")
      .eq("quest_type", "video")
      .limit(1);

    expect(error).toBeNull();
    
    if (quests && quests.length > 0) {
      const videoQuest = quests[0];
      
      // video_steps should NOT contain secret_code field
      if (videoQuest.video_steps && Array.isArray(videoQuest.video_steps)) {
        for (const step of videoQuest.video_steps) {
          expect(step).not.toHaveProperty("secret_code");
          
          // Should only have public fields
          expect(step).toHaveProperty("title");
          expect(step).toHaveProperty("terabox_url");
          expect(step).toHaveProperty("step_reward");
          expect(step).toHaveProperty("min_seconds");
        }
      }
    }
  });

  it("should NOT allow authenticated users to read quest_video_secrets table", async () => {
    const supabaseUrl = process.env.VITE_SUPABASE_URL || "http://localhost:54321";
    const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || "";
    
    if (!supabaseAnonKey) {
      console.warn("Skipping security test: VITE_SUPABASE_ANON_KEY not set");
      return;
    }

    // Create client as regular authenticated user
    const supabase = createClient(supabaseUrl, supabaseAnonKey);

    // Try to query quest_video_secrets (should fail with RLS error)
    const { data, error } = await supabase
      .from("quest_video_secrets")
      .select("*")
      .limit(1);

    // Should get permission denied error
    expect(error).not.toBeNull();
    expect(error?.message).toContain("permission denied");
    expect(data).toBeNull();
  });

  it("should NOT allow authenticated users to insert into quest_video_secrets", async () => {
    const supabaseUrl = process.env.VITE_SUPABASE_URL || "http://localhost:54321";
    const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || "";
    
    if (!supabaseAnonKey) {
      console.warn("Skipping security test: VITE_SUPABASE_ANON_KEY not set");
      return;
    }

    // Create client as regular authenticated user
    const supabase = createClient(supabaseUrl, supabaseAnonKey);

    // Try to insert a secret (should fail with RLS error)
    const { data, error } = await supabase
      .from("quest_video_secrets")
      .insert({
        quest_key: "test-quest",
        step_index: 0,
        secret_code: "HACKED123",
      });

    // Should get permission denied error
    expect(error).not.toBeNull();
    expect(error?.message).toContain("permission denied");
    expect(data).toBeNull();
  });
});
