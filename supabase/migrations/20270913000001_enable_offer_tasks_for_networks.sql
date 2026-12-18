-- Enable offer_tasks_enabled flag for supported network providers
-- This allows them to be used in Network Offer Tasks feature

-- Torox: Already supported
UPDATE public.offer_providers
SET sync_config = jsonb_set(
  COALESCE(sync_config, '{}'::jsonb),
  '{offer_tasks_enabled}',
  'true'::jsonb
)
WHERE slug = 'torox';

-- GemiAd: Already supported
UPDATE public.offer_providers
SET sync_config = jsonb_set(
  COALESCE(sync_config, '{}'::jsonb),
  '{offer_tasks_enabled}',
  'true'::jsonb
)
WHERE slug = 'gemiad';

-- AdBlueMedia: Extend to support offer tasks
UPDATE public.offer_providers
SET sync_config = jsonb_set(
  COALESCE(sync_config, '{}'::jsonb),
  '{offer_tasks_enabled}',
  'true'::jsonb
)
WHERE slug = 'adbluemedia';

-- OGAds: Extend to support offer tasks
UPDATE public.offer_providers
SET sync_config = jsonb_set(
  COALESCE(sync_config, '{}'::jsonb),
  '{offer_tasks_enabled}',
  'true'::jsonb
)
WHERE slug = 'ogads';

-- AdswedMedia: SDK-only provider, disable offer tasks (no feed postback)
UPDATE public.offer_providers
SET sync_config = jsonb_set(
  COALESCE(sync_config, '{}'::jsonb),
  '{offer_tasks_enabled}',
  'false'::jsonb
)
WHERE slug = 'adswedmedia';