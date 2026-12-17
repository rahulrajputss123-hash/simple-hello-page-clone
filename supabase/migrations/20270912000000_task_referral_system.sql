-- Task Referral System (replaces every earlier draft of this migration)
-- All eligibility and payment logic lives here. Completion triggers pay automatically.

CREATE TABLE public.task_referral_config (
  task_type text PRIMARY KEY CHECK (task_type IN ('tier1','all_countries')),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT false,
  reward_usd numeric(10,2) NOT NULL CHECK (reward_usd > 0),
  eligible_countries text[] NOT NULL DEFAULT '{}',
  require_vpn_check boolean NOT NULL DEFAULT true,
  allowed_types text[] NOT NULL DEFAULT ARRAY['offer_task','survey_task','microtask','quest','special_task'],
  min_friend_earning_usd numeric(10,2) NOT NULL DEFAULT 0,
  max_friends_per_user integer CHECK (max_friends_per_user > 0),
  max_friends_per_day integer CHECK (max_friends_per_day > 0),
  total_budget_usd numeric(12,2) CHECK (total_budget_usd > 0),
  budget_used_usd numeric(12,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.task_referral_config (task_type, title, reward_usd, eligible_countries) VALUES
  ('tier1', 'Tier 1 Referral', 1.50, ARRAY['US','CA','GB','AU','NZ','IE','DE','FR','NL','BE','AT','CH','SE','NO','DK','FI']),
  ('all_countries', 'All Countries Referral', 0.50, '{}');

CREATE TABLE public.task_referral_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_type text NOT NULL REFERENCES public.task_referral_config(task_type),
  referral_code text NOT NULL,
  signup_country text,
  signup_device_id text,
  signup_ip text,
  vpn_status text NOT NULL DEFAULT 'pending' CHECK (vpn_status IN ('clean','detected','pending','check_failed')),
  status text NOT NULL DEFAULT 'joined' CHECK (status IN ('joined','qualified','paid','rejected','reversed','reversal_due')),
  status_reason text,
  completion_type text,
  completion_reference_id uuid,
  completion_amount_usd numeric(12,4),
  reward_paid_usd numeric(10,2),
  wallet_transaction_id uuid,
  qualified_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referrer_id <> friend_id)
);
CREATE INDEX idx_trs_referrer ON public.task_referral_signups (referrer_id, task_type, status);
CREATE INDEX idx_trs_waiting ON public.task_referral_signups (created_at) WHERE status = 'qualified';

CREATE TABLE public.task_referral_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL,
  action text NOT NULL,
  signup_id uuid REFERENCES public.task_referral_signups(id) ON DELETE SET NULL,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.task_referral_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_referral_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_referral_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.task_referral_config, public.task_referral_signups, public.task_referral_audit FROM anon, authenticated;
GRANT SELECT ON public.task_referral_config TO authenticated;
GRANT ALL ON public.task_referral_config, public.task_referral_signups, public.task_referral_audit TO service_role;
CREATE POLICY "trc read enabled or admin" ON public.task_referral_config FOR SELECT TO authenticated
  USING (enabled OR public.has_role(auth.uid(), 'admin'));

ALTER TABLE public.offer_tasks ADD COLUMN IF NOT EXISTS counts_for_referral boolean;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS counts_for_referral boolean NOT NULL DEFAULT false;

