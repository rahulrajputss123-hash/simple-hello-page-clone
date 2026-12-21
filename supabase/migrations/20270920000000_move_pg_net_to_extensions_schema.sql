-- Advisor "extension_in_public": pg_net is registered in schema public.
-- NOT APPLIED automatically: review and run in a quiet window.
--
-- Facts checked in production (2026-12-21):
--   * pg_net 0.20.4, extrelocatable = false -> "ALTER EXTENSION ... SET SCHEMA" is not possible;
--     the only way is DROP + CREATE.
--   * All pg_net functions already live in schema "net" (0 objects in public), so callers that use
--     net.http_post(...) - public.refresh_offer_feed_cron() - keep working unchanged.
--   * net.http_request_queue was empty. DROP removes the queue and the net._http_response history;
--     a request queued at that moment would be lost (the next 30-min cron run retries anyway).
--   * Grants on schema net are re-created by the extension script.
--
-- Run between cron ticks (*/30), e.g. at :10 or :40.

drop extension if exists pg_net;
create extension if not exists pg_net with schema extensions;
