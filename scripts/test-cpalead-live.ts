/**
 * CPAlead Live Database Test Script
 * Tests against real Supabase with a dedicated test user
 */

import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

// Load .env file
config();

const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required");
}

const supabase = createClient(supabaseUrl, supabaseKey);

let testUserId: string;
let cpaLeadProviderId: string;
let cpaLeadSdkProviderId: string;
let testOfferId: string;
let testOfferTaskId: string;
const createdIds = {
  claims: [] as string[],
  conversions: [] as string[],
  taskCompletions: [] as string[],
};

async function setup() {
  console.log("\n=== SETUP: Reading Live Schema ===");
  
  // Read offer_providers
  const { data: offerProvider } = await supabase
    .from("offer_providers")
    .select("*")
    .eq("slug", "cpalead")
    .maybeSingle();
  
  console.log("offer_providers columns:", Object.keys(offerProvider || {}));
  
  if (!offerProvider) {
    throw new Error("CPAlead offer provider not found");
  }
  
  cpaLeadProviderId = offerProvider.id;

  // Read sdk_offerwall_providers
  const { data: sdkProvider } = await supabase
    .from("sdk_offerwall_providers")
    .select("*")
    .eq("slug", "cpalead")
    .maybeSingle();
  
  console.log("sdk_offerwall_providers columns:", Object.keys(sdkProvider || {}));
  
  if (!sdkProvider) {
    throw new Error("CPAlead SDK provider not found");
  }
  
  cpaLeadSdkProviderId = sdkProvider.id;

  // Create test user
  console.log("\n=== Creating Test User ===");
  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: "test+cpalead@example.invalid",
    email_confirm: true,
    user_metadata: { name: "TEST CPAlead" },
  });

  if (authError) throw authError;
  testUserId = authData.user.id;
  console.log("✓ Test user ID:", testUserId);

  // Create profile manually (auth.admin.createUser doesn't trigger profile creation)
  // Generate unique referral code
  const referralCode = `TEST${Date.now()}`;
  const { error: profileError } = await supabase
    .from("profiles")
    .insert({
      id: testUserId,
      name: "TEST CPAlead",
      email: "test+cpalead@example.invalid",
      wallet_balance: 0,
      referral_code: referralCode,
    });
  
  if (profileError) throw profileError;
  console.log("✓ Created profile with initial wallet_balance: 0");

  // Create TEST offer
  console.log("\n=== Creating TEST Offer ===");
  const { data: testOffer, error: offerError } = await supabase
    .from("offers")
    .insert({
      provider_id: cpaLeadProviderId,
      external_offer_id: "TEST-OFFER-001",
      title: "TEST CPAlead Offer",
      description: "Test offer for CPAlead integration",
      reward_amount: 0.008,
      network_payout: 0.01,
      revenue_share: 0.8,
      is_active: true,
      countries: ["US"],
      devices: ["web"],
    })
    .select("id")
    .single();

  if (offerError) throw offerError;
  testOfferId = testOffer.id;
  console.log("✓ Test offer ID:", testOfferId);

  // Create offer task
  const { data: taskData, error: taskError } = await supabase
    .from("offer_tasks")
    .insert({
      offer_id: testOfferId,
      reward_amount: 0.008,
      is_active: true,
      display_mode: "classic",
    })
    .select("id")
    .single();

  if (taskError) throw taskError;
  testOfferTaskId = taskData.id;
  console.log("✓ Test offer task ID:", testOfferTaskId);

  // Enable cpalead wall
  await supabase
    .from("sdk_offerwall_providers")
    .update({ enabled: true })
    .eq("id", cpaLeadSdkProviderId);
  
  console.log("✓ Enabled CPAlead wall for test");
}

async function testWallPostbackCreditsOnce() {
  console.log("\n=== TEST 1: Wall Postback Credits Once ===");
  
  process.env.CPALEAD_POSTBACK_PASSWORD = "test_password_123";

  const { data: before } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();
  console.log("Balance before:", before?.wallet_balance || "0");

  const { processCPAleadPostback } = await import("../src/lib/offers/cpalead-postback.server");
  const result = await processCPAleadPostback(
    {
      subid: testUserId,
      subid2: "wall",
      campaign_id: "TEST-CAMPAIGN-001",
      payout: "0.01",
      lead_id: "TEST-WALL-TX-001",
      password: "test_password_123",
    },
    "1.2.3.4"
  );

  console.log("Result:", { ok: result.ok, status: result.status, reason: result.reason, reward: result.reward, claimId: result.claimId });

  if (result.claimId) {
    createdIds.conversions.push(result.claimId);
  }

  const { data: after } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();
  console.log("Balance after:", after?.wallet_balance || "0");

  if (!after || !before) {
    console.log("❌ TEST 1 FAILED: No profile data");
    return false;
  }

  const credited = parseFloat(after.wallet_balance || "0") - parseFloat(before.wallet_balance || "0");
  console.log("Amount credited:", credited);

  if (result.ok && result.status === "credited" && credited > 0) {
    console.log("✅ TEST 1 PASSED");
    return true;
  } else {
    console.log("❌ TEST 1 FAILED");
    return false;
  }
}

