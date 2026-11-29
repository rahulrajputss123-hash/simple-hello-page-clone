-- Migration: Add video code quest type
-- Description: Adds support for video quests where users watch Terabox videos and enter codes

-- 1. Add 'video' to quest_type enum
-- Drop and recreate the constraint to add 'video' type
DO $$ 
BEGIN
  ALTER TABLE public.quests DROP CONSTRAINT IF EXISTS quests_quest_type_check;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

ALTER TABLE public.quests
  ADD CONSTRAINT quests_quest_type_check
  CHECK (
    quest_type IN (
      'ads',
      'shortlink',
      'locker',
      'checkin',
      'feed_ptc',
      'feed_shortlink',
      'feed_article',
      'network',
      'survey',
      'timed_ptc',
      'sponsor_ptc',
      'active_time',
      'video'
    )
  );

-- 2. Add video quest fields to quests table
ALTER TABLE public.quests
  ADD COLUMN IF NOT EXISTS video_steps jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS video_final_bonus numeric(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS video_details_text text DEFAULT '';

COMMENT ON COLUMN public.quests.video_steps IS 'Array of video steps: [{title, terabox_url, secret_code, step_reward, min_seconds}]';
COMMENT ON COLUMN public.quests.video_final_bonus IS 'Bonus reward paid after completing all video steps';
COMMENT ON COLUMN public.quests.video_details_text IS 'Admin-defined instructions shown to users';

-- 3. Create video_step_attempts table for lockout tracking
CREATE TABLE IF NOT EXISTS public.video_step_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  quest_key text NOT NULL REFERENCES public.quests(key) ON DELETE CASCADE,
  step_index integer NOT NULL,
  failed_count integer DEFAULT 0 NOT NULL,
  locked_until timestamptz,
  opened_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  UNIQUE(user_id, quest_key, step_index)
);

COMMENT ON TABLE public.video_step_attempts IS 'Tracks failed code attempts and lockouts for video quests';
COMMENT ON COLUMN public.video_step_attempts.failed_count IS 'Number of failed code submissions (resets on success)';
COMMENT ON COLUMN public.video_step_attempts.locked_until IS 'User locked from attempting until this time (5 min after 5 failures)';
COMMENT ON COLUMN public.video_step_attempts.opened_at IS 'Server timestamp when step was opened';

-- Index for performance
CREATE INDEX IF NOT EXISTS idx_video_step_attempts_user_quest 
  ON public.video_step_attempts(user_id, quest_key);

CREATE INDEX IF NOT EXISTS idx_video_step_attempts_locked 
  ON public.video_step_attempts(user_id, locked_until) 
  WHERE locked_until IS NOT NULL;

-- 4. RLS policies for video_step_attempts
-- Users cannot read or write this table directly - only server functions can access it
ALTER TABLE public.video_step_attempts ENABLE ROW LEVEL SECURITY;

-- No SELECT policy - users cannot read attempts
-- No INSERT/UPDATE/DELETE policies - only server can modify

-- Service role bypass (for server functions)
CREATE POLICY "Service role full access on video_step_attempts"
  ON public.video_step_attempts
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 5. Update updated_at trigger
CREATE OR REPLACE FUNCTION public.update_video_step_attempts_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_video_step_attempts_updated_at
  BEFORE UPDATE ON public.video_step_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_video_step_attempts_updated_at();
