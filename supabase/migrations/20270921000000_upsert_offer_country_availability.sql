-- Phase H: one round trip for offer_country_availability per provider-country refresh.
-- Replaces (from feed-cache.server.ts updateOfferCountryAvailability):
--   * N x PostgREST upsert of 300-row chunks  (offer_id, country, provider_id, last_seen_at)
--     ON CONFLICT (offer_id, country) -> update provider_id, last_seen_at
--   * paged SELECT offer_id for (provider_id, country) + chunked DELETE of ids not in this refresh
--   * the "no offers" DELETE of every row for (provider_id, country)
-- Same columns, same conflict target, same cleanup rule; now in ONE statement pair and ONE
-- transaction (a failed upsert can no longer be followed by a cleanup).
--
-- p_offer_ids[i] / p_countries[i] are the (offer, country) pairs to upsert (an offer is written for
-- every country the provider lists, not only p_country). p_keep_offer_ids = every offer upserted in
-- this refresh; rows for (p_provider_id, p_country) whose offer is not in it are deleted.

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

  -- DISTINCT: a duplicate (offer, country) pair in one INSERT .. ON CONFLICT DO UPDATE would raise
  -- "cannot affect row a second time" (the old chunked upsert failed the whole chunk in that case).
  insert into public.offer_country_availability (offer_id, country, provider_id, last_seen_at)
  select distinct u.offer_id, u.country, p_provider_id, p_seen_at
    from unnest(p_offer_ids, p_countries) as u(offer_id, country)
  on conflict (offer_id, country) do update
    set provider_id = excluded.provider_id,
        last_seen_at = excluded.last_seen_at;

  delete from public.offer_country_availability a
   where a.provider_id = p_provider_id
     and a.country = p_country
     and not (a.offer_id = any (coalesce(p_keep_offer_ids, '{}'::uuid[])));
end;
$$;

revoke all on function public.upsert_offer_country_availability(uuid, text, uuid[], text[], uuid[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.upsert_offer_country_availability(uuid, text, uuid[], text[], uuid[], timestamptz)
  to service_role;
