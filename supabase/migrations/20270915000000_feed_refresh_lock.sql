-- Phase B: feed refresh safety.
-- Cross-instance refresh claim (lock + cooldown with exponential backoff on failures)
-- and a helper that returns the countries of recent signups for cron prioritisation.

alter table public.offer_feed_cache
  add column if not exists last_attempt_at timestamptz,
  add column if not exists lock_until timestamptz,
  add column if not exists consecutive_failures int not null default 0;

-- Atomically claim the right to refresh one (provider, country) pair.
-- Returns true for exactly one caller while the lock is held and the cooldown has passed.
-- Cooldown grows with consecutive failures: p_cooldown_seconds * min(2^failures, 36).
create or replace function public.claim_feed_refresh(
  p_provider_id uuid,
  p_country text,
  p_lock_seconds int default 120,
  p_cooldown_seconds int default 600
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.offer_feed_cache (provider_id, country, offers, offer_count, last_synced_at, expires_at)
  values (p_provider_id, p_country, '[]'::jsonb, 0, to_timestamp(0), to_timestamp(0))
  on conflict (provider_id, country) do nothing;

  update public.offer_feed_cache
     set lock_until = now() + make_interval(secs => p_lock_seconds),
         last_attempt_at = now()
   where provider_id = p_provider_id
     and country = p_country
     and (lock_until is null or lock_until < now())
     and (
       last_attempt_at is null
       or last_attempt_at < now() - make_interval(
            secs => p_cooldown_seconds * least(power(2, least(consecutive_failures, 6)), 36)
          )
     );

  return found;
end;
$$;

revoke all on function public.claim_feed_refresh(uuid, text, int, int) from public, anon, authenticated;
grant execute on function public.claim_feed_refresh(uuid, text, int, int) to service_role;

-- Countries of users who signed up in the last p_days, most common first.
create or replace function public.top_user_countries(
  p_days int default 14,
  p_limit int default 15
)
returns table(country text, users bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select upper(trim(p.country)) as country, count(*)::bigint as users
    from public.profiles p
   where p.country is not null
     and length(trim(p.country)) = 2
     and p.created_at >= now() - make_interval(days => p_days)
   group by upper(trim(p.country))
   order by count(*) desc
   limit p_limit;
$$;

revoke all on function public.top_user_countries(int, int) from public, anon, authenticated;
grant execute on function public.top_user_countries(int, int) to service_role;
