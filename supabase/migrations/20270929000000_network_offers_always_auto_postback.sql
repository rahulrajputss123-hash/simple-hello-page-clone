-- ============================================================================
-- Every NETWORK offer is auto_postback. "manual" is for admin-created offers only.
--
-- Why: offers.payout_mode defaults to 'manual' and the sync code never sets it, so every network
-- offer created since 2026-11-12 came in as 'manual'. Those offers show the manual claim flow
-- ("I Understand, Continue" -> a pending claim that needs admin approval) and the offer postback
-- pipeline rejects them ("not_auto_postback"), so users who completed them were not paid.
--
--  1. Trigger: any offers row with source = 'network' always gets payout_mode = 'auto_postback'
--     (insert, sync upsert, admin edit: whatever the code path). Admin-created offers (source
--     'manual') are not touched.
--  2. Backfill every existing network offer.
--  3. Snapshots are marked expired so the feed shows the new mode immediately.
--
-- Does NOT touch offer_claims: existing pending claims are left exactly as they are.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.offers_force_network_auto_postback()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF NEW.source = 'network' THEN
    NEW.payout_mode := 'auto_postback';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS offers_network_auto_postback ON public.offers;
CREATE TRIGGER offers_network_auto_postback
  BEFORE INSERT OR UPDATE OF payout_mode, source ON public.offers
  FOR EACH ROW
  EXECUTE FUNCTION public.offers_force_network_auto_postback();

UPDATE public.offers
   SET payout_mode = 'auto_postback'
 WHERE source = 'network'
   AND payout_mode IS DISTINCT FROM 'auto_postback';

-- Serve the new payout_mode right away (stale snapshots are rebuilt in the background).
UPDATE public.offer_feed_snapshots SET expires_at = now() WHERE expires_at > now();
