-- ============================================================================
-- sdk_conversion_reverse: one-time, idempotent reversal of an offerwall credit
--
-- Used by networks that send reversals/chargebacks (RapidoReach status R, ...). The generic
-- pipeline used to treat a zero/negative amount as a rejection and never debited anything.
--
-- Rules (all inside one transaction, serialized with sdk_conversion_credit by FOR UPDATE):
--   * Debit exactly what was credited: the amount of the original wallet transaction, never the
--     amount in the reversal callback.
--   * Repeated reversal = no second debit (status is already 'reversed', and wallet_apply is
--     idempotent on (user, source, kind, reference_id)).
--   * Reversal that arrives BEFORE the credit: a 'reversed' tombstone row is written under the same
--     (provider_id, provider_transaction_id), so a later credit postback is a duplicate.
--   * 'quest_absorbed' conversions are never debited here (their money went to quest rewards,
--     not to a wallet transaction). They are reported back for manual review.
--   * A credited conversion with no matching offerwall wallet transaction is marked reversed
--     with debited = 0 (nothing to take back).
--   * lifetime_earned is reduced by the debited amount (floored at 0 by wallet_apply);
--     the wallet may go negative (p_allow_negative) - the user then owes the amount.
--
-- Additive. Apply BEFORE deploying the app change that calls it.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sdk_conversion_reverse(
  p_provider_id uuid,
  p_provider_transaction_id text,
  p_user_id uuid DEFAULT NULL,
  p_description text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_conv public.sdk_offerwall_conversions%ROWTYPE;
  v_tx public.wallet_transactions%ROWTYPE;
  v_amount numeric(14,4);
  v_wallet jsonb;
BEGIN
  IF p_provider_id IS NULL OR COALESCE(btrim(p_provider_transaction_id), '') = '' THEN
    RAISE EXCEPTION 'CONVERSION_KEY_REQUIRED';
  END IF;

  SELECT * INTO v_conv FROM public.sdk_offerwall_conversions
    WHERE provider_id = p_provider_id AND provider_transaction_id = p_provider_transaction_id
    FOR UPDATE;

  IF NOT FOUND THEN
    -- Reversal arrived before the credit: remember it so the credit can never happen.
    INSERT INTO public.sdk_offerwall_conversions
      (provider_id, user_id, provider_transaction_id, currency_amount, reward_amount, status, reject_reason, processed_at)
    VALUES
      (p_provider_id, p_user_id, p_provider_transaction_id, 0, 0, 'reversed', 'reversed_before_credit', now())
    ON CONFLICT (provider_id, provider_transaction_id) DO NOTHING;
    IF FOUND THEN
      RETURN jsonb_build_object('reversed', true, 'reason', 'reversed_before_credit', 'debited', 0);
    END IF;
    -- A concurrent postback inserted the row first: continue with it.
    SELECT * INTO v_conv FROM public.sdk_offerwall_conversions
      WHERE provider_id = p_provider_id AND provider_transaction_id = p_provider_transaction_id
      FOR UPDATE;
  END IF;

  IF v_conv.status = 'reversed' THEN
    RETURN jsonb_build_object('reversed', false, 'reason', 'already_reversed', 'conversion_id', v_conv.id, 'debited', 0);
  END IF;

  IF v_conv.status = 'quest_absorbed' THEN
    RETURN jsonb_build_object('reversed', false, 'reason', 'quest_absorbed_manual_review', 'conversion_id', v_conv.id, 'debited', 0);
  END IF;

  IF v_conv.status IN ('pending', 'rejected') THEN
    -- Nothing was paid. Mark it so it can never be credited later (also blocks the admin retry).
    UPDATE public.sdk_offerwall_conversions
       SET status = 'reversed', reject_reason = 'reversed_before_credit', processed_at = now()
     WHERE id = v_conv.id;
    RETURN jsonb_build_object('reversed', true, 'reason', 'reversed_before_credit', 'conversion_id', v_conv.id, 'debited', 0);
  END IF;

  IF v_conv.status <> 'credited' THEN
    RETURN jsonb_build_object('reversed', false, 'reason', 'status_' || v_conv.status, 'conversion_id', v_conv.id, 'debited', 0);
  END IF;

  -- credited: find the original wallet credit (the amount to take back).
  IF v_conv.wallet_transaction_id IS NOT NULL THEN
    SELECT * INTO v_tx FROM public.wallet_transactions
      WHERE id = v_conv.wallet_transaction_id AND user_id = v_conv.user_id AND source = 'offerwall' AND status = 'completed';
  END IF;
  IF v_tx.id IS NULL THEN
    SELECT * INTO v_tx FROM public.wallet_transactions
      WHERE user_id = v_conv.user_id AND source = 'offerwall' AND kind = 'earned' AND reference_id = v_conv.id AND status = 'completed'
      LIMIT 1;
  END IF;

  IF v_tx.id IS NULL OR v_tx.amount IS NULL OR v_tx.amount <= 0 THEN
    UPDATE public.sdk_offerwall_conversions
       SET status = 'reversed', reject_reason = 'reversed_no_wallet_credit', processed_at = now()
     WHERE id = v_conv.id;
    RETURN jsonb_build_object('reversed', true, 'reason', 'no_wallet_credit_found', 'conversion_id', v_conv.id,
                              'user_id', v_conv.user_id, 'debited', 0);
  END IF;

  v_amount := round(v_tx.amount, 4);
  v_wallet := public.wallet_apply(
    v_conv.user_id, -v_amount, 'offerwall', 'reversal',
    COALESCE(p_description, 'Offerwall reversal'), v_conv.id, -v_amount, true
  );

  UPDATE public.sdk_offerwall_conversions
     SET status = 'reversed', reject_reason = 'reversed', processed_at = now()
   WHERE id = v_conv.id;

  RETURN jsonb_build_object(
    'reversed', true, 'reason', 'reversed', 'conversion_id', v_conv.id, 'user_id', v_conv.user_id,
    'debited', v_amount, 'transaction_id', v_wallet->'transaction_id', 'wallet_balance', v_wallet->'wallet_balance'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sdk_conversion_reverse(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sdk_conversion_reverse(uuid, text, uuid, text) TO service_role;
