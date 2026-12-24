-- ============================================================================
-- Network quest: configurable max completions per provider (quests.max_per_network)
--
-- Today quest_network_completions_network_uniq (session_id, provider_id) WHERE kind='network'
-- lets each provider count once per session. Add provider_seq so a provider can count up to N
-- times: unique (session_id, provider_id, provider_seq). NULL/1 max = current behaviour.
--
-- Safe ordering: the new index is created BEFORE the old one is dropped. provider_seq defaults to 1,
-- so an old app version still inserting without provider_seq keeps "once per provider" semantics.
-- step_uniq and conversion_uniq are untouched. Apply BEFORE deploying the app change.
-- ============================================================================

-- Existing rows get 1 (constant default is a metadata-only change on PG 11+).
ALTER TABLE public.quest_network_completions
  ADD COLUMN IF NOT EXISTS provider_seq integer NOT NULL DEFAULT 1;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'quest_network_completions_provider_seq_check'
  ) THEN
    ALTER TABLE public.quest_network_completions
      ADD CONSTRAINT quest_network_completions_provider_seq_check CHECK (provider_seq >= 1);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS quest_network_completions_provider_seq_uniq
  ON public.quest_network_completions (session_id, provider_id, provider_seq)
  WHERE kind = 'network';

DROP INDEX IF EXISTS public.quest_network_completions_network_uniq;

COMMENT ON COLUMN public.quest_network_completions.provider_seq IS
  '1-based count of this provider''s completions in the session (network quests). Bounded by quests.max_per_network.';
COMMENT ON COLUMN public.quests.max_per_network IS
  'Feed quests: max campaigns per provider. Network quests: max completions per provider per session (NULL or 1 = each provider counts once).';
