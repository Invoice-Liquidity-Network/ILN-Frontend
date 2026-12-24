-- Migration: 007_lock_down_reminder_tables.sql
-- Purpose: Remove the allow-all "local-dev" policies created in 001 and revoke
-- direct table access from the anon and authenticated roles (#1395).
--
-- After this runs, the public anon key cannot read or write payer emails or
-- reminder preferences. RLS stays enabled with no policies, so anon and
-- authenticated see no rows and cannot modify them. Server code uses the
-- service role, which bypasses RLS, through /api/reminders routes.

drop policy if exists "local-dev-reminder-preferences" on public.reminder_preferences;
drop policy if exists "local-dev-sent-reminders" on public.sent_reminders;

alter table public.reminder_preferences enable row level security;
alter table public.sent_reminders enable row level security;

revoke all on table public.reminder_preferences from anon, authenticated;
revoke all on table public.sent_reminders from anon, authenticated;

grant all on table public.reminder_preferences to service_role;
grant all on table public.sent_reminders to service_role;
