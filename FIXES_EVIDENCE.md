# Task Referral Fixes - Evidence

## ✅ Fix 1: getTaskReferralStatsImpl and getTaskReferralFriendsImpl
**Status: COMPLETE**

### Changes Made:
- Removed query to non-existent `task_referral_completions` table
- Now computes from `task_referral_signups` only
- Status 'paid' = completion
- reward_paid_usd from signups table

### Evidence - getTaskReferralStatsImpl:
```typescript
// BEFORE: Queried task_referral_completions (doesn't exist)
const { data: completions } = await supabaseAdmin
  .from("task_referral_completions")
  .select("signup:task_referral_signups!inner(task_type), reward_paid_usd")
  .eq("signup.referrer_id", userId);

// AFTER: Uses task_referral_signups only
const { data: signups } = await supabaseAdmin
  .from("task_referral_signups")
  .select("task_type, status, reward_paid_usd")
  .eq("referrer_id", userId);

// Count paid signups as completions
if (signup.status === "paid") {
  stats[taskType].completions++;
  stats[taskType].earned += signup.reward_paid_usd || 0;
}
```

### Evidence - getTaskReferralFriendsImpl:
```typescript
// BEFORE: Fetched from task_referral_completions
const { data: completions } = await supabaseAdmin
  .from("task_referral_completions")
  .select("signup_id, reward_paid_usd, created_at")
  .in("signup_id", signupIds);

// AFTER: Gets data directly from task_referral_signups
const { data: signups } = await supabaseAdmin
  .from("task_referral_signups")
  .select(`
    id,
    task_type,
    status,
    reward_paid_usd,     // ✅ from signups
    created_at,
    paid_at,             // ✅ from signups
    friend:profiles!task_referral_signups_friend_id_fkey(name)
  `)
```

---

## ✅ Fix 2: adminOverrideTaskReferralImpl
**Status: COMPLETE**

### Changes Made:
- Removed direct table updates
- Now calls `admin_task_referral_action` RPC
- Added "reverse" action to validator
- Returns RPC result to surface to admin

### Evidence - Implementation:
```typescript
// BEFORE: Direct table updates
await supabaseAdmin
  .from("task_referral_signups")
  .update({ admin_override: true, admin_override_reason: reason })
  .eq("id", signupId);

await supabaseAdmin.from("task_referral_audit").insert({
  admin_id: adminId,
  action: `manual_${action}`,
  signup_id: signupId,
  details: { reason },
});

// AFTER: RPC call only
const { data: result, error } = await supabaseAdmin.rpc("admin_task_referral_action", {
  p_admin_id: adminId,
  p_signup_id: signupId,
  p_action: action,
  p_reason: reason,
});

if (error) {
  throw new Error(`Admin action failed: ${error.message}`);
}

return { result: result || "unknown" };
```

### Evidence - Validator:
```typescript
// BEFORE
action: z.enum(["approve", "reject"]),

// AFTER
action: z.enum(["approve", "reject", "reverse"]),
```

### Evidence - Type Signature:
```typescript
// BEFORE
action: "approve" | "reject",
): Promise<void> {

// AFTER
action: "approve" | "reject" | "reverse",
): Promise<{ result: string }> {
```

---

## ✅ Fix 3: adminUpdateTaskReferralConfig
**Status: COMPLETE**

### Changes Made:
- Removed non-existent columns: daily_limit, weekly_limit, monthly_limit
- Added real columns: title, description, eligible_countries, require_vpn_check, allowed_types, min_friend_earning_usd, max_friends_per_user, max_friends_per_day, total_budget_usd
- Fixed audit insert: removed task_type column, moved it to details object

### Evidence - Type Signature:
```typescript
// BEFORE
updates: {
  enabled?: boolean;
  reward_usd?: number;
  daily_limit?: number | null;
  weekly_limit?: number | null;
  monthly_limit?: number | null;
}

// AFTER
updates: {
  enabled?: boolean;
  title?: string;
  description?: string;
  reward_usd?: number;
  eligible_countries?: string[];
  require_vpn_check?: boolean;
  allowed_types?: string[];
  min_friend_earning_usd?: number;
  max_friends_per_user?: number | null;
  max_friends_per_day?: number | null;
  total_budget_usd?: number | null;
}
```

### Evidence - Audit Insert:
```typescript
// BEFORE: task_type as column (doesn't exist in audit table)
await supabaseAdmin.from("task_referral_audit").insert({
  admin_id: adminId,
  action: "config_update",
  task_type: taskType,  // ❌ Not a column
  details: { updates },
});

// AFTER: task_type in details
await supabaseAdmin.from("task_referral_audit").insert({
  admin_id: adminId,
  action: "config_update",
  details: { task_type: taskType, updates },  // ✅ In details
});
```

---

## Commit Evidence:
```
commit eb7f5fd
Author: ...
Date:   ...

    fix(task-referral): Fix 1-3: use task_referral_signups only, RPC for admin actions, correct config columns
    
     2 files changed, 42 insertions(+), 74 deletions(-)
```

### Files Modified:
1. `src/lib/coinquest.server.ts` - 3 functions fixed
2. `src/lib/coinquest.functions.ts` - validator updated

---

## ⏳ Fix 4: Admin page counts_for_referral toggles
**Status: IN PROGRESS**
- Need to add offer_tasks toggle UI
- Need to add special tasks toggle UI
- Need to add warning for unlimited limits + no budget

## ⏳ Fix 5: task.tsx remove hardcoded props
**Status: IN PROGRESS**
- Need to fetch task_referral_config from database
- Show only enabled tasks
- Use title, description, reward from DB
- Show real full link in detail page

## ⏳ Fix 6: Tests must run
**Status: NOT STARTED**
- Tests currently skip due to missing Supabase credentials
- Need mocks or throwaway database
