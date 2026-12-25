-- ============================================================================
-- RapidoReach: hosted survey wall + legacy S2S callback (provider row, DISABLED)
--
-- No secrets here: the App Key / App Secret / callback token are read from the env vars
-- RAPIDOREACH_APP_KEY, RAPIDOREACH_APP_SECRET, RAPIDOREACH_CALLBACK_TOKEN.
-- Auth is done inside the adapter (IP allowlist + URL token + transaction hashes), so
-- postback_auth_mode stays 'none'. Set app_id (publisher App ID) in the admin panel, then enable.
--
-- extra_config.manual_review_over_usd: a conversion whose network amount is above this many USD is
-- NOT rejected and NOT credited; it stays 'pending' for manual review.
--
-- Callback URL to configure in the RapidoReach dashboard (Apps > Callback):
--   https://cashgpt.in/api/public/offerwall/rapidoreach/<RAPIDOREACH_CALLBACK_TOKEN>
-- (token in the PATH: RapidoReach appends "?cmd=C&userId=...&transactionId=...&offerHash=...", so a
-- "?token=" in our URL would collide with that "?")
-- Additive and idempotent.
-- ============================================================================
INSERT INTO public.sdk_offerwall_providers (
  slug, name, tagline, enabled, status, display_order, platforms, integration_type,
  extra_config, secret_refs, currency_name, currency_per_usd, reward_multiplier, min_reward, rounding_mode,
  postback_auth_mode, postback_signature_secret_ref, postback_ip_allowlist, postback_path,
  transaction_id_param, user_id_param, reward_param, user_identity_mode, dedupe_strategy, dedupe_window_hours
) VALUES (
  'rapidoreach', 'RapidoReach', 'Surveys & rewards', false, 'draft', 30, ARRAY['web','android','ios'], 'web_sdk',
  '{"manual_review_over_usd": 5}'::jsonb,
  '{"app_key":"RAPIDOREACH_APP_KEY","app_secret":"RAPIDOREACH_APP_SECRET","callback_token":"RAPIDOREACH_CALLBACK_TOKEN"}'::jsonb,
  'USD', 1, 0.8, 0, 'nearest',
  'none', 'RAPIDOREACH_APP_SECRET',
  ARRAY['62.171.147.161','161.97.78.55','173.212.227.149','75.119.139.250','75.119.139.251','89.250.70.73'],
  '/api/public/offerwall/rapidoreach',
  'transactionId', 'endUserId', 'amt', 'user_uuid', 'transaction_id', 720
)
ON CONFLICT (slug) DO NOTHING;
