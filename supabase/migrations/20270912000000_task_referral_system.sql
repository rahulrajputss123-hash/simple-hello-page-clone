-- ============================================================================
-- TASK REFERRAL SYSTEM
-- ============================================================================
-- Two separate referral tasks (Tier 1, All Countries) in Task section
-- Completely independent from existing ?ref= referral system
-- Payment on first qualifying completion (offer tasks, surveys, microtasks, quests)

-- ============================================================================
-- 1. CONFIGURATION TABLE (admin-managed, two rows: tier1 and all_countries)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_type text NOT NULL UNIQUE CHECK (task_type IN ('tier1', 'all_countries')),
  
  -- Display
  title text NOT NULL,
  description text NOT NULL,
  
  -- Eligibility
  is_active boolean NOT NULL DEFAULT false,
  tier1_countries text[] NOT NULL DEFAULT '{}',
  enable_vpn_check boolean NOT NULL DEFAULT true,
  
  -- Qualifying completion types (admin toggles)
  allow_offer_tasks boolean NOT NULL DEFAULT true,
  allow_survey_tasks boolean NOT NULL DEFAULT true,
  allow_microtasks boolean NOT NULL DEFAULT true,
  allow_quests boolean NOT NULL DEFAULT true,
  allow_special_tasks boolean NOT NULL DEFAULT false,
  min_friend_earning_usd numeric(10,2) NOT NULL DEFAULT 0,
  
  -- Rewards & Limits
  reward_per_friend numeric(10,2) NOT NULL CHECK (reward_per_friend > 0),
  hold_days integer NOT NULL DEFAULT 0,
  max_friends_per_user integer, -- NULL = unlimited
  max_friends_per_day integer, -- NULL = unlimited
  total_budget_usd numeric(10,2), -- NULL = unlimited
  budget_used_usd numeric(10,2) NOT NULL DEFAULT 0,
  
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.task_referral_config TO authenticated;
GRANT ALL ON public.task_referral_config TO service_role;
ALTER TABLE public.task_referral_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_config public read" ON public.task_referral_config
  FOR SELECT TO authenticated USING (true);

CREATE POLICY "task_referral_config admin all" ON public.task_referral_config
  FOR ALL TO authenticated 
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Insert default configs (disabled until admin activates)
INSERT INTO public.task_referral_config (task_type, title, description, tier1_countries, reward_per_friend, is_active)
VALUES 
  (
    'tier1',
    'Tier 1 Referral',
    'Earn when friends from Tier 1 countries complete their first task. Higher reward for premium countries.',
    ARRAY['US', 'CA', 'GB', 'AU', 'NZ', 'IE', 'DE', 'FR', 'NL', 'BE', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI'],
    1.50,
    false
  ),
  (
    'all_countries',
    'All Countries Referral',
    'Earn when friends from any country complete their first task. Available worldwide.',
    ARRAY[]::text[],
    0.50,
    false
  )
ON CONFLICT (task_type) DO NOTHING;

-- ============================================================================
-- 2. FRIEND SIGNUPS TABLE (tracks who signed up via ?tref= links)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  
  -- Which task (determines code format: TR1 for tier1, TRA for all_countries)
  task_type text NOT NULL CHECK (task_type IN ('tier1', 'all_countries')),
  referral_code text NOT NULL, -- The ?tref=CODE used
  
  -- Signup data (locked at signup, never changes)
  signup_country text NOT NULL, -- From detectCountryFromRequest()
  signup_device_id text NOT NULL,
  signup_ip inet NOT NULL,
  
  -- VPN/Proxy check status
  vpn_check_status text NOT NULL DEFAULT 'pending' 
    CHECK (vpn_check_status IN ('pending', 'clean', 'vpn_detected', 'check_failed')),
  vpn_check_at timestamptz,
  vpn_check_response jsonb,
  vpn_retry_count integer NOT NULL DEFAULT 0,
  
  -- Eligibility flags
  is_eligible boolean NOT NULL, -- Computed at signup
  rejection_reason text,
  
  created_at timestamptz NOT NULL DEFAULT now(),
  
  UNIQUE (friend_id), -- Friend can only be referred once via task referral
  UNIQUE (referrer_id, friend_id) -- Redundant but explicit
);

