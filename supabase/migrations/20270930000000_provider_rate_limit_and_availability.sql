-- ============================================================================
-- 1. Cross-instance provider API call limiter (AdswedMedia 20/60 min, GemiAd 5/min)
--    The old guard was an in-process array, so every serverless instance had its own budget.
-- 2. defer_feed_refresh: puts a claimed-but-rate-limited refresh back in the queue (no failure counted)
-- 3. upsert_offer_country_availability: no longer rewrites unchanged rows, and supports chunked calls
--    (p_keep_offer_ids = NULL -> upsert only, no cleanup; the app does not depend on it). One statement over ~50k pairs hit the
--    8 s authenticator statement_timeout; the table also had 3x dead tuples from rewriting every row.
-- Additive / replace-in-place. No existing data is modified.
-- ============================================================================

-- 1. limiter ------------------------------------------------------------------
create table if not exists public.provider_api_calls (
  id bigint generated always as identity primary key,
  provider_slug text not null,
  called_at timestamptz not null default now()
);
create index if not exists provider_api_calls_slug_time_idx
  on public.provider_api_calls (provider_slug, called_at desc);
alter table public.provider_api_calls enable row level security;
revoke all on public.provider_api_calls from public, anon, authenticated;
grant all on public.provider_api_calls to service_role;

-- Returns 0 when a call slot was reserved, otherwise the seconds until the oldest call leaves the window.
create or replace function public.reserve_provider_api_call(
  p_slug text,
  p_max int,
  p_window_seconds int
)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
  v_oldest timestamptz;
begin
  if p_max < 1 or p_window_seconds < 1 then
    raise exception 'BAD_LIMIT';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('provider_api_calls:' || p_slug, 0));
  delete from public.provider_api_calls
   where provider_slug = p_slug
     and called_at < now() - make_interval(secs => p_window_seconds * 2);
  select count(*), min(called_at) into v_count, v_oldest
    from public.provider_api_calls
   where provider_slug = p_slug
     and called_at > now() - make_interval(secs => p_window_seconds);
  if v_count >= p_max then
    return greatest(1, ceil(extract(epoch from (v_oldest + make_interval(secs => p_window_seconds) - now())))::int);
  end if;
  insert into public.provider_api_calls (provider_slug) values (p_slug);
  return 0;
end;
$$;
revoke all on function public.reserve_provider_api_call(text, int, int) from public, anon, authenticated;
grant execute on function public.reserve_provider_api_call(text, int, int) to service_role;

-- 2. defer ----------------------------------------------------------------------
-- claim_feed_refresh set last_attempt_at = now() and a lock. Release the lock and move last_attempt_at so
-- the row becomes claimable again after p_retry_after_seconds (same cooldown formula as the claim).
create or replace function public.defer_feed_refresh(
  p_provider_id uuid,
  p_country text,
  p_retry_after_seconds int,
  p_cooldown_seconds int default 600
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.offer_feed_cache
     set lock_until = null,
         last_attempt_at = now()
           + make_interval(secs => greatest(p_retry_after_seconds, 1))
           - make_interval(secs => p_cooldown_seconds * least(power(2, least(consecutive_failures, 6)), 36))
   where provider_id = p_provider_id
     and country = p_country;
end;
$$;
revoke all on function public.defer_feed_refresh(uuid, text, int, int) from public, anon, authenticated;
grant execute on function public.defer_feed_refresh(uuid, text, int, int) to service_role;

-- 3. availability ---------------------------------------------------------------
-- last_seen_at is not read anywhere (staleness detection was never built), so rows seen again within
-- 12 h are left untouched instead of being rewritten (each rewrite touched 5 indexes).
create or replace function public.upsert_offer_country_availability(
  p_provider_id uuid,
  p_country text,
  p_offer_ids uuid[],
  p_countries text[],
  p_keep_offer_ids uuid[],
  p_seen_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(array_length(p_offer_ids, 1), 0) <> coalesce(array_length(p_countries, 1), 0) then
    raise exception 'AVAILABILITY_ARRAY_LENGTH_MISMATCH';
  end if;
  insert into public.offer_country_availability as t (offer_id, country, provider_id, last_seen_at)
  select distinct u.offer_id, u.country, p_provider_id, p_seen_at
    from unnest(p_offer_ids, p_countries) as u(offer_id, country)
  on conflict (offer_id, country) do update
    set provider_id = excluded.provider_id,
        last_seen_at = excluded.last_seen_at
  where t.provider_id is distinct from excluded.provider_id
     or t.last_seen_at < excluded.last_seen_at - interval '12 hours';
  -- NULL keep list = chunk call, upsert only. An empty array still clears the (provider, country) rows.
  if p_keep_offer_ids is not null then
    delete from public.offer_country_availability a
     where a.provider_id = p_provider_id
       and a.country = p_country
       and not (a.offer_id = any (p_keep_offer_ids));
  end if;
end;
$$;
