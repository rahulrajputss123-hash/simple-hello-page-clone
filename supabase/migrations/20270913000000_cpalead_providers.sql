-- CPAlead Offer Feed provider (CPA network)
-- API: https://cpalead.com/dashboard/reports/campaign_json.php
-- Types: cpa,cpi,cpe (skip CPT per requirements)
-- Postback: password-based authentication

INSERT INTO public.offer_providers (
  slug,
  name,
  provider_type,
  enabled,
  default_revenue_share,
  sync_config,
  sync_status
)
VALUES (
  'cpalead',
  'CPAlead',
  'cpa',
  false, -- Enable after CPALEAD_PUBLISHER_ID and CPALEAD_POSTBACK_PASSWORD configured
  0.8, -- 80% to users
  jsonb_build_object(
    'max_offers', 50,
    'weight', 1,
    'exclude_gambling', true,
    'offer_tasks_enabled', true
  ),
  'idle'
)
ON CONFLICT (slug) DO NOTHING;

-- CPAlead SDK Offerwall provider (web_sdk iframe/webview wall)
-- Password-based postback authentication (no IP restriction or signature)
-- Postback password verification via CPALEAD_WALL_PASSWORD env var

INSERT INTO public.sdk_offerwall_providers (
  slug,
  name,
  tagline,
  logo_url,
  enabled,
  display_order,
  platforms,
  integration_type,
  sdk_version,
  app_id,
  placement_id,
  publisher_id,
  extra_config,
  secret_refs,
  currency_name,
  currency_per_usd,
  reward_multiplier,
  min_reward,
  max_reward,
  rounding_mode,
  postback_path,
  postback_auth_mode,
  postback_signature_secret_ref,
  postback_ip_allowlist,
  transaction_id_param,
  user_id_param,
  reward_param,
  user_identity_mode,
  user_identity_salt_ref,
  dedupe_strategy,
  dedupe_window_hours,
  status,
  notes,
  metadata
)
VALUES (
  'cpalead',
  'CPAlead',
  'CPA, CPI, and CPE offers',
  null, -- Admin can upload logo later
  false, -- Enable after CPALEAD_WALL_PASSWORD configured
  920, -- Display order (after Torox at 910)
  ARRAY['web', 'android', 'ios']::text[],
  'web_sdk',
  null, -- No SDK version
  '', -- app_id = wall URL (filled by admin)
  null, -- placement_id (not used)
  null, -- No publisher_id
  '{}'::jsonb,
  jsonb_build_object('password', 'CPALEAD_WALL_PASSWORD'),
  'coins',
  1, -- USD payout from API
  0.8, -- 80% to users
  0, -- Min reward
  null, -- No max reward
  'nearest',
  '/api/public/offerwall/cpalead',
  'none', -- Password check in adapter
  null, -- No signature secret (password-based auth)
  null, -- No IP allowlist (CPAlead uses dynamic IPs)
  'txid',
  'subid',
  'payout',
  'user_uuid',
  null, -- No salt needed
  'transaction_id',
  720, -- 30 days deduplication window
  'testing',
  'CPAlead web offerwall. Password-based postback authentication via CPALEAD_WALL_PASSWORD env var. Must respond with "OK" or "1" for success.',
  '{}'::jsonb
)
ON CONFLICT (slug) DO NOTHING;