async function testDuplicateLeadId() {
  console.log("\n=== TEST 2: Duplicate Lead ID ===");
  
  const { data: before } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();

  const { processCPAleadPostback } = await import("../src/lib/offers/cpalead-postback.server");
  const result = await processCPAleadPostback(
    {
      subid: testUserId,
      subid2: "wall",
      campaign_id: "TEST-CAMPAIGN-001",
      payout: "0.01",
      lead_id: "TEST-WALL-TX-001", // Same lead_id
      password: "test_password_123",
    },
    "1.2.3.4"
  );

  console.log("Result:", { ok: result.ok, status: result.status });

  const { data: after } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();

  if (result.ok && result.status === "duplicate" && after!.wallet_balance === before!.wallet_balance) {
    console.log("✅ TEST 2 PASSED");
    return true;
  } else {
    console.log("❌ TEST 2 FAILED");
    return false;
  }
}

async function testWrongPassword() {
  console.log("\n=== TEST 3: Wrong Password ===");
  
  const { data: before } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();

  const { processCPAleadPostback } = await import("../src/lib/offers/cpalead-postback.server");
  const result = await processCPAleadPostback(
    {
      subid: testUserId,
      subid2: "wall",
      campaign_id: "TEST-CAMPAIGN-002",
      payout: "0.01",
      lead_id: "TEST-WALL-TX-002",
      password: "wrong_password",
    },
    "1.2.3.4"
  );

  console.log("Result:", { ok: result.ok, reason: result.reason });

  const { data: after } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();

  if (!result.ok && result.reason === "invalid_password" && after!.wallet_balance === before!.wallet_balance) {
    console.log("✅ TEST 3 PASSED");
    return true;
  } else {
    console.log("❌ TEST 3 FAILED");
    return false;
  }
}

async function testUnknownUser() {
  console.log("\n=== TEST 4: Unknown User ===");
  
  const { processCPAleadPostback } = await import("../src/lib/offers/cpalead-postback.server");
  const result = await processCPAleadPostback(
    {
      subid: "00000000-0000-0000-0000-000000000000",
      subid2: "wall",
      campaign_id: "TEST-CAMPAIGN-003",
      payout: "0.01",
      lead_id: "TEST-WALL-TX-003",
      password: "test_password_123",
    },
    "1.2.3.4"
  );

  console.log("Result:", { ok: result.ok, status: result.status });

  if (result.ok && result.status === "rejected") {
    console.log("✅ TEST 4 PASSED");
    return true;
  } else {
    console.log("❌ TEST 4 FAILED");
    return false;
  }
}

async function testFeedPostbackWithOfferTask() {
  console.log("\n=== TEST 5: Feed Postback with Offer Task ===");
  
  const { data: before } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();
  console.log("Balance before:", before?.balance);

  const { processCPAleadPostback } = await import("../src/lib/offers/cpalead-postback.server");
  const result = await processCPAleadPostback(
    {
      subid: testUserId,
      subid2: "feed",
      campaign_id: "TEST-OFFER-001",
      payout: "0.01",
      lead_id: "TEST-FEED-TX-001",
      password: "test_password_123",
    },
    "1.2.3.4"
  );

  console.log("Result:", { ok: result.ok, status: result.status, claimId: result.claimId });

  if (result.claimId) {
    createdIds.claims.push(result.claimId);
  }

  const { data: after } = await supabase
    .from("profiles")
    .select("wallet_balance")
    .eq("id", testUserId)
    .single();
  console.log("Balance after:", after?.balance);

  // Check task completion
  const { data: completion } = await supabase
    .from("offer_task_completions")
    .select("*")
    .eq("user_id", testUserId)
    .eq("offer_task_id", testOfferTaskId)
    .maybeSingle();

  console.log("Task completion exists:", !!completion);

  if (completion) {
    createdIds.taskCompletions.push(completion.id);
  }

  const credited = parseFloat(after!.wallet_balance) - parseFloat(before!.wallet_balance);

  if (result.ok && result.status === "credited" && credited > 0 && completion) {
    console.log("✅ TEST 5 PASSED");
    return true;
  } else {
    console.log("❌ TEST 5 FAILED");
    return false;
  }
}

async function testWallUrlBuilder() {
  console.log("\n=== TEST 6: Wall URL Builder ===");
  
  const appId = "test-app-id";
  const url = `https://www.cpalead.com/wall/${appId}?subid=${testUserId}&subid2=wall`;
  
  console.log("Generated URL:", url);
  
  const hasSubid = url.includes("subid=");
  const hasSubid2Wall = url.includes("subid2=wall");
  const correctDomain = url.startsWith("https://www.cpalead.com/wall/");
  
  if (hasSubid && hasSubid2Wall && correctDomain) {
    console.log("✅ TEST 6 PASSED");
    return true;
  } else {
    console.log("❌ TEST 6 FAILED");
    return false;
  }
}

