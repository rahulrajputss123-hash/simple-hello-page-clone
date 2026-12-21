-- Supabase security advisor fixes (no data changes).
-- Verified against production before writing: see notes per section.

-- 1) offer_country_availability: RLS was OFF (anyone with the anon key could read AND write it).
--    Only server code reads/writes it (feed-cache.server.ts, coinquest.server.ts,
--    admin-country-analytics.server.ts) with the service role, which bypasses RLS.
--    No browser code reads it, so no policy is added (RLS on + no policy = service role only).
alter table public.offer_country_availability enable row level security;
revoke all on table public.offer_country_availability from anon, authenticated;

-- 2) active_featured_campaigns: run with the caller's permissions instead of the view owner's.
--    Not used anywhere in the app (the original migration only granted service_role). With
--    security_invoker, anon/authenticated would get "permission denied for table campaigns"
--    (they have no grant on campaigns); before, they could read every featured campaign incl.
--    advertiser_id and fee. Their grant on the view is revoked so the intent is explicit.
--    service_role is unchanged and still reads it.
alter view public.active_featured_campaigns set (security_invoker = true);
revoke all on public.active_featured_campaigns from anon, authenticated;

-- 3) Trigger functions: never meant to be called over /rest/v1/rpc. Triggers still fire
--    (trigger execution does not check EXECUTE privilege of the caller).
revoke execute on function public.mkt__apply_review_window() from public, anon, authenticated;
revoke execute on function public.mkt__check_daily_limit() from public, anon, authenticated;
revoke execute on function public.mkt__check_low_balance() from public, anon, authenticated;
revoke execute on function public.mkt__enforce_proof_mode() from public, anon, authenticated;
revoke execute on function public.mkt__notify_campaign_ended() from public, anon, authenticated;
revoke execute on function public.mkt__notify_campaign_reviewed() from public, anon, authenticated;
revoke execute on function public.mkt__notify_new_submission() from public, anon, authenticated;
revoke execute on function public.mkt__notify_proof_decision() from public, anon, authenticated;
revoke execute on function public.mkt__trim_worker_log() from public, anon, authenticated;
revoke execute on function public.update_quest_video_secrets_updated_at() from public, anon, authenticated;
revoke execute on function public.update_video_step_attempts_updated_at() from public, anon, authenticated;

-- claim_active_time_quest_reward(p_user_id, p_quest_key): takes the user id as a PARAMETER, so
-- anon could claim a reward for any user. The app calls it only from the server with the service
-- role (quests.server.ts -> active-time.server.ts). Service role keeps EXECUTE.
revoke execute on function public.claim_active_time_quest_reward(uuid, text) from public, anon, authenticated;

-- mkt_campaign_slot_usage(p_campaign_id): the advertiser edit page calls it from the BROWSER
-- (routes/_authenticated/advertiser/edit.$id.tsx), so authenticated keeps EXECUTE; anon does not.
revoke execute on function public.mkt_campaign_slot_usage(uuid) from public, anon;
grant execute on function public.mkt_campaign_slot_usage(uuid) to authenticated;

-- NOT revoked on purpose: get_maintenance_status() (browser MaintenanceCheck, anon + authenticated)
-- and has_role() (used inside RLS policies).

-- 4) Fixed search_path on the two trigger functions flagged as "role mutable search_path".
alter function public.update_quest_video_secrets_updated_at() set search_path = '';
alter function public.update_video_step_attempts_updated_at() set search_path = '';

-- 5) auth_rls_initplan: evaluate auth.uid() once per query instead of once per row.
--    Generated from the live pg_policies definitions; only auth.uid() -> (select auth.uid()) changes.
alter policy adjustment_requests_read_policy on public.adjustment_requests
  using ((has_role((select auth.uid()), 'admin'::app_role) OR has_role((select auth.uid()), 'finance'::app_role)));