-- Game / multi-step offer tasks do not count unless the admin overrides
CREATE FUNCTION public.task_referral_offer_task_counts(p_offer_task_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(t.counts_for_referral,
    NOT (
      COALESCE(o.category, '') ILIKE 'game%'
      OR COALESCE(CASE WHEN jsonb_typeof(o.raw_payload->'events') = 'array' THEN jsonb_array_length(o.raw_payload->'events') END, 0) > 1
      OR COALESCE(CASE WHEN jsonb_typeof(o.raw_payload->'conversionEvents') = 'array' THEN jsonb_array_length(o.raw_payload->'conversionEvents') END, 0) > 1
      OR concat_ws(' ', t.title_override, t.description, o.title, o.description, o.requirements) ~* '\m(level|lvl|stage|chapter|town ?hall)\M'
    ))
  FROM public.offer_tasks t LEFT JOIN public.offers o ON o.id = t.offer_id
  WHERE t.id = p_offer_task_id
$$;

-- Pays a qualified signup if every rule passes. Safe to call repeatedly.
CREATE FUNCTION public.pay_task_referral_reward(p_signup_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.task_referral_signups;
  c public.task_referral_config;
  w jsonb;
  v_reason text;
BEGIN
  SELECT * INTO s FROM public.task_referral_signups WHERE id = p_signup_id FOR UPDATE;
  IF NOT FOUND OR s.status <> 'qualified' THEN RETURN 'not_payable'; END IF;
  SELECT * INTO c FROM public.task_referral_config WHERE task_type = s.task_type FOR UPDATE;

  IF NOT c.enabled THEN v_reason := 'Task is turned off';
  ELSIF c.require_vpn_check AND s.vpn_status <> 'clean' THEN v_reason := 'Waiting for VPN check';
  ELSIF EXISTS (SELECT 1 FROM public.profiles WHERE id IN (s.referrer_id, s.friend_id) AND is_flagged) THEN v_reason := 'Account flagged';
  ELSIF c.max_friends_per_user IS NOT NULL AND (SELECT count(*) FROM public.task_referral_signups
      WHERE referrer_id = s.referrer_id AND task_type = s.task_type AND status = 'paid') >= c.max_friends_per_user THEN v_reason := 'Referral limit reached';
  ELSIF c.max_friends_per_day IS NOT NULL AND (SELECT count(*) FROM public.task_referral_signups
      WHERE referrer_id = s.referrer_id AND task_type = s.task_type AND status = 'paid' AND paid_at >= CURRENT_DATE) >= c.max_friends_per_day THEN v_reason := 'Daily limit reached';
  ELSIF c.total_budget_usd IS NOT NULL AND c.budget_used_usd + c.reward_usd > c.total_budget_usd THEN v_reason := 'Budget used up';
  END IF;

  IF v_reason IS NOT NULL THEN
    UPDATE public.task_referral_signups SET status_reason = v_reason WHERE id = s.id;
    RETURN v_reason;
  END IF;

  w := public.wallet_apply(s.referrer_id, c.reward_usd, 'task_referral', 'earned', c.title, s.id);
  UPDATE public.task_referral_signups SET status = 'paid', status_reason = NULL, reward_paid_usd = c.reward_usd,
    wallet_transaction_id = (w->>'transaction_id')::uuid, paid_at = now() WHERE id = s.id;
  IF NOT (w->>'duplicate')::boolean THEN
    UPDATE public.task_referral_config SET budget_used_usd = budget_used_usd + c.reward_usd WHERE task_type = c.task_type;
  END IF;
  RETURN 'paid';
END $$;

-- Records the friend's first valid completion, then tries to pay
CREATE FUNCTION public.qualify_task_referral(p_friend_id uuid, p_type text, p_reference uuid, p_amount numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE public.task_referral_signups s
     SET status = 'qualified', completion_type = p_type, completion_reference_id = p_reference,
         completion_amount_usd = p_amount, qualified_at = now()
    FROM public.task_referral_config c
   WHERE s.friend_id = p_friend_id AND s.status = 'joined' AND c.task_type = s.task_type AND c.enabled
     AND p_type = ANY (c.allowed_types) AND COALESCE(p_amount, 0) >= c.min_friend_earning_usd
  RETURNING s.id INTO v_id;
  IF v_id IS NOT NULL THEN
    BEGIN
      PERFORM public.pay_task_referral_reward(v_id);
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.task_referral_signups SET status_reason = 'Payment error: ' || SQLERRM WHERE id = v_id;
    END;
  END IF;
END $$;

-- Takes the reward back once if the qualifying completion is reversed
CREATE FUNCTION public.reverse_task_referral(p_signup_id uuid, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.task_referral_signups;
BEGIN
  SELECT * INTO s FROM public.task_referral_signups WHERE id = p_signup_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF s.status IN ('joined','qualified') THEN
    UPDATE public.task_referral_signups SET status = 'rejected', status_reason = p_reason WHERE id = s.id;
    RETURN 'rejected';
  END IF;
  IF s.status NOT IN ('paid','reversal_due') THEN RETURN 'not_reversible'; END IF;
  BEGIN
    PERFORM public.wallet_apply(s.referrer_id, -s.reward_paid_usd, 'task_referral', 'reversal', p_reason, s.id, -s.reward_paid_usd, true);
    UPDATE public.task_referral_signups SET status = 'reversed', status_reason = p_reason WHERE id = s.id;
    UPDATE public.task_referral_config SET budget_used_usd = GREATEST(0, budget_used_usd - s.reward_paid_usd) WHERE task_type = s.task_type;
    RETURN 'reversed';
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.task_referral_signups SET status = 'reversal_due', status_reason = p_reason || ' (' || SQLERRM || ')' WHERE id = s.id;
    RETURN 'reversal_due';
  END;
END $$;

-- Called by the server right after a new profile is created from a ?tref= link
CREATE FUNCTION public.register_task_referral(p_friend_id uuid, p_code text, p_country text, p_ip text, p_device_id text, p_vpn_status text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_type text;
  v_referrer uuid;
  v_country text := upper(NULLIF(btrim(p_country), ''));
  c public.task_referral_config;
BEGIN
  v_type := CASE split_part(v_code, '-', 1) WHEN 'T1' THEN 'tier1' WHEN 'AC' THEN 'all_countries' END;
  IF v_type IS NULL THEN RETURN 'bad_code'; END IF;
  SELECT * INTO c FROM public.task_referral_config WHERE task_type = v_type;
  IF NOT c.enabled THEN RETURN 'disabled'; END IF;
  SELECT id INTO v_referrer FROM public.profiles WHERE upper(referral_code) = substr(v_code, 4) AND NOT COALESCE(is_flagged, false);
  IF v_referrer IS NULL THEN RETURN 'referrer_not_found'; END IF;
  IF v_referrer = p_friend_id THEN RETURN 'self_referral'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_friend_id AND created_at > now() - interval '1 day' AND NOT COALESCE(is_flagged, false)) THEN RETURN 'not_new_user'; END IF;
  IF EXISTS (SELECT 1 FROM public.referrals WHERE referred_id = p_friend_id) THEN RETURN 'in_normal_referral'; END IF;
  IF COALESCE(p_device_id, '') IN ('', 'server') OR EXISTS (SELECT 1 FROM public.profiles WHERE device_id = p_device_id AND id <> p_friend_id) THEN RETURN 'device_rejected'; END IF;
  IF v_type = 'tier1' AND (v_country IS NULL OR NOT v_country = ANY (c.eligible_countries)) THEN RETURN 'country_not_eligible'; END IF;

  INSERT INTO public.task_referral_signups (referrer_id, friend_id, task_type, referral_code, signup_country, signup_device_id, signup_ip, vpn_status, status, status_reason)
  VALUES (v_referrer, p_friend_id, v_type, v_code, v_country, p_device_id, p_ip, COALESCE(p_vpn_status, 'pending'),
    CASE WHEN p_vpn_status = 'detected' THEN 'rejected' ELSE 'joined' END,
    CASE WHEN p_vpn_status = 'detected' THEN 'VPN or proxy detected' END)
  ON CONFLICT (friend_id) DO NOTHING;
  RETURN 'registered';
END $$;

-- Stores a VPN recheck result and pays if now eligible
CREATE FUNCTION public.set_task_referral_vpn(p_signup_id uuid, p_vpn_status text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.task_referral_signups SET vpn_status = p_vpn_status,
    status = CASE WHEN p_vpn_status = 'detected' THEN 'rejected' ELSE status END,
    status_reason = CASE WHEN p_vpn_status = 'detected' THEN 'VPN or proxy detected' ELSE status_reason END
  WHERE id = p_signup_id AND status IN ('joined','qualified');
  IF NOT FOUND THEN RETURN 'not_updated'; END IF;
  RETURN public.pay_task_referral_reward(p_signup_id);
END $$;

-- Retries qualified but unpaid rows (limits reset, budget raised, task turned on again)
CREATE FUNCTION public.retry_task_referral_payments(p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id FROM public.task_referral_signups WHERE status = 'qualified' ORDER BY qualified_at LIMIT p_limit LOOP
    BEGIN
      IF public.pay_task_referral_reward(r.id) = 'paid' THEN n := n + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.task_referral_signups SET status_reason = 'Payment error: ' || SQLERRM WHERE id = r.id;
    END;
  END LOOP;
  RETURN n;
END $$;

CREATE FUNCTION public.admin_task_referral_action(p_admin_id uuid, p_signup_id uuid, p_action text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_result text;
BEGIN
  IF NOT public.has_role(p_admin_id, 'admin') THEN RAISE EXCEPTION 'NOT_ADMIN'; END IF;
  IF COALESCE(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF p_action = 'approve' THEN
    v_result := public.set_task_referral_vpn(p_signup_id, 'clean');
  ELSIF p_action IN ('reject','reverse') THEN
    v_result := public.reverse_task_referral(p_signup_id, p_reason);
  ELSE RAISE EXCEPTION 'BAD_ACTION';
  END IF;
  INSERT INTO public.task_referral_audit (admin_id, action, signup_id, details)
  VALUES (p_admin_id, p_action, p_signup_id, jsonb_build_object('reason', p_reason, 'result', v_result));
  RETURN v_result;
END $$;

-- One trigger function for every completion source. It never blocks the original credit.
CREATE FUNCTION public.task_referral_on_completion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  j jsonb := to_jsonb(NEW);
  o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  v_status text := j->>'status';
  v_id uuid := (j->>'id')::uuid;
  v_user uuid := (j->>'user_id')::uuid;
  t public.tasks;
  s uuid;
BEGIN
  BEGIN
    IF v_status IS NOT DISTINCT FROM (o->>'status') THEN RETURN NEW; END IF;

    IF v_status = 'reversed' THEN
      SELECT id INTO s FROM public.task_referral_signups WHERE friend_id = v_user AND completion_reference_id = v_id;
      IF s IS NOT NULL THEN PERFORM public.reverse_task_referral(s, 'Qualifying completion reversed'); END IF;
      RETURN NEW;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.task_referral_signups WHERE friend_id = v_user AND status = 'joined') THEN RETURN NEW; END IF;

    IF TG_TABLE_NAME = 'offer_task_completions' AND v_status = 'completed' THEN
      IF public.task_referral_offer_task_counts((j->>'offer_task_id')::uuid) THEN
        PERFORM public.qualify_task_referral(v_user, 'offer_task', v_id, (j->>'reward_amount')::numeric);
      END IF;
    ELSIF TG_TABLE_NAME = 'survey_task_completions' AND v_status = 'completed' THEN
      PERFORM public.qualify_task_referral(v_user, 'survey_task', v_id, (j->>'reward_paid')::numeric);
    ELSIF TG_TABLE_NAME = 'campaign_submissions' AND v_status IN ('approved','appeal_approved') THEN
      PERFORM public.qualify_task_referral(v_user, 'microtask', v_id, (j->>'reward_amount')::numeric);
    ELSIF TG_TABLE_NAME = 'quest_sessions' AND v_status = 'credited' THEN
      PERFORM public.qualify_task_referral(v_user, 'quest', v_id, (j->>'reward_amount')::numeric);
    ELSIF TG_TABLE_NAME = 'user_tasks' AND v_status = 'completed' THEN
      SELECT * INTO t FROM public.tasks WHERE id = (j->>'task_id')::uuid;
      -- invite and feed-offer based tasks can never count
      IF t.counts_for_referral AND t.task_type NOT LIKE 'referral%' AND t.task_type <> 'offer_completion' THEN
        PERFORM public.qualify_task_referral(v_user, 'special_task', v_id, COALESCE(t.earning_target, t.reward));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'task_referral_on_completion (%): %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_task_referral AFTER INSERT OR UPDATE OF status ON public.offer_task_completions FOR EACH ROW EXECUTE FUNCTION public.task_referral_on_completion();
CREATE TRIGGER trg_task_referral AFTER INSERT OR UPDATE OF status ON public.survey_task_completions FOR EACH ROW EXECUTE FUNCTION public.task_referral_on_completion();
CREATE TRIGGER trg_task_referral AFTER INSERT OR UPDATE OF status ON public.campaign_submissions FOR EACH ROW EXECUTE FUNCTION public.task_referral_on_completion();
CREATE TRIGGER trg_task_referral AFTER INSERT OR UPDATE OF status ON public.quest_sessions FOR EACH ROW EXECUTE FUNCTION public.task_referral_on_completion();
CREATE TRIGGER trg_task_referral AFTER INSERT OR UPDATE OF status ON public.user_tasks FOR EACH ROW EXECUTE FUNCTION public.task_referral_on_completion();

REVOKE ALL ON FUNCTION
  public.task_referral_offer_task_counts(uuid), public.pay_task_referral_reward(uuid),
  public.qualify_task_referral(uuid,text,uuid,numeric), public.reverse_task_referral(uuid,text),
  public.register_task_referral(uuid,text,text,text,text,text), public.set_task_referral_vpn(uuid,text),
  public.retry_task_referral_payments(integer), public.admin_task_referral_action(uuid,uuid,text,text),
  public.task_referral_on_completion()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.task_referral_offer_task_counts(uuid), public.pay_task_referral_reward(uuid),
  public.register_task_referral(uuid,text,text,text,text,text), public.set_task_referral_vpn(uuid,text),
  public.retry_task_referral_payments(integer), public.admin_task_referral_action(uuid,uuid,text,text),
  public.reverse_task_referral(uuid,text)
TO service_role;
