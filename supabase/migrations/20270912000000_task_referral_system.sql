-- ============================================================================
-- Task Referral System Migration
-- ============================================================================
-- This migration creates a complete task referral system where users can
-- invite friends via ?tref= links and earn rewards when their friends
-- complete their first qualifying task.
--
-- Two tasks:
-- - tier1: US/CA/GB/AU/NZ/IE/DE/FR/NL/BE/AT/CH/SE/NO/DK/FI ($1.50 default)
-- - all_countries: Any country ($0.50 default)
--
-- Security: pay_task_referral_reward() uses SET search_path = '' and
-- schema-qualified names. EXECUTE granted only to service_role.
-- ============================================================================

-- ============================================================================
-- 1. CONFIG TABLE (admin-managed settings per task type)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_config (
  task_type text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  reward_usd numeric(10,2) NOT NULL CHECK (reward_usd > 0),
  daily_limit integer CHECK (daily_limit > 0),
  weekly_limit integer CHECK (weekly_limit > 0),
  monthly_limit integer CHECK (monthly_limit > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Insert default config for two tasks
INSERT INTO public.task_referral_config (task_type, enabled, reward_usd, daily_limit, weekly_limit, monthly_limit)
VALUES 
  ('tier1', true, 1.50, NULL, NULL, NULL),
  ('all_countries', true, 0.50, NULL, NULL, NULL)
ON CONFLICT (task_type) DO NOTHING;

COMMENT ON TABLE public.task_referral_config IS 'Configuration for task referral rewards - admin managed';
COMMENT ON COLUMN public.task_referral_config.task_type IS 'tier1 or all_countries';
COMMENT ON COLUMN public.task_referral_config.reward_usd IS 'Amount paid to referrer when friend completes first task';
COMMENT ON COLUMN public.task_referral_config.daily_limit IS 'Max number of payments per day (NULL = unlimited)';

-- RLS: Admins can read/write, service_role can read
ALTER TABLE public.task_referral_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_config admin read" ON public.task_referral_config
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_config admin write" ON public.task_referral_config
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_config service read" ON public.task_referral_config
  FOR SELECT TO service_role
  USING (true);

-- ============================================================================
-- 2. SIGNUPS TABLE (tracks when friend signs up via ?tref= link)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_type text NOT NULL REFERENCES public.task_referral_config(task_type),
  referral_code text NOT NULL, -- The ?tref= code used
  signup_device_id text,
  signup_ip text,
  signup_vpn_detected boolean DEFAULT false,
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
CREATE INDEX IF NOT EXISTS idx_task_referral_signups_status 
  ON public.task_referral_signups(status) WHERE status = 'pending';

COMMENT ON TABLE public.task_referral_signups IS 'Records when a friend signs up via ?tref= link';
COMMENT ON COLUMN public.task_referral_signups.signup_device_id IS 'Device ID at signup time (for duplicate check)';
COMMENT ON COLUMN public.task_referral_signups.status IS 'pending=awaiting first completion, completed=paid, rejected=ineligible';

-- RLS: Referrer can read MASKED data only, service_role can read/write all
ALTER TABLE public.task_referral_signups ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_signups service" ON public.task_referral_signups
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- Users CANNOT directly read this table - use server function instead

-- ============================================================================
-- 3. COMPLETIONS TABLE (payment records)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signup_id uuid NOT NULL REFERENCES public.task_referral_signups(id) ON DELETE CASCADE,
  task_type text NOT NULL,
  completion_type text NOT NULL CHECK (completion_type IN ('offer_task', 'survey_task', 'microtask', 'quest', 'special_task')),
  completion_reference_id text, -- Link to source record (offer_task_completion.id, quest_session.id, etc)
  completion_amount_usd numeric(10,2),
  completion_country text,
  completion_vpn_status text CHECK (completion_vpn_status IN ('clean', 'detected', 'check_failed')),
  reward_paid_usd numeric(10,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  
  -- One payment per signup
  UNIQUE (signup_id)
);

CREATE INDEX IF NOT EXISTS idx_task_referral_completions_signup 
  ON public.task_referral_completions(signup_id);
CREATE INDEX IF NOT EXISTS idx_task_referral_completions_task_type 
  ON public.task_referral_completions(task_type, created_at DESC);

COMMENT ON TABLE public.task_referral_completions IS 'Records of referral rewards paid';
COMMENT ON COLUMN public.task_referral_completions.completion_type IS 'What type of task the friend completed';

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
  action text NOT NULL CHECK (action IN ('config_update', 'manual_approve', 'manual_reject', 'reversal')),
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
-- 5. OFFER TASK OVERRIDE FLAG (admin can override game/multi-step exclusion)
-- ============================================================================
ALTER TABLE public.offer_tasks 
  ADD COLUMN IF NOT EXISTS counts_for_referral boolean; 
  -- NULL = auto-detect, true = always count, false = never count

CREATE INDEX IF NOT EXISTS idx_offer_tasks_referral_flag 
  ON public.offer_tasks(counts_for_referral) 
  WHERE counts_for_referral IS NOT NULL;

COMMENT ON COLUMN public.offer_tasks.counts_for_referral IS 
  'Admin override for task referral eligibility: NULL=auto-detect (exclude games/multi-step), true=always count, false=never count';

-- ============================================================================
-- 6. SPECIAL TASKS OVERRIDE FLAG (admin picks which special tasks count)
-- ============================================================================
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS counts_for_referral boolean DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_tasks_referral_flag
  ON public.tasks(counts_for_referral)
  WHERE counts_for_referral = true;

COMMENT ON COLUMN public.tasks.counts_for_referral IS
  'Whether completing this special task counts for task referral. Only for tasks requiring real earning, never for invite-friend or login tasks.';

-- ============================================================================
-- 7. PAYMENT FUNCTION (atomic: validate, check limits, call wallet_apply)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pay_task_referral_reward(
  p_signup_id uuid,
  p_task_type text,
  p_completion_type text,
  p_completion_reference_id text,
  p_completion_amount_usd numeric,
  p_completion_country text,
  p_completion_vpn_status text
) RETURNS jsonb AS $$
DECLARE
  v_signup public.task_referral_signups;
  v_config public.task_referral_config;
  v_referrer_id uuid;
  v_friend_id uuid;
  v_reward_usd numeric;
  v_eligible boolean := true;
  v_rejection_reason text := '';
  v_completion_id uuid;
  v_wallet_result jsonb;
  v_daily_count int;
  v_weekly_count int;
  v_monthly_count int;
  v_existing_completion uuid;
BEGIN
  SET search_path = '';
  
  -- Fetch and lock the signup record
  SELECT * INTO v_signup
  FROM public.task_referral_signups
  WHERE id = p_signup_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'Signup not found');
  END IF;

  -- Check if already paid (look for existing completion)
  SELECT id INTO v_existing_completion
  FROM public.task_referral_completions
  WHERE signup_id = p_signup_id
  LIMIT 1;
  
  IF v_existing_completion IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'Already paid');
  END IF;

  IF v_signup.status = 'rejected' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Signup rejected');
  END IF;

  v_referrer_id := v_signup.referrer_id;
  v_friend_id := v_signup.friend_id;

  -- Fetch and lock config for limit checks
  SELECT * INTO v_config
  FROM public.task_referral_config
  WHERE task_type = p_task_type
  FOR UPDATE;

  IF NOT FOUND OR NOT v_config.enabled THEN
    RETURN jsonb_build_object('success', false, 'message', 'Task type not enabled');
  END IF;

  v_reward_usd := v_config.reward_usd;

  -- Check country eligibility for tier1
  IF p_task_type = 'tier1' THEN
    IF p_completion_country NOT IN ('US', 'CA', 'GB', 'AU', 'NZ', 'IE', 'DE', 'FR', 'NL', 'BE', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI') THEN
      v_eligible := false;
      v_rejection_reason := 'Country not eligible for tier1';
    END IF;
  END IF;

  -- Check VPN status
  IF p_completion_vpn_status = 'detected' THEN
    v_eligible := false;
    v_rejection_reason := 'VPN detected at completion';
  END IF;

  -- Check daily limit
  IF v_config.daily_limit IS NOT NULL THEN
    SELECT COUNT(*) INTO v_daily_count
    FROM public.task_referral_completions
    WHERE task_type = p_task_type
      AND created_at >= CURRENT_DATE;
    
    IF v_daily_count >= v_config.daily_limit THEN
      v_eligible := false;
      v_rejection_reason := 'Daily limit reached';
    END IF;
  END IF;

  -- Check weekly limit
  IF v_config.weekly_limit IS NOT NULL THEN
    SELECT COUNT(*) INTO v_weekly_count
    FROM public.task_referral_completions
    WHERE task_type = p_task_type
      AND created_at >= date_trunc('week', CURRENT_DATE);
    
    IF v_weekly_count >= v_config.weekly_limit THEN
      v_eligible := false;
      v_rejection_reason := 'Weekly limit reached';
    END IF;
  END IF;

  -- Check monthly limit
  IF v_config.monthly_limit IS NOT NULL THEN
    SELECT COUNT(*) INTO v_monthly_count
    FROM public.task_referral_completions
    WHERE task_type = p_task_type
      AND created_at >= date_trunc('month', CURRENT_DATE);
    
    IF v_monthly_count >= v_config.monthly_limit THEN
      v_eligible := false;
      v_rejection_reason := 'Monthly limit reached';
    END IF;
  END IF;

  -- If not eligible, reject the signup
  IF NOT v_eligible THEN
    UPDATE public.task_referral_signups
    SET status = 'rejected',
        updated_at = now()
    WHERE id = p_signup_id;

    RETURN jsonb_build_object('success', false, 'message', v_rejection_reason);
  END IF;

  -- Credit the referrer's wallet using correct signature
  -- Use signup_id as reference_id for idempotency
  v_wallet_result := public.wallet_apply(
    p_user_id := v_referrer_id,
    p_amount := v_reward_usd,
    p_source := 'task_referral',
    p_kind := 'earned',
    p_description := 'Task Referral: ' || p_task_type,
    p_reference_id := p_signup_id::text,
    p_lifetime_earned_delta := NULL,
    p_allow_negative := false
  );

  -- Check if this was a duplicate (already processed)
  IF (v_wallet_result->>'duplicate')::boolean = true THEN
    RETURN jsonb_build_object('success', false, 'message', 'Already processed (duplicate)');
  END IF;

  -- Create completion record
  INSERT INTO public.task_referral_completions (
    signup_id,
    task_type,
    completion_type,
    completion_reference_id,
    completion_amount_usd,
    completion_country,
    completion_vpn_status,
    reward_paid_usd
  ) VALUES (
    p_signup_id,
    p_task_type,
    p_completion_type,
    p_completion_reference_id,
    p_completion_amount_usd,
    p_completion_country,
    p_completion_vpn_status,
    v_reward_usd
  ) RETURNING id INTO v_completion_id;

  -- Update signup status
  UPDATE public.task_referral_signups
  SET status = 'completed',
      updated_at = now()
  WHERE id = p_signup_id;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'Reward paid successfully',
    'reward_paid', v_reward_usd,
    'completion_id', v_completion_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Revoke execute from public roles, grant only to service_role
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM anon;
REVOKE EXECUTE ON FUNCTION public.pay_task_referral_reward FROM authenticated;
GRANT EXECUTE ON FUNCTION public.pay_task_referral_reward TO service_role;

COMMENT ON FUNCTION public.pay_task_referral_reward IS 'Atomic payment function for task referrals. Validates eligibility, enforces limits, calls wallet_apply with signup_id as reference_id. Returns duplicate flag if already processed. Only callable by service_role.';
