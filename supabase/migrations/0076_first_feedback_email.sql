-- 0076_first_feedback_email.sql
-- NOT run automatically. Review, then apply via the Supabase SQL editor.
--
-- The one-time "Your experience with Preciprocal so far" email from Francesca
-- (app/api/cron/first-feedback, lib/email/first-feedback.ts), sent the morning
-- after a new user first tries the extension or a feature.
--
-- One email per user, ever. The cron claims it by stamping this column with a
-- conditional UPDATE (... where first_feedback_email_sent_at is null). The row
-- lock taken by the UPDATE serialises concurrent runs, so exactly one of them
-- sees a row come back and sends. A failed send puts it back to null, but only
-- if the stamp is still the one that run wrote.
--
-- Until this is applied the cron's select fails and it sends nothing.
alter table profiles
  add column if not exists first_feedback_email_sent_at timestamptz;
