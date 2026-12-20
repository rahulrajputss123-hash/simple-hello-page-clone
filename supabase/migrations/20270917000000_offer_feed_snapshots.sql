-- Phase E: per-country, non-user-specific Featured Offers snapshot.
-- Requests read one row and apply the user's own data; the list is built once per country.

create table if not exists public.offer_feed_snapshots (
  country text primary key,
  offers jsonb not null,
  offer_count int not null,
  built_at timestamptz not null default now(),
  expires_at timestamptz not null,
  build_lock_until timestamptz,
  last_build_attempt_at timestamptz
);

-- Service role only: RLS on, no policies.
alter table public.offer_feed_snapshots enable row level security;

-- Atomically claim the right to (re)build one country's snapshot across all instances.
-- Same pattern as claim_feed_refresh: placeholder row if missing, one UPDATE with lock + cooldown.
create or replace function public.claim_snapshot_build(
  p_country text,
  p_lock_seconds int default 120,
  p_cooldown_seconds int default 120
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.offer_feed_snapshots (country, offers, offer_count, built_at, expires_at)
  values (p_country, '[]'::jsonb, 0, to_timestamp(0), to_timestamp(0))
  on conflict (country) do nothing;

  update public.offer_feed_snapshots
     set build_lock_until = now() + make_interval(secs => p_lock_seconds),
         last_build_attempt_at = now()
   where country = p_country
     and (build_lock_until is null or build_lock_until < now())
     and (last_build_attempt_at is null
          or last_build_attempt_at < now() - make_interval(secs => p_cooldown_seconds));

  return found;
end;
$$;

revoke all on function public.claim_snapshot_build(text, int, int) from public, anon, authenticated;
grant execute on function public.claim_snapshot_build(text, int, int) to service_role;

-- Offer ids (from p_ids) visible in p_country: an availability row exists for that country,
-- or the offer has no availability rows at all (globally available).
create or replace function public.visible_offer_ids_for_country(p_ids uuid[], p_country text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id
    from unnest(p_ids) as i(id)
   where exists (
           select 1 from public.offer_country_availability a
            where a.offer_id = i.id and a.country = p_country)
      or not exists (
           select 1 from public.offer_country_availability a
            where a.offer_id = i.id);
$$;

revoke all on function public.visible_offer_ids_for_country(uuid[], text) from public, anon, authenticated;
grant execute on function public.visible_offer_ids_for_country(uuid[], text) to service_role;
