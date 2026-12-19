-- CPAlead Offer Feed provider (disabled until env vars are configured)
INSERT INTO public.offer_providers (slug, name, provider_type, enabled, default_revenue_share, sync_config, sync_status)
VALUES (
  'cpalead', 'CPAlead', 'cpa', false, 0.8,
  jsonb_build_object('max_offers', 50, 'weight', 1, 'exclude_gambling', true, 'offer_tasks_enabled', false),
  'idle'
)
ON CONFLICT (slug) DO NOTHING;

-- CPAlead SDK Offerwall provider (web_sdk iframe wall), disabled and in testing.
-- Columns not listed use their table defaults.
INSERT INTO public.sdk_offerwall_providers (
  slug, name, tagline, enabled, display_order, platforms, integration_type,
  app_id, secret_refs, currency_name, currency_per_usd, reward_multiplier, min_reward,
  rounding_mode, postback_path, postback_auth_mode, postback_ip_allowlist,
  transaction_id_param, user_id_param, reward_param, user_identity_mode,
  dedupe_strategy, dedupe_window_hours, status, notes
)
VALUES (
  'cpalead', 'CPAlead', 'CPA, CPI, and CPE offers', false, 920,
  ARRAY['web', 'android', 'ios']::text[], 'web_sdk',
  '', jsonb_build_object('password', 'CPALEAD_POSTBACK_PASSWORD'), 'coins', 1, 0.8, 0,
  'nearest', '/api/public/feed-postback/cpalead', 'none', '{}'::text[],
  'lead_id', 'subid', 'payout', 'user_uuid',
  'transaction_id', 720, 'testing',
  'CPAlead web offerwall. Password-based postback authentication via CPALEAD_POSTBACK_PASSWORD env var. Source detection via subid2 (wall/feed). Optional IP allowlist 34.69.179.33 via CPALEAD_IP_CHECK=true. Must respond with "OK" or "1" for success.'
)
ON CONFLICT (slug) DO NOTHING;

-- Offer task flags (cpalead stays off, adswedmedia off: no offer task hook)
UPDATE public.offer_providers
SET sync_config = jsonb_set(COALESCE(sync_config, '{}'::jsonb), '{offer_tasks_enabled}', 'true'::jsonb)
WHERE slug IN ('torox', 'gemiad', 'adbluemedia', 'ogads');

UPDATE public.offer_providers
SET sync_config = jsonb_set(COALESCE(sync_config, '{}'::jsonb), '{offer_tasks_enabled}', 'false'::jsonb)
WHERE slug = 'adswedmedia';
