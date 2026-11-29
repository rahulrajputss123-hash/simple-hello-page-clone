-- SECURITY FIX: Move secret codes out of public quests table
-- Problem: video_steps contains secret_code in plain text, readable by any authenticated user
-- Solution: Separate table with strict RLS, only accessible to service role

-- 1. Create quest_video_secrets table (service role only)
CREATE TABLE IF NOT EXISTS public.quest_video_secrets (
  quest_key text NOT NULL REFERENCES public.quests(key) ON DELETE CASCADE,
  step_index integer NOT NULL,
  secret_code text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  PRIMARY KEY (quest_key, step_index)
);

COMMENT ON TABLE public.quest_video_secrets IS 'Secret codes for video quests - accessible only to service role (server functions)';
COMMENT ON COLUMN public.quest_video_secrets.secret_code IS 'Case-insensitive secret code shown in video';

-- Index for performance
CREATE INDEX IF NOT EXISTS idx_quest_video_secrets_quest_key 
  ON public.quest_video_secrets(quest_key);

-- 2. Enable RLS and add NO policies for regular users
ALTER TABLE public.quest_video_secrets ENABLE ROW LEVEL SECURITY;

-- Service role full access (server functions only)
CREATE POLICY "Service role full access on quest_video_secrets"
  ON public.quest_video_secrets
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. REVOKE all access from anon and authenticated roles
REVOKE ALL ON public.quest_video_secrets FROM anon;
REVOKE ALL ON public.quest_video_secrets FROM authenticated;

-- 4. Update trigger for updated_at
CREATE OR REPLACE FUNCTION public.update_quest_video_secrets_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_quest_video_secrets_updated_at
  BEFORE UPDATE ON public.quest_video_secrets
  FOR EACH ROW
  EXECUTE FUNCTION public.update_quest_video_secrets_updated_at();

-- 5. Update video_steps comment to reflect that it no longer contains secret_code
COMMENT ON COLUMN public.quests.video_steps IS 'Array of video steps: [{title, terabox_url, step_reward, min_seconds}] - secret_code stored separately in quest_video_secrets';

-- 6. Migrate existing video quests (if any) to new structure
-- This extracts secret codes from video_steps and moves them to quest_video_secrets
DO $$
DECLARE
  quest_rec RECORD;
  step_rec jsonb;
  step_idx integer;
BEGIN
  -- Loop through all video quests
  FOR quest_rec IN 
    SELECT key, video_steps 
    FROM public.quests 
    WHERE quest_type = 'video' AND video_steps IS NOT NULL AND jsonb_array_length(video_steps) > 0
  LOOP
    -- Loop through each step
    FOR step_idx IN 0..(jsonb_array_length(quest_rec.video_steps) - 1)
    LOOP
      step_rec := quest_rec.video_steps->step_idx;
      
      -- Insert secret code if it exists
      IF step_rec ? 'secret_code' AND step_rec->>'secret_code' IS NOT NULL AND step_rec->>'secret_code' != '' THEN
        INSERT INTO public.quest_video_secrets (quest_key, step_index, secret_code)
        VALUES (quest_rec.key, step_idx, step_rec->>'secret_code')
        ON CONFLICT (quest_key, step_index) DO UPDATE
        SET secret_code = EXCLUDED.secret_code;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- 7. Remove secret_code from video_steps (keep only public fields)
-- This runs on all video quests to strip out the secret_code field
UPDATE public.quests
SET video_steps = (
  SELECT jsonb_agg(
    jsonb_build_object(
      'title', step->>'title',
      'terabox_url', step->>'terabox_url',
      'step_reward', (step->>'step_reward')::numeric,
      'min_seconds', (step->>'min_seconds')::integer
    )
  )
  FROM jsonb_array_elements(video_steps) AS step
)
WHERE quest_type = 'video' AND video_steps IS NOT NULL AND jsonb_array_length(video_steps) > 0;
