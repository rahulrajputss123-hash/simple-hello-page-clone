CREATE TABLE IF NOT EXISTS public.offer_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES public.offers(id) ON DELETE CASCADE,
  title_override text,
  reward_amount numeric NOT NULL CHECK (reward_amount > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id)
);

CREATE INDEX IF NOT EXISTS idx_offer_tasks_offer_id_active
  ON public.offer_tasks (offer_id) WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.offer_task_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_task_id uuid NOT NULL REFERENCES public.offer_tasks(id) ON DELETE CASCADE,
  offer_id uuid NOT NULL REFERENCES public.offers(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  offer_claim_id uuid NOT NULL REFERENCES public.offer_claims(id) ON DELETE CASCADE,
  network_payout_usd numeric NOT NULL,
  reward_amount numeric NOT NULL,
  provider_slug text NOT NULL,
  external_lead_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, offer_id)
);

CREATE INDEX IF NOT EXISTS idx_offer_task_completions_task_id
  ON public.offer_task_completions (offer_task_id);
CREATE INDEX IF NOT EXISTS idx_offer_task_completions_created_at
  ON public.offer_task_completions (created_at DESC);

ALTER TABLE public.offer_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offer_task_completions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "offer_tasks admin all" ON public.offer_tasks;
CREATE POLICY "offer_tasks admin all" ON public.offer_tasks
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "offer_tasks read active" ON public.offer_tasks;
CREATE POLICY "offer_tasks read active" ON public.offer_tasks
  FOR SELECT TO authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "offer_task_completions admin all" ON public.offer_task_completions;
CREATE POLICY "offer_task_completions admin all" ON public.offer_task_completions
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS trigger_update_offer_tasks_updated_at ON public.offer_tasks;
CREATE TRIGGER trigger_update_offer_tasks_updated_at
  BEFORE UPDATE ON public.offer_tasks
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
