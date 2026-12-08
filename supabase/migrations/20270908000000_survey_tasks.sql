-- Survey Tasks: Auto-approved survey microtasks that use quest network token machinery
-- Users complete surveys from CPX/TheoremReach and get a fixed reward (not the survey payout)

-- 1. Create survey_tasks table (admin-managed)
CREATE TABLE IF NOT EXISTS public.survey_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  network text NOT NULL CHECK (network IN ('cpx', 'theoremreach')),
  reward_amount numeric(10,2) NOT NULL CHECK (reward_amount > 0),
  is_active boolean NOT NULL DEFAULT true,
  daily_limit integer NOT NULL DEFAULT 0 CHECK (daily_limit >= 0), -- 0 = unlimited
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.survey_tasks IS
  'Survey tasks shown as microtasks. Users complete surveys and get a fixed reward (not the survey payout).';
COMMENT ON COLUMN public.survey_tasks.network IS
  'Survey provider: "cpx" (CPX Research) or "theoremreach" (TheoremReach).';
COMMENT ON COLUMN public.survey_tasks.reward_amount IS
  'Fixed reward paid to user on completion (ignores actual survey payout).';
COMMENT ON COLUMN public.survey_tasks.daily_limit IS
  'Maximum completions per user per day. 0 = unlimited.';

-- 2. Create survey_task_completions table (tracks user completions)
-- ADMIN ONLY: Never readable by normal users (holds provider_revenue_usd)
CREATE TABLE IF NOT EXISTS public.survey_task_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  survey_task_id uuid NOT NULL REFERENCES public.survey_tasks(id) ON DELETE CASCADE,
  network text NOT NULL, -- 'cpx' or 'theoremreach' (for unique constraint)
  token text NOT NULL, -- quest_network_tokens.token (for reference)
  provider_transaction_id text NOT NULL, -- From postback
  provider_revenue_usd numeric(10,6) NOT NULL, -- Actual survey payout from provider (ADMIN ONLY)
  reward_paid numeric(10,2) NOT NULL, -- Fixed reward credited to user
  wallet_transaction_id uuid, -- Link to wallet_transactions
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'reversed')),
  completed_at timestamptz,
  reversed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.survey_task_completions IS
  'User completions of survey tasks. Tracks provider revenue vs reward paid. ADMIN ONLY - never expose to users.';
COMMENT ON COLUMN public.survey_task_completions.provider_revenue_usd IS
  'Actual survey payout from CPX/TheoremReach (what provider paid us). ADMIN ONLY.';
COMMENT ON COLUMN public.survey_task_completions.reward_paid IS
  'Fixed reward amount credited to user wallet.';
COMMENT ON COLUMN public.survey_task_completions.network IS
  'Network slug for unique constraint (cpx or theoremreach).';

-- Indexes
CREATE INDEX IF NOT EXISTS survey_task_completions_user_idx
  ON public.survey_task_completions (user_id);

CREATE INDEX IF NOT EXISTS survey_task_completions_task_idx
  ON public.survey_task_completions (survey_task_id);

CREATE INDEX IF NOT EXISTS survey_task_completions_created_idx
  ON public.survey_task_completions (created_at DESC);

CREATE INDEX IF NOT EXISTS survey_task_completions_user_task_created_idx
  ON public.survey_task_completions (user_id, survey_task_id, created_at DESC);

-- Unique constraint: one completion per network + provider transaction
-- (CPX and TheoremReach may reuse transaction IDs across networks)
CREATE UNIQUE INDEX IF NOT EXISTS survey_task_completions_network_txn_uniq
  ON public.survey_task_completions (network, provider_transaction_id);

-- RLS policies
ALTER TABLE public.survey_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.survey_task_completions ENABLE ROW LEVEL SECURITY;

-- survey_tasks: authenticated users can read active tasks, admins can write
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'survey_tasks' AND policyname = 'survey tasks readable by authenticated') THEN
    CREATE POLICY "survey tasks readable by authenticated" ON public.survey_tasks
      FOR SELECT TO authenticated
      USING (is_active = true);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'survey_tasks' AND policyname = 'survey tasks admin write') THEN
    CREATE POLICY "survey tasks admin write" ON public.survey_tasks
      FOR ALL TO authenticated
      USING (public.has_role(auth.uid(), 'admin'))
      WITH CHECK (public.has_role(auth.uid(), 'admin'));
  END IF;
END $$;

-- survey_task_completions: ADMIN ONLY (never readable by normal users)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'survey_task_completions' AND policyname = 'survey task completions admin only') THEN
    CREATE POLICY "survey task completions admin only" ON public.survey_task_completions
      FOR ALL TO authenticated
      USING (public.has_role(auth.uid(), 'admin'))
      WITH CHECK (public.has_role(auth.uid(), 'admin'));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'survey_task_completions' AND policyname = 'survey task completions service role') THEN
    CREATE POLICY "survey task completions service role" ON public.survey_task_completions
      FOR ALL TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- Grants
GRANT SELECT ON public.survey_tasks TO authenticated;
GRANT ALL ON public.survey_tasks TO service_role;

-- survey_task_completions: NO GRANT to authenticated (admin only via RLS)
GRANT ALL ON public.survey_task_completions TO service_role;

-- Trigger for updated_at
CREATE TRIGGER survey_tasks_updated_at
  BEFORE UPDATE ON public.survey_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
