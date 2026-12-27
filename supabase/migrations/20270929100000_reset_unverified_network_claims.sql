-- ============================================================================
-- One-time reset: pending claims on NETWORK offers that never had a postback.
--
-- These were created by the old "manual" flow ("I Understand, Continue") on network offers that
-- were wrongly in payout_mode = 'manual'. They carry no proof, no postback transaction id, no
-- external lead id and no admin note: the user only clicked. They also BLOCK the real credit,
-- because offer_claims has UNIQUE (user_id, offer_id) and the network postback then hits that
-- unique index and is answered as a duplicate.
--
-- Deleting the claim is the only real reset (a rejected claim would still occupy the unique
-- (user_id, offer_id) index). Every deleted row is first copied to offer_claims_reset_backup, so
-- this is reversible: INSERT INTO offer_claims SELECT <original columns> FROM the backup.
--
-- Only these rows are touched: status = 'pending', offer.source = 'network', proof_url,
-- postback_txn_id, external_lead_id and admin_note all NULL. Approved / rejected claims, claims
-- with proof or postback data, and claims on admin-created offers are left alone.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.offer_claims_reset_backup (
  LIKE public.offer_claims INCLUDING DEFAULTS,
  reset_at timestamptz NOT NULL DEFAULT now(),
  reset_reason text NOT NULL
);

ALTER TABLE public.offer_claims_reset_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offer_claims_reset_backup FROM anon, authenticated;
GRANT ALL ON public.offer_claims_reset_backup TO service_role;

WITH moved AS (
  INSERT INTO public.offer_claims_reset_backup
  SELECT c.*, now(), 'network offer was payout_mode=manual; click-only claim, no postback/proof'
    FROM public.offer_claims c
    JOIN public.offers o ON o.id = c.offer_id
   WHERE o.source = 'network'
     AND c.status = 'pending'
     AND c.proof_url IS NULL
     AND c.postback_txn_id IS NULL
     AND c.external_lead_id IS NULL
     AND c.admin_note IS NULL
  RETURNING id
)
DELETE FROM public.offer_claims WHERE id IN (SELECT id FROM moved);