GRANT SELECT ON public.task_referral_signups TO authenticated;
GRANT ALL ON public.task_referral_signups TO service_role;
ALTER TABLE public.task_referral_signups ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_signups own referrer" ON public.task_referral_signups
  FOR SELECT TO authenticated 
  USING (referrer_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_signups admin all" ON public.task_referral_signups
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_task_referral_signups_referrer 
  ON public.task_referral_signups(referrer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_signups_friend 
  ON public.task_referral_signups(friend_id);
CREATE INDEX IF NOT EXISTS idx_task_referral_signups_vpn_pending 
  ON public.task_referral_signups(id, vpn_check_status) 
  WHERE vpn_check_status IN ('pending', 'check_failed');

-- ============================================================================
-- 3. COMPLETIONS TABLE (payment records, one per friend per task)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signup_id uuid NOT NULL REFERENCES public.task_referral_signups(id) ON DELETE CASCADE,
  task_type text NOT NULL CHECK (task_type IN ('tier1', 'all_countries')),
  referrer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  
  -- Qualifying completion details
  completion_type text NOT NULL, -- 'offer_task', 'survey_task', 'microtask', 'quest', 'special_task'
  completion_reference_id uuid NOT NULL, -- ID of the completion record
  completion_amount_usd numeric(10,2) NOT NULL,
  completion_country text NOT NULL,
  completion_vpn_status text NOT NULL,
  
  -- Payment details
  reward_amount numeric(10,2) NOT NULL,
  wallet_transaction_id uuid, -- From wallet_apply
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'reversed')),
  reversed_at timestamptz,
  reversal_reason text,
  
  created_at timestamptz NOT NULL DEFAULT now(),
  
  UNIQUE (friend_id, task_type) -- One payment per friend per task type
);

