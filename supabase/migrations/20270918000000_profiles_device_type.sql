-- Device the user last used the app from: 'android' | 'ios' | 'web'. NULL = unknown (show all offers).
-- Read by offer/survey task listing; written server-side (service role) on the feed request.
alter table public.profiles add column if not exists device_type text;
