-- ============================================================================
-- Playtime Ads (iframe wall + Offers API feed) and TaskWall (wall only). ALL DISABLED.
--
-- No secrets here. Env var NAMES only:
--   Playtime iframe wall:  PLAYTIME_IFRAME_APP_KEY, PLAYTIME_IFRAME_APP_SECRET, PLAYTIME_CALLBACK_TOKEN
--   Playtime Offers API:   PLAYTIME_API_APP_KEY, PLAYTIME_API_SECRET_KEY   (separate keys)
--
-- Playtime FEED stays disabled until Playtime support confirms the API callback (callback_type=1)
-- signature: those callbacks are never credited (payload is only logged), so offers shown in the feed
-- would not pay. Only the iframe wall callback (callback_type=3) is credited.
--
-- Playtime callback URL template (Playtime dashboard > Manage iFrame > postback):
--   https://cashgpt.in/api/public/offerwall/playtime?token=<PLAYTIME_CALLBACK_TOKEN>&user_id={user_id}&offer_id={offer_id}&offer_name={offer_name}&payout={payout}&signature={signature}&event={event}&callback_type={callback_type}&appKey={appKey}&amount={amount}&currency_name={currency_name}
--
-- TaskWall: wall row only. No adapter exists yet, so postback_auth_mode='signature' with NO secret ref
-- makes every postback fail closed ("signature_secret_missing") until an adapter is written.
-- Additive and idempotent.
-- ============================================================================

INSERT INTO public.sdk_offerwall_providers (
  slug, name, tagline, enabled, status, display_order, platforms, integration_type,
  extra_config, secret_refs, currency_name, currency_per_usd, reward_multiplier, min_reward, rounding_mode,
  postback_auth_mode, postback_ip_allowlist, postback_path,
  transaction_id_param, user_id_param, reward_param, user_identity_mode, dedupe_strategy, dedupe_window_hours, notes
) VALUES (
  'playtime', 'Playtime', 'Play games & earn', false, 'draft', 31, ARRAY['web','android','ios'], 'web_sdk',
  '{"manual_review_over_usd": 5}'::jsonb,
  '{"app_key":"PLAYTIME_IFRAME_APP_KEY","app_secret":"PLAYTIME_IFRAME_APP_SECRET","callback_token":"PLAYTIME_CALLBACK_TOKEN"}'::jsonb,
  'USD', 1, 0.8, 0, 'nearest',
  'none', '{}'::text[], '/api/public/offerwall/playtime',
  'offer_id', 'user_id', 'payout', 'user_uuid', 'transaction_id', 720,
  'iFrame wall. Verified in the adapter: URL token + sha1(user_id+offer_id+event+APP_KEY+APP_SECRET). Only callback_type=3 is credited. app_id = iFrame App Key shown in Playtime > Manage iFrame.'
)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.sdk_offerwall_providers (
  slug, name, tagline, enabled, status, display_order, platforms, integration_type,
  extra_config, secret_refs, currency_name, currency_per_usd, reward_multiplier, min_reward, rounding_mode,
  postback_auth_mode, postback_ip_allowlist, postback_path,
  transaction_id_param, user_id_param, reward_param, user_identity_mode, dedupe_strategy, dedupe_window_hours, notes
) VALUES (
  'taskwall', 'TaskWall', 'Tasks & offers', false, 'draft', 32, ARRAY['web','android','ios'], 'web_sdk',
  '{"manual_review_over_usd": 5}'::jsonb, '{}'::jsonb,
  'USD', 1, 0.8, 0, 'nearest',
  'signature', '{}'::text[], '/api/public/offerwall/taskwall',
  'transaction_id', 'uid', 'payout', 'user_uuid', 'transaction_id', 720,
  'Wall only (https://wall.taskwall.ai/task/<placement id>?uid=<user id>). No postback adapter yet: signature mode with no secret rejects every postback. Do NOT enable until an adapter exists. app_id = TaskWall placement id.'
)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.offer_providers (slug, name, provider_type, enabled, default_revenue_share, sync_config, sync_status)
VALUES (
  'playtime', 'Playtime Ads', 'cpa', false, 0.8,
  jsonb_build_object('max_offers', 50, 'weight', 1, 'offer_tasks_enabled', false),
  'idle'
)
ON CONFLICT (slug) DO NOTHING;