GRANT SELECT ON public.task_referral_completions TO authenticated;
GRANT ALL ON public.task_referral_completions TO service_role;
ALTER TABLE public.task_referral_completions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_completions own referrer" ON public.task_referral_completions
  FOR SELECT TO authenticated
  USING (referrer_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_completions admin all" ON public.task_referral_completions
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_task_referral_completions_referrer 
  ON public.task_referral_completions(referrer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_completions_friend 
  ON public.task_referral_completions(friend_id, task_type);
CREATE INDEX IF NOT EXISTS idx_task_referral_completions_status 
  ON public.task_referral_completions(task_type, status);

-- ============================================================================
-- 4. AUDIT LOG (admin actions)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.task_referral_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid REFERENCES public.profiles(id),
  action text NOT NULL, -- 'config_update', 'approve', 'reject', 'reverse'
  target_type text NOT NULL, -- 'config', 'signup', 'completion'
  target_id uuid,
  reason text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.task_referral_audit TO authenticated;
GRANT ALL ON public.task_referral_audit TO service_role;
ALTER TABLE public.task_referral_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY "task_referral_audit admin read" ON public.task_referral_audit
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "task_referral_audit service write" ON public.task_referral_audit
  FOR INSERT TO service_role
  WITH CHECK (true);

CREATE INDEX IF NOT EXISTS idx_task_referral_audit_admin 
  ON public.task_referral_audit(admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_referral_audit_target 
  ON public.task_referral_audit(target_type, target_id);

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
-- 7. PAYMENT FUNCTION (atomic: check limits, claim friend, call wallet_apply)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.pay_task_referral_reward(
  p_signup_id uuid,
  p_task_type text,
  p_completion_type text,
  p_completion_reference_id uuid,
  p_completion_amount_usd numeric,
  p_completion_country text,
  p_completion_vpn_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_signup task_referral_signups%ROWTYPE;
  v_config task_referral_config%ROWTYPE;
  v_referrer_count integer;
  v_daily_count integer;
  v_idempotency_key text;
  v_wallet_result jsonb;
  v_completion_id uuid;
BEGIN
  -- 1. Get signup record
  SELECT * INTO v_signup FROM task_referral_signups WHERE id = p_signup_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'signup_not_found');
  END IF;
  
  -- 2. Check if already paid (unique constraint will also prevent this)
  IF EXISTS(
    SELECT 1 FROM task_referral_completions 
    WHERE friend_id = v_signup.friend_id AND task_type = p_task_type
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_paid');
  END IF;
  
  -- 3. Get config
  SELECT * INTO v_config FROM task_referral_config WHERE task_type = p_task_type;
  IF NOT FOUND OR NOT v_config.is_active THEN
    RETURN jsonb_build_object('success', false, 'error', 'task_not_active');
  END IF;
  
  -- 4. Check eligibility
  IF NOT v_signup.is_eligible THEN
    RETURN jsonb_build_object('success', false, 'error', 'friend_not_eligible', 'reason', v_signup.rejection_reason);
  END IF;
  
  -- 5. Check VPN status
  IF v_config.enable_vpn_check THEN
    IF v_signup.vpn_check_status = 'pending' OR v_signup.vpn_check_status = 'check_failed' THEN
      RETURN jsonb_build_object('success', false, 'error', 'vpn_check_pending');
    END IF;
    IF v_signup.vpn_check_status = 'vpn_detected' THEN
      RETURN jsonb_build_object('success', false, 'error', 'vpn_detected');
    END IF;
    -- Completion VPN check
    IF p_completion_vpn_status = 'vpn_detected' THEN
      RETURN jsonb_build_object('success', false, 'error', 'completion_vpn_detected');
    END IF;
  END IF;
  
  -- 6. Check min earning
  IF p_completion_amount_usd < v_config.min_friend_earning_usd THEN
    RETURN jsonb_build_object('success', false, 'error', 'below_min_earning');
  END IF;
  
  -- 7. Check per-user limit
  IF v_config.max_friends_per_user IS NOT NULL THEN
    SELECT COUNT(*) INTO v_referrer_count
    FROM task_referral_completions
    WHERE referrer_id = v_signup.referrer_id 
      AND task_type = p_task_type
      AND status = 'paid';
    
    IF v_referrer_count >= v_config.max_friends_per_user THEN
      RETURN jsonb_build_object('success', false, 'error', 'user_limit_reached');
    END IF;
  END IF;
  
  -- 8. Check daily limit
  IF v_config.max_friends_per_day IS NOT NULL THEN
    SELECT COUNT(*) INTO v_daily_count
    FROM task_referral_completions
    WHERE referrer_id = v_signup.referrer_id
      AND task_type = p_task_type
      AND created_at >= now() - interval '1 day'
      AND status = 'paid';
    
    IF v_daily_count >= v_config.max_friends_per_day THEN
      RETURN jsonb_build_object('success', false, 'error', 'daily_limit_reached');
    END IF;
  END IF;
  
  -- 9. Check budget
  IF v_config.total_budget_usd IS NOT NULL THEN
    IF v_config.budget_used_usd + v_config.reward_per_friend > v_config.total_budget_usd THEN
      RETURN jsonb_build_object('success', false, 'error', 'budget_exhausted');
    END IF;
  END IF;
  
  -- 10. Call wallet_apply with idempotency key
  v_idempotency_key := 'task_ref_' || p_signup_id::text || '_' || p_task_type;
  
  BEGIN
    v_wallet_result := public.wallet_apply(
      p_user_id => v_signup.referrer_id,
      p_source => 'task_referral',
      p_description => 'Task Referral: ' || initcap(replace(p_task_type, '_', ' ')) || ' - Friend completed ' || p_completion_type,
      p_amount => v_config.reward_per_friend,
      p_kind => 'earned',
      p_lifetime_earned_delta => v_config.reward_per_friend,
      p_idempotency_key => v_idempotency_key
    );
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'wallet_credit_failed', 'detail', SQLERRM);
  END;
  
  IF NOT (v_wallet_result->>'success')::boolean THEN
    RETURN jsonb_build_object('success', false, 'error', 'wallet_credit_failed');
  END IF;
  
  -- 11. Record completion
  INSERT INTO task_referral_completions (
    signup_id,
    task_type,
    referrer_id,
    friend_id,
    completion_type,
    completion_reference_id,
    completion_amount_usd,
    completion_country,
    completion_vpn_status,
    reward_amount,
    wallet_transaction_id,
    status
  ) VALUES (
    p_signup_id,
    p_task_type,
    v_signup.referrer_id,
    v_signup.friend_id,
    p_completion_type,
    p_completion_reference_id,
    p_completion_amount_usd,
    p_completion_country,
    p_completion_vpn_status,
    v_config.reward_per_friend,
    (v_wallet_result->>'transaction_id')::uuid,
    'paid'
  )
  RETURNING id INTO v_completion_id;
  
  -- 12. Update budget used
  UPDATE task_referral_config
  SET budget_used_usd = budget_used_usd + v_config.reward_per_friend
  WHERE task_type = p_task_type;
  
  RETURN jsonb_build_object(
    'success', true,
    'completion_id', v_completion_id,
    'transaction_id', v_wallet_result->>'transaction_id',
    'amount', v_config.reward_per_friend
  );
END;
$$;

COMMENT ON FUNCTION public.pay_task_referral_reward IS
  'Atomic payment for task referral: checks limits/budget, claims friend (unique constraint), credits referrer wallet';

-- ============================================================================
-- 8. TRIGGERS
-- ============================================================================
CREATE TRIGGER trigger_update_task_referral_config_updated_at
  BEFORE UPDATE ON public.task_referral_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
