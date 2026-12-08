-- Extend quest_network_tokens to support survey tasks (tokens without quests)

-- 1. Make session_id nullable (required for survey task tokens)
ALTER TABLE public.quest_network_tokens
  ALTER COLUMN session_id DROP NOT NULL;

-- 2. Add optional survey_task_id column
ALTER TABLE public.quest_network_tokens
  ADD COLUMN IF NOT EXISTS survey_task_id uuid REFERENCES public.survey_tasks(id) ON DELETE CASCADE;

COMMENT ON COLUMN public.quest_network_tokens.session_id IS
  'Quest session ID for quest tokens. NULL for survey task tokens. Mutually exclusive with survey_task_id.';
  
COMMENT ON COLUMN public.quest_network_tokens.survey_task_id IS
  'Survey task ID for survey task tokens. NULL for quest tokens. Mutually exclusive with session_id.';

-- 3. Add 'survey_task' to kind enum
DO $$ BEGIN
  -- Check if survey_task is already in the enum
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum 
    WHERE enumlabel = 'survey_task' 
    AND enumtypid = (SELECT oid FROM pg_type WHERE typname = 'quest_network_token_kind')
  ) THEN
    -- Add survey_task to the enum
    ALTER TYPE quest_network_token_kind ADD VALUE 'survey_task';
  END IF;
END $$;

-- 4. Update constraint: token must have EITHER session_id OR survey_task_id (not both, not neither)
DO $$ BEGIN
  -- Drop old constraint if it exists
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quest_network_tokens_token_type_check') THEN
    ALTER TABLE public.quest_network_tokens
      DROP CONSTRAINT quest_network_tokens_token_type_check;
  END IF;
  
  -- Add new constraint
  ALTER TABLE public.quest_network_tokens
    ADD CONSTRAINT quest_network_tokens_token_type_check
    CHECK (
      (session_id IS NOT NULL AND survey_task_id IS NULL) OR
      (session_id IS NULL AND survey_task_id IS NOT NULL)
    );
END $$;

-- 5. Index for survey task token lookups
CREATE INDEX IF NOT EXISTS quest_network_tokens_survey_task_idx
  ON public.quest_network_tokens (survey_task_id)
  WHERE survey_task_id IS NOT NULL;

-- 6. Unique index: one token per (user, survey_task, provider) for survey tasks
-- This allows token reuse when user starts the same task again
CREATE UNIQUE INDEX IF NOT EXISTS quest_network_tokens_survey_task_uniq
  ON public.quest_network_tokens (user_id, survey_task_id, provider_id)
  WHERE survey_task_id IS NOT NULL;
