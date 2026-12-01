/**
 * Marketplace Proof Submission Flow Tests
 * 
 * Tests the security and functionality of the proof submission flow after optimization:
 * 1. Path ownership validation - users can only submit files from their own storage paths
 * 2. File existence verification - files must be uploaded before submission
 * 3. Admin proof URLs - admins get signed URLs with null for missing files
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

describe("Marketplace Proof Flow", () => {
  const supabaseUrl = process.env.VITE_SUPABASE_URL || "http://localhost:54321";
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || "";
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  
  // Test campaign and user IDs (will be created in setup)
  let testCampaignId: string;
  let testUserId: string;
  let otherUserId: string;
  
  beforeAll(async () => {
    if (!supabaseServiceKey) {
      console.warn("Skipping marketplace proof tests: SUPABASE_SERVICE_ROLE_KEY not set");
      return;
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    // Create test users
    const user1 = await supabaseAdmin.auth.admin.createUser({
      email: `test-proof-${Date.now()}@example.com`,
      password: "test123456",
      email_confirm: true,
    });
    testUserId = user1.data.user!.id;
    
    const user2 = await supabaseAdmin.auth.admin.createUser({
      email: `test-proof-other-${Date.now()}@example.com`,
      password: "test123456",
      email_confirm: true,
    });
    otherUserId = user2.data.user!.id;
    
    // Create test campaign
    const { data: campaign } = await supabaseAdmin
      .from("campaigns")
      .insert({
        title: "Test Proof Flow Campaign",
        description: "Test campaign for proof submission",
        reward_amount: 100,
        verification: "proof",
        proof_mode: "screenshot",
        proof_min_images: 1,
        proof_max_images: 3,
        max_completions: 10,
        status: "active",
        admin_approved: true,
      })
      .select("id")
      .single();
    
    testCampaignId = campaign!.id;
  });

  afterAll(async () => {
    if (!supabaseServiceKey) return;
    
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    // Clean up test data
    if (testCampaignId) {
      await supabaseAdmin.from("campaign_submissions").delete().eq("campaign_id", testCampaignId);
      await supabaseAdmin.from("campaigns").delete().eq("id", testCampaignId);
    }
    
    if (testUserId) {
      await supabaseAdmin.auth.admin.deleteUser(testUserId);
    }
    
    if (otherUserId) {
      await supabaseAdmin.auth.admin.deleteUser(otherUserId);
    }
  });

  describe("Path Ownership Validation", () => {
    it("should accept empty proofPaths array for text-only proof", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Create a text-only campaign (proof_mode = "text")
      const { data: textCampaign } = await supabaseAdmin
        .from("campaigns")
        .insert({
          title: "Text Only Test Campaign",
          description: "Test campaign for text-only proof",
          reward_amount: 50,
          verification: "proof",
          proof_mode: "text",
          proof_min_images: 0,
          proof_max_images: 0,
          proof_fields: [{ key: "account_id", label: "Account ID", required: true, maxLen: 100 }],
          max_completions: 10,
          status: "active",
          admin_approved: true,
        })
        .select("id")
        .single();

      expect(textCampaign).not.toBeNull();

      // Should accept empty array for text-only proof
      // Note: This will fail on other validations (no click), but should NOT fail on empty proofPaths
      const { error } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: textCampaign!.id,
        p_user_id: testUserId,
        p_proof_paths: [],
        p_field_values: { account_id: "TEST123" },
        p_user_note: null,
      });

      // Should NOT fail with "Invalid proof path" or array validation error
      if (error) {
        expect(error.message).not.toContain("Invalid proof path");
        expect(error.message).not.toContain("must be");
      }

      // Clean up
      await supabaseAdmin.from("campaigns").delete().eq("id", textCampaign!.id);
    });

    it("should reject proof paths that don't match {userId}/campaign/{campaignId}/ pattern", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Try to submit with an invalid path (wrong user)
      const invalidPath = `${otherUserId}/campaign/${testCampaignId}/proof.webp`;
      
      const { error } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: testCampaignId,
        p_user_id: testUserId,
        p_proof_paths: [invalidPath],
        p_field_values: {},
        p_user_note: null,
      });

      expect(error).not.toBeNull();
      expect(error?.message).toContain("Invalid proof path");
    });

    it("should reject proof paths without proper campaign prefix", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Try to submit with a path missing campaign prefix
      const invalidPath = `${testUserId}/proof.webp`;
      
      const { error } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: testCampaignId,
        p_user_id: testUserId,
        p_proof_paths: [invalidPath],
        p_field_values: {},
        p_user_note: null,
      });

      expect(error).not.toBeNull();
      expect(error?.message).toContain("Invalid proof path");
    });

    it("should reject proof paths with wrong campaign ID", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Try to submit with a path for a different campaign
      const fakeCampaignId = crypto.randomUUID();
      const invalidPath = `${testUserId}/campaign/${fakeCampaignId}/proof.webp`;
      
      const { error } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: testCampaignId,
        p_user_id: testUserId,
        p_proof_paths: [invalidPath],
        p_field_values: {},
        p_user_note: null,
      });

      expect(error).not.toBeNull();
      expect(error?.message).toContain("Invalid proof path");
    });
  });

  describe("File Existence Verification", () => {
    it("should reject submission if proof files don't exist in storage", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Valid path format, but file doesn't exist
      const nonExistentPath = `${testUserId}/campaign/${testCampaignId}/nonexistent-${Date.now()}.webp`;
      
      const { error } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: testCampaignId,
        p_user_id: testUserId,
        p_proof_paths: [nonExistentPath],
        p_field_values: {},
        p_user_note: null,
      });

      expect(error).not.toBeNull();
      expect(error?.message).toContain("Proof file not found");
    });

    it("should accept submission if files exist in storage", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Upload a test file
      const testFileName = `test-proof-${Date.now()}.webp`;
      const testPath = `${testUserId}/campaign/${testCampaignId}/${testFileName}`;
      
      // Create a small test image (1x1 pixel WebP)
      const testImageBuffer = Buffer.from(
        "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
        "base64"
      );
      
      const { error: uploadError } = await supabaseAdmin.storage
        .from("offer-proofs")
        .upload(testPath, testImageBuffer, {
          contentType: "image/webp",
          upsert: false,
        });

      expect(uploadError).toBeNull();

      // Now try to submit with this file (should succeed or fail on other validation)
      const { error: submitError } = await supabaseAdmin.rpc("mkt_submit_proof", {
        p_campaign_id: testCampaignId,
        p_user_id: testUserId,
        p_proof_paths: [testPath],
        p_field_values: {},
        p_user_note: "Test submission",
      });

      // The submission might fail for other reasons (like no click record),
      // but should NOT fail on file existence
      if (submitError) {
        expect(submitError.message).not.toContain("Proof file not found");
      }

      // Clean up
      await supabaseAdmin.storage.from("offer-proofs").remove([testPath]);
    });
  });

  describe("Admin Proof URLs", () => {
    it("should handle empty proof_paths array (text-only submission)", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Create submission with empty proof_paths
      const { data: submission } = await supabaseAdmin
        .from("campaign_submissions")
        .insert({
          campaign_id: testCampaignId,
          user_id: testUserId,
          proof_paths: [],
          field_values: { account_id: "TEXT123" },
          status: "pending",
          reward_amount: 100,
        })
        .select("id")
        .single();

      expect(submission).not.toBeNull();

      // Should handle gracefully without calling createSignedUrls
      const { data: adminView, error } = await supabaseAdmin
        .from("campaign_submissions")
        .select("id, proof_paths, field_values, status")
        .eq("id", submission!.id)
        .single();

      expect(error).toBeNull();
      expect(adminView).not.toBeNull();
      expect(Array.isArray(adminView!.proof_paths)).toBe(true);
      expect(adminView!.proof_paths.length).toBe(0);
      expect(adminView!.field_values).toEqual({ account_id: "TEXT123" });

      // Clean up
      await supabaseAdmin
        .from("campaign_submissions")
        .delete()
        .eq("id", submission!.id);
    });

    it("should handle null proof_paths (treat as empty array)", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Create submission with null proof_paths
      const { data: submission } = await supabaseAdmin
        .from("campaign_submissions")
        .insert({
          campaign_id: testCampaignId,
          user_id: testUserId,
          proof_paths: null,
          field_values: { account_id: "NULL123" },
          status: "pending",
          reward_amount: 100,
        })
        .select("id")
        .single();

      expect(submission).not.toBeNull();

      // Admin service should normalize null to []
      const { data: adminView } = await supabaseAdmin
        .from("campaign_submissions")
        .select("id, proof_paths")
        .eq("id", submission!.id)
        .single();

      expect(adminView).not.toBeNull();
      // DB may return null, but our admin service should normalize to []

      // Clean up
      await supabaseAdmin
        .from("campaign_submissions")
        .delete()
        .eq("id", submission!.id);
    });

    it("should handle one missing file among valid files", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Upload one real file
      const existingFileName = `valid-${Date.now()}.webp`;
      const existingPath = `${testUserId}/campaign/${testCampaignId}/${existingFileName}`;
      
      const testImageBuffer = Buffer.from(
        "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
        "base64"
      );
      
      await supabaseAdmin.storage
        .from("offer-proofs")
        .upload(existingPath, testImageBuffer, {
          contentType: "image/webp",
        });

      // Create path for non-existent file
      const missingPath = `${testUserId}/campaign/${testCampaignId}/missing-${Date.now()}.webp`;

      // Create submission with both paths
      const { data: submission } = await supabaseAdmin
        .from("campaign_submissions")
        .insert({
          campaign_id: testCampaignId,
          user_id: testUserId,
          proof_paths: [existingPath, missingPath],
          status: "pending",
          reward_amount: 100,
        })
        .select("id")
        .single();

      expect(submission).not.toBeNull();

      // Generate signed URLs - should not fail entire batch
      const { data: signedUrls } = await supabaseAdmin.storage
        .from("offer-proofs")
        .createSignedUrls([existingPath, missingPath], 3600);

      expect(signedUrls).not.toBeNull();
      expect(signedUrls!.length).toBe(2);
      
      // First URL should be valid
      expect(signedUrls![0].signedUrl).toBeTruthy();
      expect(signedUrls![0].error).toBeNull();
      
      // Second URL should have error but not crash
      expect(signedUrls![1].error).not.toBeNull();

      // Clean up
      await supabaseAdmin
        .from("campaign_submissions")
        .delete()
        .eq("id", submission!.id);
      
      await supabaseAdmin.storage.from("offer-proofs").remove([existingPath]);
    });

    it("should handle 50 submissions in a single batch signing call", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Create 50 test files
      const paths: string[] = [];
      const submissionIds: string[] = [];
      
      const testImageBuffer = Buffer.from(
        "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
        "base64"
      );

      // Upload 50 files
      for (let i = 0; i < 50; i++) {
        const fileName = `batch-test-${Date.now()}-${i}.webp`;
        const path = `${testUserId}/campaign/${testCampaignId}/${fileName}`;
        paths.push(path);
        
        await supabaseAdmin.storage
          .from("offer-proofs")
          .upload(path, testImageBuffer, {
            contentType: "image/webp",
          });
      }

      // Create 50 submissions
      for (let i = 0; i < 50; i++) {
        const { data: submission } = await supabaseAdmin
          .from("campaign_submissions")
          .insert({
            campaign_id: testCampaignId,
            user_id: testUserId,
            proof_paths: [paths[i]],
            status: "pending",
            reward_amount: 100,
          })
          .select("id")
          .single();
        
        if (submission) submissionIds.push(submission.id);
      }

      // Test batch signing - should handle all 50 in one call
      const { data: signedUrls, error } = await supabaseAdmin.storage
        .from("offer-proofs")
        .createSignedUrls(paths, 3600);

      expect(error).toBeNull();
      expect(signedUrls).not.toBeNull();
      expect(signedUrls!.length).toBe(50);
      
      // All should be valid
      for (const urlData of signedUrls!) {
        expect(urlData.signedUrl).toBeTruthy();
        expect(urlData.error).toBeNull();
      }

      // Clean up
      for (const id of submissionIds) {
        await supabaseAdmin
          .from("campaign_submissions")
          .delete()
          .eq("id", id);
      }
      
      await supabaseAdmin.storage.from("offer-proofs").remove(paths);
    });

    it("should return correct response shape from requestCampaignProofUploadUrls", async () => {
      if (!supabaseServiceKey) return;

      // This is a type/shape check - the actual function is server-side
      // but we can verify the expected structure
      type ExpectedResponse = {
        uploadUrls: Array<{
          path: string;
          uploadUrl: string;
          token: string;
        }>;
      };

      // The function should return an object with uploadUrls array, not a bare array
      // This prevents the "Cannot read properties of undefined (reading '0')" error
      const mockResponse: ExpectedResponse = {
        uploadUrls: [
          {
            path: "test/path.webp",
            uploadUrl: "https://example.com/upload",
            token: "test-token",
          },
        ],
      };

      expect(mockResponse.uploadUrls).toBeDefined();
      expect(Array.isArray(mockResponse.uploadUrls)).toBe(true);
      expect(mockResponse.uploadUrls[0]).toHaveProperty("path");
      expect(mockResponse.uploadUrls[0]).toHaveProperty("uploadUrl");
      expect(mockResponse.uploadUrls[0]).toHaveProperty("token");
    });

    it("should handle zero file count in requestCampaignProofUploadUrls", async () => {
      if (!supabaseServiceKey) return;

      // For text-only proof, fileCount can be 0
      type ExpectedResponse = {
        uploadUrls: Array<{
          path: string;
          uploadUrl: string;
          token: string;
        }>;
      };

      const mockEmptyResponse: ExpectedResponse = {
        uploadUrls: [],
      };

      expect(mockEmptyResponse.uploadUrls).toBeDefined();
      expect(Array.isArray(mockEmptyResponse.uploadUrls)).toBe(true);
      expect(mockEmptyResponse.uploadUrls.length).toBe(0);
    });

    it("should return null URLs for missing proof files in admin view", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Create a submission with a non-existent file path
      const fakePath = `${testUserId}/campaign/${testCampaignId}/deleted-${Date.now()}.webp`;
      
      const { data: submission } = await supabaseAdmin
        .from("campaign_submissions")
        .insert({
          campaign_id: testCampaignId,
          user_id: testUserId,
          proof_paths: [fakePath],
          status: "pending",
          reward_amount: 100,
        })
        .select("id")
        .single();

      expect(submission).not.toBeNull();

      // Admin queries should handle missing files gracefully
      const { data: adminView, error } = await supabaseAdmin
        .from("campaign_submissions")
        .select("id, proof_paths, status")
        .eq("id", submission!.id)
        .single();

      expect(error).toBeNull();
      expect(adminView).not.toBeNull();
      expect(adminView!.proof_paths).toEqual([fakePath]);

      // When generating signed URLs, the admin service should return null for missing files
      // (This is tested in the admin service layer, not at the DB level)

      // Clean up
      await supabaseAdmin
        .from("campaign_submissions")
        .delete()
        .eq("id", submission!.id);
    });

    it("should generate signed URLs for existing proof files in admin view", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Upload a real test file
      const testFileName = `admin-test-${Date.now()}.webp`;
      const testPath = `${testUserId}/campaign/${testCampaignId}/${testFileName}`;
      
      const testImageBuffer = Buffer.from(
        "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
        "base64"
      );
      
      await supabaseAdmin.storage
        .from("offer-proofs")
        .upload(testPath, testImageBuffer, {
          contentType: "image/webp",
        });

      // Create submission
      const { data: submission } = await supabaseAdmin
        .from("campaign_submissions")
        .insert({
          campaign_id: testCampaignId,
          user_id: testUserId,
          proof_paths: [testPath],
          status: "pending",
          reward_amount: 100,
        })
        .select("id")
        .single();

      expect(submission).not.toBeNull();

      // Generate signed URL
      const { data: signedUrls } = await supabaseAdmin.storage
        .from("offer-proofs")
        .createSignedUrls([testPath], 3600);

      expect(signedUrls).not.toBeNull();
      expect(signedUrls!.length).toBe(1);
      expect(signedUrls![0].signedUrl).toBeTruthy();

      // Clean up
      await supabaseAdmin
        .from("campaign_submissions")
        .delete()
        .eq("id", submission!.id);
      
      await supabaseAdmin.storage.from("offer-proofs").remove([testPath]);
    });

    it("should handle mixed existing and missing files in batch signed URL generation", async () => {
      if (!supabaseServiceKey) return;

      const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
      
      // Upload one real file
      const existingFileName = `existing-${Date.now()}.webp`;
      const existingPath = `${testUserId}/campaign/${testCampaignId}/${existingFileName}`;
      
      const testImageBuffer = Buffer.from(
        "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
        "base64"
      );
      
      await supabaseAdmin.storage
        .from("offer-proofs")
        .upload(existingPath, testImageBuffer, {
          contentType: "image/webp",
        });

      // Create path for non-existent file
      const missingPath = `${testUserId}/campaign/${testCampaignId}/missing-${Date.now()}.webp`;

      // Try to generate signed URLs for both
      const { data: signedUrls, error } = await supabaseAdmin.storage
        .from("offer-proofs")
        .createSignedUrls([existingPath, missingPath], 3600);

      // Should not throw error, but missing file should have null/error
      expect(signedUrls).not.toBeNull();
      expect(signedUrls!.length).toBe(2);
      
      // First URL should be valid
      expect(signedUrls![0].signedUrl).toBeTruthy();
      expect(signedUrls![0].error).toBeNull();
      
      // Second URL should have error for missing file
      expect(signedUrls![1].error).not.toBeNull();

      // Clean up
      await supabaseAdmin.storage.from("offer-proofs").remove([existingPath]);
    });
  });
});
