-- Phase D: count failed image conversions per offer; offers with >= 3 failures are skipped.
alter table public.offers add column if not exists image_fail_count smallint not null default 0;
