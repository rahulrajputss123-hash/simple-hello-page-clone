-- Task Display Modes: Microtask Style Support
-- Adds display mode switching, content fields, slot limits, and tracking
-- Note: Column additions are idempotent (IF NOT EXISTS) since they already exist in production

-- =====================================================
-- SURVEY TASKS: Display Mode & Content Fields
-- =====================================================
-- These columns already exist in production, using IF NOT EXISTS for idempotency
ALTER TABLE public.survey_tasks
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS estimated_minutes integer,
  ADD COLUMN IF NOT EXISTS max_slots integer CHECK (max_slots IS NULL OR max_slots >= 0),
  ADD COLUMN IF NOT EXISTS countries text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS devices text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS display_mode text NOT NULL DEFAULT 'classic'
    CHECK (display_mode IN ('classic', 'microtask'));

-- Backfill existing rows with default values
UPDATE public.survey_tasks
SET 
  description = COALESCE(description, NULL),
  steps = COALESCE(steps, '[]'::jsonb),
  countries = COALESCE(countries, '{}'::text[]),
  devices = COALESCE(devices, '{}'::text[]),
  display_mode = COALESCE(display_mode, 'classic')
WHERE display_mode IS NULL OR steps IS NULL OR countries IS NULL OR devices IS NULL;

COMMENT ON COLUMN public.survey_tasks.description IS 
  'Task description shown in microtask cards and detail view';
COMMENT ON COLUMN public.survey_tasks.steps IS 
  'Array of step strings: ["Sign up", "Complete profile", "Verify email"]';
COMMENT ON COLUMN public.survey_tasks.estimated_minutes IS 
  'Estimated completion time in minutes';
COMMENT ON COLUMN public.survey_tasks.max_slots IS 
  'Maximum completions allowed (NULL = unlimited)';
COMMENT ON COLUMN public.survey_tasks.countries IS 
  'Allowed countries (empty array = worldwide)';
COMMENT ON COLUMN public.survey_tasks.devices IS 
  'Allowed devices: android, ios, web (empty array = all devices)';
COMMENT ON COLUMN public.survey_tasks.display_mode IS 
  'Display style: classic = current look, microtask = campaign-style card';

-- =====================================================
-- OFFER TASKS: Display Mode & Content Fields
-- =====================================================
ALTER TABLE public.offer_tasks
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS estimated_minutes integer,
  ADD COLUMN IF NOT EXISTS max_slots integer CHECK (max_slots IS NULL OR max_slots >= 0),
  ADD COLUMN IF NOT EXISTS countries text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS devices text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS display_mode text NOT NULL DEFAULT 'classic'
    CHECK (display_mode IN ('classic', 'microtask'));

-- Backfill existing rows with default values if columns were just added
UPDATE public.offer_tasks
SET 
  description = COALESCE(description, NULL),
  steps = COALESCE(steps, '[]'::jsonb),
  countries = COALESCE(countries, '{}'::text[]),
  devices = COALESCE(devices, '{}'::text[]),
  display_mode = COALESCE(display_mode, 'classic')
WHERE display_mode IS NULL OR steps IS NULL OR countries IS NULL OR devices IS NULL;

COMMENT ON COLUMN public.offer_tasks.description IS 
  'Override description (falls back to network offer description)';
COMMENT ON COLUMN public.offer_tasks.steps IS 
  'Custom steps (falls back to network offer requirements)';
COMMENT ON COLUMN public.offer_tasks.estimated_minutes IS 
  'Estimated completion time';
COMMENT ON COLUMN public.offer_tasks.max_slots IS 
  'Maximum completions allowed (NULL = unlimited)';
COMMENT ON COLUMN public.offer_tasks.countries IS 
  'Country restrictions (empty = use offer countries)';
COMMENT ON COLUMN public.offer_tasks.devices IS 
  'Device restrictions (empty = use offer devices)';
COMMENT ON COLUMN public.offer_tasks.display_mode IS 
  'Display style: classic or microtask';

-- =====================================================
-- SURVEY TASK COMPLETIONS: Track Display Mode
-- =====================================================
ALTER TABLE public.survey_task_completions
  ADD COLUMN IF NOT EXISTS display_mode text;

COMMENT ON COLUMN public.survey_task_completions.display_mode IS 
  'Snapshot of task display_mode at completion time for analytics';

-- =====================================================
-- OFFER TASK COMPLETIONS: Track Display Mode & Status
-- =====================================================
ALTER TABLE public.offer_task_completions
  ADD COLUMN IF NOT EXISTS display_mode text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'reversed')),
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz;

COMMENT ON COLUMN public.offer_task_completions.display_mode IS 
  'Snapshot of task display_mode at completion time';
COMMENT ON COLUMN public.offer_task_completions.status IS 
  'Completion status: completed or reversed (for chargebacks)';
COMMENT ON COLUMN public.offer_task_completions.reversed_at IS 
  'Timestamp when reward was reversed';

-- =====================================================
-- INDEXES: Performance for Filtering & Analytics
-- =====================================================

-- Survey task completions by status and task
CREATE INDEX IF NOT EXISTS idx_survey_task_completions_status 
  ON public.survey_task_completions(survey_task_id, status, completed_at DESC);

-- Survey task completions by display mode for analytics
CREATE INDEX IF NOT EXISTS idx_survey_task_completions_display_mode 
  ON public.survey_task_completions(survey_task_id, display_mode) 
  WHERE display_mode IS NOT NULL;

-- Offer task completions by status
CREATE INDEX IF NOT EXISTS idx_offer_task_completions_status 
  ON public.offer_task_completions(offer_task_id, status, created_at DESC);

-- Offer task completions by display mode
CREATE INDEX IF NOT EXISTS idx_offer_task_completions_display_mode 
  ON public.offer_task_completions(offer_task_id, display_mode) 
  WHERE display_mode IS NOT NULL;

-- Count non-reversed completions for slot enforcement (survey)
CREATE INDEX IF NOT EXISTS idx_survey_completions_slots 
  ON public.survey_task_completions(survey_task_id, status) 
  WHERE status = 'completed';

-- Count non-reversed completions for slot enforcement (offer)
CREATE INDEX IF NOT EXISTS idx_offer_completions_slots 
  ON public.offer_task_completions(offer_task_id, status) 
  WHERE status = 'completed';

-- =====================================================
-- AUTOMATION LOGS: Index for Task Start Events
-- =====================================================

-- Index for filtering task start events by task ID and status
CREATE INDEX IF NOT EXISTS idx_automation_logs_task_starts 
  ON public.automation_logs(reference_id, event_type, status, created_at DESC)
  WHERE event_type IN ('survey_task_start', 'offer_task_start');

-- Index for display mode analytics
CREATE INDEX IF NOT EXISTS idx_automation_logs_display_mode 
  ON public.automation_logs(reference_id, event_type, (context->>'display_mode'))
  WHERE event_type IN ('survey_task_start', 'offer_task_start');
