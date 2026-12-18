-- CPAlead Offer Feed provider (CPA network)
-- API: https://www.cpalead.com/api/offers?id={PUBLISHER_ID}&type=cpa,cpi,cpe
-- Types: cpa,cpi,cpe (skip CPT per requirements)
-- Postback: password-based authentication (CPALEAD_POSTBACK_PASSWORD)
-- Click URLs: Append subid={userId}&subid2=feed at click time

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
    'offer_tasks_enabled', false
  ),
  'idle'
)
ON CONFLICT (slug) DO NOTHING;

-- CPAlead SDK Offerwall provider (web_sdk iframe/webview wall)
-- Password-based postback authentication (CPALEAD_POSTBACK_PASSWORD)
-- Optional IP allowlist: 34.69.179.33 (enabled via CPALEAD_IP_CHECK=true)
-- Postback path: same as feed (/api/public/feed-postback/cpalead)
-- Source detection: subid2="wall" vs subid2="feed"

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
  false, -- Enable after CPALEAD_POSTBACK_PASSWORD configured
  920, -- Display order (after Torox at 910)
  ARRAY['web', 'android', 'ios']::text[],
  'web_sdk',
  null, -- No SDK version
  '', -- app_id = wall URL (filled by admin)
  null, -- placement_id (not used)
  null, -- No publisher_id
  '{}'::jsonb,
  jsonb_build_object('password', 'CPALEAD_POSTBACK_PASSWORD'),
  'coins',
  1, -- USD payout from API
  0.8, -- 80% to users
  0, -- Min reward
  null, -- No max reward
  'nearest',
  '/api/public/feed-postback/cpalead',
  'none', -- Password check in adapter
  null, -- No signature secret (password-based auth)
  null, -- No IP allowlist (optional via CPALEAD_IP_CHECK=true)
  'lead_id',
  'subid',
  'payout',
  'user_uuid',
  null, -- No salt needed
  'transaction_id',
  720, -- 30 days deduplication window
  'testing',
  'CPAlead web offerwall. Password-based postback authentication via CPALEAD_POSTBACK_PASSWORD env var. Source detection via subid2 (wall/feed). Optional IP allowlist 34.69.179.33 via CPALEAD_IP_CHECK=true. Must respond with "OK" or "1" for success.',
  '{}'::jsonb
)
ON CONFLICT (slug) DO NOTHING;
