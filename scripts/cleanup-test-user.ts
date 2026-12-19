import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
);

async function cleanup() {
  // Delete test conversions (by provider_transaction_id prefix)
  const { data: testConversions } = await supabase
    .from("sdk_offerwall_conversions")
    .select("id, provider_transaction_id")
    .like("provider_transaction_id", "TEST-%");
    
  if (testConversions && testConversions.length > 0) {
    console.log(`Found ${testConversions.length} test conversion(s):`, testConversions.map(c => c.provider_transaction_id));
    for (const conv of testConversions) {
      await supabase.from("sdk_offerwall_conversions").delete().eq("id", conv.id);
    }
    console.log("Deleted test conversions");
  } else {
    console.log("No test conversions found");
  }
  
  // Find and delete test user
  const { data: users } = await supabase.auth.admin.listUsers();
  const testUser = users?.users.find(u => u.email === "test+cpalead@example.invalid");
  
  if (testUser) {
    console.log("Found test user:", testUser.id);
    await supabase.auth.admin.deleteUser(testUser.id);
    console.log("Deleted test user");
  } else {
    console.log("No test user found");
  }
  
  // Delete test offers (by external_offer_id prefix)
  const { data: testOffers } = await supabase
    .from("offers")
    .select("id")
    .like("external_offer_id", "TEST-%");
    
  if (testOffers && testOffers.length > 0) {
    console.log(`Found ${testOffers.length} test offer(s)`);
    for (const offer of testOffers) {
      await supabase.from("offers").delete().eq("id", offer.id);
    }
    console.log("Deleted test offers");
  } else {
    console.log("No test offers found");
  }
  
  // Disable CPAlead wall
  await supabase
    .from("sdk_offerwall_providers")
    .update({ enabled: false })
    .eq("slug", "cpalead");
  console.log("Disabled CPAlead wall");
}

cleanup();
