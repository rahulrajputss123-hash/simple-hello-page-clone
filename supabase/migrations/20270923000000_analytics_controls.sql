-- ============================================================================
-- Analytics controls
--   1. app_settings key 'analytics_enabled' (default OFF) + public read RPC
--   2. profiles.last_seen_at (written at most once / 30 min per user, from session_start)
-- Additive and idempotent. No existing data is modified.
-- ============================================================================

-- 1. Owner-controlled switch. Flip without a deploy:
--    UPDATE app_settings SET value = '{"enabled": true}', updated_at = now() WHERE key = 'analytics_enabled';
INSERT INTO public.app_settings (key, value)
VALUES ('analytics_enabled', '{"enabled": false}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Public read of the flag only (app_settings itself stays locked down).
CREATE OR REPLACE FUNCTION public.get_analytics_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT CASE
              WHEN jsonb_typeof(value) = 'boolean' THEN (value #>> '{}')::boolean
              ELSE (value ->> 'enabled')::boolean
            END
       FROM public.app_settings
      WHERE key = 'analytics_enabled'),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.get_analytics_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_enabled() TO anon, authenticated;

COMMENT ON FUNCTION public.get_analytics_enabled IS
  'Returns app_settings.analytics_enabled (default false). Read once per session by the client tracker.';

-- 2. Last activity timestamp.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