alter policy admin_audit_log_read_policy on public.admin_audit_log
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy admin_quick_replies_read_policy on public.admin_quick_replies
  using ((has_role((select auth.uid()), 'admin'::app_role) OR has_role((select auth.uid()), 'finance'::app_role) OR has_role((select auth.uid()), 'support'::app_role)));
alter policy "Admins can view automation logs" on public.automation_logs
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "admins manage banners" on public.banners
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "Admin can view all campaign options" on public.campaign_options
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "Advertiser can view own campaign options" on public.campaign_options
  using ((EXISTS ( SELECT 1
   FROM campaigns c
  WHERE ((c.id = campaign_options.campaign_id) AND (c.advertiser_id = (select auth.uid()))))));
alter policy "admins view all slot audit logs" on public.campaign_slot_audit
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "advertisers view own campaign slot audit" on public.campaign_slot_audit
  using ((EXISTS ( SELECT 1
   FROM campaigns c
  WHERE ((c.id = campaign_slot_audit.campaign_id) AND (c.advertiser_id = (select auth.uid()))))));
alter policy "campaign types readable" on public.campaign_types
  using ((is_active OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "faq admin write" on public.faq
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "own kyc" on public.kyc_submissions
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "categories readable" on public.marketplace_categories
  using ((is_active OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "subcategories readable" on public.marketplace_subcategories
  using ((is_active OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "Admin can view worker logs" on public.mkt_worker_log
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "own offer claims select" on public.offer_claims
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "feed settings admin write" on public.offer_feed_settings
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "providers admin all" on public.offer_providers
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "offer_task_completions admin all" on public.offer_task_completions
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "offer_tasks admin all" on public.offer_tasks
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "admins manage onboarding steps" on public.onboarding_steps
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "enabled steps readable" on public.onboarding_steps
  using (((enabled = true) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "own payout methods" on public.payout_methods
  using ((user_id = (select auth.uid())))
  with check ((user_id = (select auth.uid())));
alter policy "own profile select" on public.profiles
  using (((id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "own profile update" on public.profiles
  using ((id = (select auth.uid())))
  with check ((id = (select auth.uid())));
alter policy quest_active_time_progress_select on public.quest_active_time_progress
  using (((select auth.uid()) = user_id));
alter policy "checkin days readable by owner" on public.quest_checkin_days
  using ((user_id = (select auth.uid())));
alter policy "own step credits" on public.quest_step_credits
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "active quests readable" on public.quests
  using (((is_active = true) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "own referrals" on public.referrals
  using (((referrer_id = (select auth.uid())) OR (referred_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "own sdk conversions" on public.sdk_offerwall_conversions
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "sdk providers admin all" on public.sdk_offerwall_providers
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "admins manage smart banner settings" on public.smart_banner_settings
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "admin tickets update" on public.support_tickets
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "own tickets insert" on public.support_tickets
  with check ((user_id = (select auth.uid())));
alter policy "own tickets select" on public.support_tickets
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "survey task completions admin read" on public.survey_task_completions
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "survey tasks admin write" on public.survey_tasks
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "own task events" on public.task_events
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "trc read enabled or admin" on public.task_referral_config
  using ((enabled OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "tasks admin write" on public.tasks
  using (has_role((select auth.uid()), 'admin'::app_role))
  with check (has_role((select auth.uid()), 'admin'::app_role));
alter policy "admins read all roles" on public.user_roles
  using (has_role((select auth.uid()), 'admin'::app_role));
alter policy "own roles readable" on public.user_roles
  using ((user_id = (select auth.uid())));
alter policy "own survey profile insert" on public.user_survey_profiles
  with check ((user_id = (select auth.uid())));
alter policy "own survey profile select" on public.user_survey_profiles
  using ((user_id = (select auth.uid())));
alter policy "own survey profile update" on public.user_survey_profiles
  using ((user_id = (select auth.uid())))
  with check ((user_id = (select auth.uid())));
alter policy "own transactions" on public.wallet_transactions
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
alter policy "own withdrawals" on public.withdrawal_requests
  using (((user_id = (select auth.uid())) OR has_role((select auth.uid()), 'admin'::app_role)));