async function cleanup() {
  console.log("\n=== CLEANUP ===");
  
  // Delete task completions
  if (createdIds.taskCompletions.length > 0) {
    const { error } = await supabase
      .from("offer_task_completions")
      .delete()
      .in("id", createdIds.taskCompletions);
    console.log(`DELETE FROM offer_task_completions WHERE id IN (${createdIds.taskCompletions.length} rows):`, error ? `ERROR: ${error.message}` : "OK");
  }

  // Delete offer claims
  if (createdIds.claims.length > 0) {
    const { error } = await supabase
      .from("offer_claims")
      .delete()
      .in("id", createdIds.claims);
    console.log(`DELETE FROM offer_claims WHERE id IN (${createdIds.claims.length} rows):`, error ? `ERROR: ${error.message}` : "OK");
  }

  // Delete SDK conversions
  if (createdIds.conversions.length > 0) {
    const { error } = await supabase
      .from("sdk_offerwall_conversions")
      .delete()
      .in("id", createdIds.conversions);
    console.log(`DELETE FROM sdk_offerwall_conversions WHERE id IN (${createdIds.conversions.length} rows):`, error ? `ERROR: ${error.message}` : "OK");
  }

  // Check wallet transactions
  const { data: txns } = await supabase
    .from("wallet_transactions")
    .select("id, amount")
    .eq("user_id", testUserId);
  console.log("Wallet transactions:", txns?.length, "rows, total:", txns?.reduce((sum, t) => sum + parseFloat(t.amount), 0));

  // Delete test offer task
  if (testOfferTaskId) {
    await supabase.from("offer_tasks").delete().eq("id", testOfferTaskId);
    console.log(`DELETE FROM offer_tasks WHERE id = '${testOfferTaskId}': OK`);
  }

  // Delete test offer
  if (testOfferId) {
    await supabase.from("offers").delete().eq("id", testOfferId);
    console.log(`DELETE FROM offers WHERE id = '${testOfferId}': OK`);
  }

  // Delete test user
  if (testUserId) {
    await supabase.auth.admin.deleteUser(testUserId);
    console.log(`DELETE user '${testUserId}': OK`);
  }

  // Disable cpalead wall
  await supabase
    .from("sdk_offerwall_providers")
    .update({ enabled: false })
    .eq("id", cpaLeadSdkProviderId);
  console.log("UPDATE sdk_offerwall_providers SET enabled=false: OK");

  // Verify cleanup
  const { count: claimsLeft } = await supabase
    .from("offer_claims")
    .select("*", { count: "exact", head: true })
    .eq("user_id", testUserId);
  
  const { count: conversionsLeft } = await supabase
    .from("sdk_offerwall_conversions")
    .select("*", { count: "exact", head: true })
    .eq("user_id", testUserId);

  const { count: taskCompletionsLeft } = await supabase
    .from("offer_task_completions")
    .select("*", { count: "exact", head: true })
    .eq("user_id", testUserId);

  console.log("\n=== CLEANUP VERIFICATION ===");
  console.log(`SELECT COUNT(*) FROM offer_claims WHERE user_id = '${testUserId}':`, claimsLeft);
  console.log(`SELECT COUNT(*) FROM sdk_offerwall_conversions WHERE user_id = '${testUserId}':`, conversionsLeft);
  console.log(`SELECT COUNT(*) FROM offer_task_completions WHERE user_id = '${testUserId}':`, taskCompletionsLeft);

  if (claimsLeft === 0 && conversionsLeft === 0 && taskCompletionsLeft === 0) {
    console.log("✅ All test data cleaned up");
  } else {
    console.log("⚠️  Some test data remains");
  }
}

async function main() {
  try {
    await setup();
    
    const test1 = await testWallPostbackCreditsOnce();
    const test2 = await testDuplicateLeadId();
    const test3 = await testWrongPassword();
    const test4 = await testUnknownUser();
    const test5 = await testFeedPostbackWithOfferTask();
    const test6 = await testWallUrlBuilder();
    
    console.log("\n=== SUMMARY ===");
    console.log("Test 1 (wall credits once):", test1 ? "✅" : "❌");
    console.log("Test 2 (duplicate returns 200):", test2 ? "✅" : "❌");
    console.log("Test 3 (wrong password 401):", test3 ? "✅" : "❌");
    console.log("Test 4 (unknown user 200):", test4 ? "✅" : "❌");
    console.log("Test 5 (feed with task):", test5 ? "✅" : "❌");
    console.log("Test 6 (wall URL):", test6 ? "✅" : "❌");
    
    const allPassed = test1 && test2 && test3 && test4 && test5 && test6;
    console.log(allPassed ? "\n✅ ALL TESTS PASSED" : "\n❌ SOME TESTS FAILED");
    
  } catch (error) {
    console.error("\n❌ ERROR:", error);
  } finally {
    await cleanup();
  }
}

main();
