alter policy "own user_tasks readable" on public.user_tasks
  using ((user_id = (select auth.uid())) or (select public.has_role((select auth.uid()), 'admin'::public.app_role)));
alter policy "own quest sessions" on public.quest_sessions
  using ((user_id = (select auth.uid())) or (select public.has_role((select auth.uid()), 'admin'::public.app_role)));
alter policy "own notifications select" on public.notifications
  using (user_id = (select auth.uid()));
alter policy "own notifications update" on public.notifications
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create index if not exists notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index if not exists notifications_user_unread_idx on public.notifications (user_id) where is_read = false;
create index if not exists quest_sessions_user_started_idx on public.quest_sessions (user_id, started_at desc);
