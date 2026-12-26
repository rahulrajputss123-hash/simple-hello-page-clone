-- ============================================================================
-- Home "Games" / "Apps" sections: offer flags, rank stats, casino country block
--
-- 1. offers.is_multi_step / is_casino / casino_manual (+ backfill)
-- 2. offer_rank_stats (30-day clicks/completions per offer and country, '*' = global)
--    refreshed by refresh_offer_rank_stats() via pg_cron every 3 hours
-- 3. get_offer_rank_stats(country): ONE jsonb value per snapshot rebuild (no row limit issue)
-- 4. app_settings.casino_blocked_countries (default ["IN"])
--
-- Additive and idempotent. Apply BEFORE deploying the app code that selects the new columns.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Offer flags
-- ---------------------------------------------------------------------------
ALTER TABLE public.offers ADD COLUMN IF NOT EXISTS is_multi_step boolean NOT NULL DEFAULT false;
ALTER TABLE public.offers ADD COLUMN IF NOT EXISTS is_casino boolean NOT NULL DEFAULT false;
-- Same pattern as category_manual: true = an admin set is_casino, sync must not overwrite it.
ALTER TABLE public.offers ADD COLUMN IF NOT EXISTS casino_manual boolean NOT NULL DEFAULT false;

-- Keyword classifier (mirrored by src/lib/offers/casino-classifier.ts; keep both lists in sync).
CREATE OR REPLACE FUNCTION public.offer_looks_like_casino(p_title text, p_description text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT (COALESCE(p_title, '') || ' ' || COALESCE(p_description, '')) ~*
    '\y(casino|slots?\y|roulette|poker|jackpot|wager|gambl|bingo|sportsbook|stake\.(com|us)|roobet|rollbit|bc\.game|duelbits|bitsler|cases\.gg|whale\.io|originals\.io|tooniebet|1xbet|bet365|betway|mostbet|melbet|parimatch|22bet|bitstarz|draftkings|fanduel|betmgm|pokerstars|chumba|luckyland)';
$$;

REVOKE ALL ON FUNCTION public.offer_looks_like_casino(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offer_looks_like_casino(text, text) TO service_role;

-- Backfill: more than one event in the provider payload (`events`, or Playtime's `payoutEvents`).
UPDATE public.offers
   SET is_multi_step = true
 WHERE is_multi_step = false
   AND (
     (jsonb_typeof(raw_payload -> 'events') = 'array' AND jsonb_array_length(raw_payload -> 'events') > 1)
     OR (jsonb_typeof(raw_payload -> 'payoutEvents') = 'array' AND jsonb_array_length(raw_payload -> 'payoutEvents') > 1)
   );

-- Backfill: keyword classifier, never touching admin-set rows.
UPDATE public.offers
   SET is_casino = true
 WHERE is_casino = false
   AND casino_manual = false
   AND public.offer_looks_like_casino(title, description);

-- ---------------------------------------------------------------------------
-- 2. offer_rank_stats
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.offer_rank_stats (
  offer_id uuid NOT NULL REFERENCES public.offers(id) ON DELETE CASCADE,
  country text NOT NULL,                 -- ISO alpha-2, '*' = global
  clicks_30d integer NOT NULL DEFAULT 0,
  completions_30d integer NOT NULL DEFAULT 0,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (offer_id, country)
);
CREATE INDEX IF NOT EXISTS offer_rank_stats_country_idx ON public.offer_rank_stats (country);

-- Server-only: RLS on, no client policies.
ALTER TABLE public.offer_rank_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offer_rank_stats FROM anon, authenticated;
GRANT ALL ON public.offer_rank_stats TO service_role;

-- Clicks: offer_click_events (created_at). Completions: approved offer_claims (approval time =
-- updated_at). Per country, plus the global row '*' (sum over every country incl. unknown).
CREATE OR REPLACE FUNCTION public.refresh_offer_rank_stats()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := now();
  v_since timestamptz := now() - interval '30 days';
  v_rows integer;
BEGIN
  WITH clicks AS (
    SELECT offer_id, NULLIF(upper(btrim(country)), '') AS country, count(*)::int AS c
      FROM public.offer_click_events
     WHERE created_at >= v_since
     GROUP BY 1, 2
  ), comps AS (
    SELECT offer_id, NULLIF(upper(btrim(country)), '') AS country, count(*)::int AS c
      FROM public.offer_claims
     WHERE status = 'approved' AND updated_at >= v_since
     GROUP BY 1, 2
  ), per_country AS (
    SELECT COALESCE(a.offer_id, b.offer_id) AS offer_id,
           COALESCE(a.country, b.country) AS country,
           COALESCE(a.c, 0) AS clicks,
           COALESCE(b.c, 0) AS comps
      FROM clicks a
      FULL JOIN comps b ON a.offer_id = b.offer_id AND a.country IS NOT DISTINCT FROM b.country
  ), all_rows AS (
    SELECT offer_id, country, clicks, comps FROM per_country WHERE country IS NOT NULL
    UNION ALL
    SELECT offer_id, '*', sum(clicks)::int, sum(comps)::int FROM per_country GROUP BY offer_id
  )
  INSERT INTO public.offer_rank_stats AS s (offer_id, country, clicks_30d, completions_30d, computed_at)
  SELECT r.offer_id, r.country, r.clicks, r.comps, v_now
    FROM all_rows r
    JOIN public.offers o ON o.id = r.offer_id
  ON CONFLICT (offer_id, country) DO UPDATE
    SET clicks_30d = EXCLUDED.clicks_30d,
        completions_30d = EXCLUDED.completions_30d,
        computed_at = EXCLUDED.computed_at;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  -- Offers/countries with no activity in the window drop out.
  DELETE FROM public.offer_rank_stats WHERE computed_at < v_now;
  RETURN v_rows;
END;
$function$;

REVOKE ALL ON FUNCTION public.refresh_offer_rank_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_offer_rank_stats() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. One-query loader for a snapshot rebuild: [[offer_id, country, clicks, completions], ...]
--    for the requested country and the global '*' rows. A single jsonb value, so the API row
--    limit never truncates it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_offer_rank_stats(p_country text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT COALESCE(
    jsonb_agg(jsonb_build_array(s.offer_id, s.country, s.clicks_30d, s.completions_30d)),
    '[]'::jsonb
  )
  FROM public.offer_rank_stats s
  WHERE s.country IN (upper(COALESCE(p_country, '')), '*')
    AND (s.clicks_30d > 0 OR s.completions_30d > 0);
$$;

REVOKE ALL ON FUNCTION public.get_offer_rank_stats(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_offer_rank_stats(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Casino-blocked countries (JSON array of ISO codes)
-- ---------------------------------------------------------------------------
INSERT INTO public.app_settings (key, value)
VALUES ('casino_blocked_countries', '["IN"]'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. pg_cron: refresh every 3 hours (skipped where pg_cron is not installed)
-- ---------------------------------------------------------------------------
DO $x$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-offer-rank-stats') THEN
      PERFORM cron.unschedule('refresh-offer-rank-stats');
    END IF;
    PERFORM cron.schedule(
      'refresh-offer-rank-stats',
      '0 */3 * * *',
      $job$select public.refresh_offer_rank_stats();$job$
    );
  END IF;
END
$x$;

-- First fill so the first snapshot rebuild already has stats.
SELECT public.refresh_offer_rank_stats();
