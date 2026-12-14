-- ============================================================================
-- Task Referral System Migration - Phase 1
-- ============================================================================
-- Two tasks: tier1 (admin-editable country list) and all_countries (any)
-- VPN: pay only when clean; pending/failed retried, never permanently rejected
-- Limits never permanently reject (allow retry when limits reset)
-- ============================================================================

-- ============================================================================
-- 1. CONFIG TABLE (admin-managed settings per task type)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_config (
  task_type text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false, -- Disabled by default
  reward_usd numeric(10,2) NOT NULL CHECK (reward_usd > 0),
  eligible_countries text[] NOT NULL DEFAULT '{}', -- Admin-editable list for tier1
  min_friend_earning_usd numeric(10,2) NOT NULL DEFAULT 0,
  max_friends_per_user integer CHECK (max_friends_per_user > 0),
  max_friends_per_day integer CHECK (max_friends_per_day > 0),
  total_budget_usd numeric(10,2) CHECK (total_budget_usd > 0),
  budget_used_usd numeric(10,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Insert default config (both disabled initially)
INSERT INTO public.task_referral_config (
  task_type, 
  enabled, 
  reward_usd, 
  eligible_countries,
  min_friend_earning_usd,
  max_friends_per_user,
  max_friends_per_day,
  total_budget_usd
)
VALUES 
  (
    'tier1',
    false, 
    1.50, 
    ARRAY['US','CA','GB','AU','NZ','IE','DE','FR','NL','BE','AT','CH','SE','NO','DK','FI'],
    0,
    NULL, -- unlimited per user
    NULL, -- unlimited per day
    NULL  -- unlimited budget
  ),
  (
    'all_countries',
    false, 
    0.50, 
    ARRAY[]::text[], -- empty = all countries eligible
    0,
    NULL,
    NULL,
    NULL
  )
ON CONFLICT (task_type) DO NOTHING;

COMMENT ON TABLE public.task_referral_config IS 'Configuration for task referral rewards - admin managed, disabled by default';
COMMENT ON COLUMN public.task_referral_config.eligible_countries IS 'For tier1: admin-editable country list. For all_countries: empty array = all eligible';
COMMENT ON COLUMN public.task_referral_config.min_friend_earning_usd IS 'Minimum amount friend must earn to qualify referrer for reward';
COMMENT ON COLUMN public.task_referral_config.max_friends_per_user IS 'Max successful referrals per referrer (NULL = unlimited)';
COMMENT ON COLUMN public.task_referral_config.max_friends_per_day IS 'Max successful referrals per referrer per day (NULL = unlimited)';
COMMENT ON COLUMN public.task_referral_config.total_budget_usd IS 'Total budget across all referrers (NULL = unlimited)';

-- RLS: Admins can read/write, authenticated users can read (for displaying task info)
ALTER TABLE public.task_referral_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_config public read" ON public.task_referral_config
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "task_referral_config admin write" ON public.task_referral_config
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_config service" ON public.task_referral_config
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 2. SIGNUPS TABLE (tracks when friend signs up via ?tref= link)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_type text NOT NULL REFERENCES public.task_referral_config(task_type),
  referral_code text NOT NULL, -- The ?tref= code used
  signup_country text, -- Server-detected, locked at signup
  signup_device_id text,
  signup_ip text,
  signup_vpn_status text NOT NULL DEFAULT 'pending' CHECK (signup_vpn_status IN ('clean', 'detected', 'pending', 'check_failed')),
  signup_vpn_risk_score integer,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
  admin_override boolean DEFAULT false,
  admin_override_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  
  -- Prevent self-referral
  CHECK (referrer_id != friend_id),
  
  -- One friend can only be referred once per task type
  UNIQUE (friend_id, task_type)
);

CREATE INDEX IF NOT EXISTS idx_task_referral_signups_referrer 
  ON public.task_referral_signups(referrer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_signups_friend 
  ON public.task_referral_signups(friend_id);
CREATE INDEX IF NOT EXISTS idx_task_referral_signups_pending 
  ON public.task_referral_signups(status, signup_vpn_status) 
  WHERE status = 'pending';

COMMENT ON TABLE public.task_referral_signups IS 'Records when a friend signs up via ?tref= link. VPN status: pay only when clean; pending/failed can be retried.';
COMMENT ON COLUMN public.task_referral_signups.signup_country IS 'Server-detected country at signup time, locked';
COMMENT ON COLUMN public.task_referral_signups.signup_vpn_status IS 'clean=pay, detected=reject, pending/check_failed=retry later';
COMMENT ON COLUMN public.task_referral_signups.status IS 'pending=awaiting first completion, completed=paid, rejected=ineligible (not from limits)';

-- RLS: Service role only (users get masked data via server function)
ALTER TABLE public.task_referral_signups ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_signups service" ON public.task_referral_signups
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 3. COMPLETIONS TABLE (payment records)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signup_id uuid NOT NULL REFERENCES public.task_referral_signups(id) ON DELETE CASCADE,
  task_type text NOT NULL,
  completion_type text NOT NULL CHECK (completion_type IN ('offer_task', 'survey_task', 'microtask', 'quest', 'special_task')),
  completion_reference_id text, -- Link to source record
  completion_amount_usd numeric(10,2),
  completion_country text,
  reward_paid_usd numeric(10,2) NOT NULL,
  wallet_transaction_id uuid, -- Link to wallet_transactions for reversal
  created_at timestamptz NOT NULL DEFAULT now(),
  
  -- One payment per signup
  UNIQUE (signup_id)
);

CREATE INDEX IF NOT EXISTS idx_task_referral_completions_signup 
  ON public.task_referral_completions(signup_id);
CREATE INDEX IF NOT EXISTS idx_task_referral_completions_task_type 
  ON public.task_referral_completions(task_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_completions_wallet_tx
  ON public.task_referral_completions(wallet_transaction_id) WHERE wallet_transaction_id IS NOT NULL;

COMMENT ON TABLE public.task_referral_completions IS 'Records of referral rewards paid. wallet_transaction_id for reversal support.';

-- RLS: Service role only
ALTER TABLE public.task_referral_completions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_completions service" ON public.task_referral_completions
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 4. AUDIT TABLE (admin actions log)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES public.profiles(id),
  action text NOT NULL CHECK (action IN ('config_update', 'manual_approve', 'manual_reject', 'reversal', 'vpn_retry')),
  task_type text,
  signup_id uuid REFERENCES public.task_referral_signups(id) ON DELETE SET NULL,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_task_referral_audit_admin 
  ON public.task_referral_audit(admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_audit_signup 
  ON public.task_referral_audit(signup_id);

COMMENT ON TABLE public.task_referral_audit IS 'Admin actions audit log';

-- RLS: Admins can read, service_role can write
ALTER TABLE public.task_referral_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_audit admin read" ON public.task_referral_audit
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_audit service write" ON public.task_referral_audit
  FOR INSERT TO service_role
  WITH CHECK (true);

-- ============================================================================
-- 5. OFFER TASK OVERRIDE FLAG
-- ============================================================================
ALTER TABLE public.offer_tasks 
  ADD COLUMN IF NOT EXISTS counts_for_referral boolean; 

CREATE INDEX IF NOT EXISTS idx_offer_tasks_referral_flag 
  ON public.offer_tasks(counts_for_referral) 
  WHERE counts_for_referral IS NOT NULL;

COMMENT ON COLUMN public.offer_tasks.counts_for_referral IS 
  'Admin override: NULL=auto-detect (exclude games/multi-step), true=always count, false=never count';

-- ============================================================================
-- 6. SPECIAL TASKS OVERRIDE FLAG
-- ============================================================================
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS counts_for_referral boolean DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_tasks_referral_flag
  ON public.tasks(counts_for_referral)
  WHERE counts_for_referral = true;

COMMENT ON COLUMN public.tasks.counts_for_referral IS
  'Whether completing this special task counts for task referral';

-- ============================================================================
-- 7. PAYMENT FUNCTION
-- ============================================================================
-- SET search_path in function definition, not in body
CREATE OR REPLACE FUNCTION public.pay_task_referral_reward(
  p_signup_id uuid,
  p_completion_type text,
  p_completion_reference_id text,
  p_completion_amount_usd numeric,
  p_completion_country text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_signup public.task_referral_signups;
  v_config public.task_referral_config;
  v_reward_usd numeric;
  v_completion_id uuid;
  v_wallet_result jsonb;
  v_per_user_count int;
  v_per_day_count int;
BEGIN
  -- 1. Fetch and lock the signup record
  SELECT * INTO v_signup
  FROM public.task_referral_signups
  WHERE id = p_signup_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'Signup not found');
  END IF;

  -- 2. Check if already paid
  IF EXISTS(SELECT 1 FROM public.task_referral_completions WHERE signup_id = p_signup_id) THEN
    RETURN jsonb_build_object('success', false, 'message', 'Already paid');
  END IF;

  -- 3. Check status (don't pay if explicitly rejected, but allow pending)
  IF v_signup.status = 'rejected' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Signup rejected');
  END IF;

  -- 4. Fetch and lock config for limit checks
  SELECT * INTO v_config
  FROM public.task_referral_config
  WHERE task_type = v_signup.task_type
  FOR UPDATE;

  IF NOT FOUND OR NOT v_config.enabled THEN
    RETURN jsonb_build_object('success', false, 'message', 'Task type not enabled');
  END IF;

  v_reward_usd := v_config.reward_usd;

  -- ───────────────────────────────────────────────────────────────────
  -- FRAUD/VPN CHECKS (can permanently reject)
  -- ───────────────────────────────────────────────────────────────────
  
  -- 5. VPN check: Pay only when clean
  IF v_signup.signup_vpn_status = 'detected' THEN
    -- Detected VPN = block payment (admin can override via manual approval)
    UPDATE public.task_referral_signups
    SET status = 'rejected', updated_at = now()
    WHERE id = p_signup_id;
    RETURN jsonb_build_object('success', false, 'message', 'VPN detected - blocked');
  END IF;
  
  IF v_signup.signup_vpn_status IN ('pending', 'check_failed') THEN
    -- VPN check not complete or failed = retry later (don't set any permanent status)
    RETURN jsonb_build_object('success', false, 'message', 'VPN check incomplete, retry later');
  END IF;

  -- ───────────────────────────────────────────────────────────────────
  -- ELIGIBILITY CHECKS (non-permanent, can retry)
  -- ───────────────────────────────────────────────────────────────────

  -- 6. Country eligibility check
  IF p_completion_country IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'Country unknown');
  END IF;

  -- For tier1: check against admin-editable country list
  IF v_signup.task_type = 'tier1' THEN
    IF NOT (p_completion_country = ANY(v_config.eligible_countries)) THEN
      RETURN jsonb_build_object('success', false, 'message', 'Country not eligible for tier1');
    END IF;
  END IF;
  -- For all_countries: empty array = all eligible (no check needed)

  -- 7. Min earning check
  IF p_completion_amount_usd < v_config.min_friend_earning_usd THEN
    RETURN jsonb_build_object('success', false, 'message', 'Below minimum earning');
  END IF;

  -- 8. Per-user limit (non-permanent: can pay more when this count is below limit)
  IF v_config.max_friends_per_user IS NOT NULL THEN
    SELECT COUNT(*) INTO v_per_user_count
    FROM public.task_referral_completions c
    INNER JOIN public.task_referral_signups s ON c.signup_id = s.id
    WHERE s.referrer_id = v_signup.referrer_id 
      AND s.task_type = v_signup.task_type;
    
    IF v_per_user_count >= v_config.max_friends_per_user THEN
      RETURN jsonb_build_object('success', false, 'message', 'User limit reached');
    END IF;
  END IF;

  -- 9. Per-day limit (non-permanent: resets daily)
  IF v_config.max_friends_per_day IS NOT NULL THEN
    SELECT COUNT(*) INTO v_per_day_count
    FROM public.task_referral_completions c
    INNER JOIN public.task_referral_signups s ON c.signup_id = s.id
    WHERE s.referrer_id = v_signup.referrer_id
      AND s.task_type = v_signup.task_type
      AND c.created_at >= CURRENT_DATE;
    
    IF v_per_day_count >= v_config.max_friends_per_day THEN
      RETURN jsonb_build_object('success', false, 'message', 'Daily limit reached');
    END IF;
  END IF;

  -- 10. Budget check (non-permanent if admin increases budget)
  IF v_config.total_budget_usd IS NOT NULL THEN
    IF v_config.budget_used_usd + v_reward_usd > v_config.total_budget_usd THEN
      RETURN jsonb_build_object('success', false, 'message', 'Budget exhausted');
    END IF;
  END IF;

  -- 11. Credit referrer's wallet (p_reference_id as uuid, not text)
  v_wallet_result := public.wallet_apply(
    p_user_id := v_signup.referrer_id,
    p_amount := v_reward_usd,
    p_source := 'task_referral',
    p_kind := 'earned',
    p_description := 'Task Referral: ' || v_signup.task_type,
    p_reference_id := p_signup_id,
    p_lifetime_earned_delta := NULL,
    p_allow_negative := false
  );

  -- 12. Check duplicate flag
  IF (v_wallet_result->>'duplicate')::boolean = true THEN
    RETURN jsonb_build_object('success', false, 'message', 'Already processed (duplicate)');
  END IF;

  -- 13. Create completion record
  INSERT INTO public.task_referral_completions (
    signup_id,
    task_type,
    completion_type,
    completion_reference_id,
    completion_amount_usd,
    completion_country,
    reward_paid_usd,
    wallet_transaction_id
  ) VALUES (
    p_signup_id,
    v_signup.task_type,
    p_completion_type,
    p_completion_reference_id,
    p_completion_amount_usd,
    p_completion_country,
    v_reward_usd,
    (v_wallet_result->>'transaction_id')::uuid
  ) RETURNING id INTO v_completion_id;

  -- 14. Update signup status and budget
  UPDATE public.task_referral_signups
  SET status = 'completed', updated_at = now()
  WHERE id = p_signup_id;

  UPDATE public.task_referral_config
  SET budget_used_usd = budget_used_usd + v_reward_usd
  WHERE task_type = v_signup.task_type;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'Reward paid successfully',
    'reward_paid', v_reward_usd,
    'completion_id', v_completion_id,
    'transaction_id', (v_wallet_result->>'transaction_id')::uuid
  );
END;
$$;

-- Revoke execute from public roles, grant only to service_role
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM anon;
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM authenticated;
GRANT EXECUTE ON FUNCTION public.pay_task_referral_reward TO service_role;

COMMENT ON FUNCTION public.pay_task_referral_reward IS 'Phase 1: Atomic payment for task referrals. VPN: pay only when clean. Limits are non-permanent (can retry). p_reference_id is uuid. Only callable by service_role.';
