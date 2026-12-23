-- Rollback for 007_lock_down_reminder_tables.sql
--
-- WARNING: this restores the 001 allow-all policies and grants. Anyone holding
-- the public anon key can then read payer emails and rewrite reminder
-- preferences. Run it only on a disposable local database, never in production.
-- See docs/supabase-setup.md.

grant all on table public.reminder_preferences to anon, authenticated;
grant all on table public.sent_reminders to anon, authenticated;

drop policy if exists "local-dev-reminder-preferences" on public.reminder_preferences;
create policy "local-dev-reminder-preferences"
  on public.reminder_preferences
  for all
  using (true)
  with check (true);

drop policy if exists "local-dev-sent-reminders" on public.sent_reminders;
create policy "local-dev-sent-reminders"
  on public.sent_reminders
  for all
  using (true)
  with check (true);
