-- 0079_email_replies.sql
-- NOT run automatically. Review, then apply via the Supabase SQL editor.
--
-- Replies to the emails Francesca sends (welcome, first feedback, weekly
-- digest, activation, coaching, lifecycle...), so the ERP can show who
-- replied and what they said.
--
-- How a reply gets here (lib/email/replies.ts):
--   Reply-To on her emails is EMAIL_REPLY_CAPTURE_ADDRESS, an address on the
--   Resend receiving subdomain (e.g. replies@in.preciprocal.com). Resend
--   receives the reply and calls app/api/webhooks/inbound-email, which saves
--   it here and forwards the original, attachments included, to her inbox
--   (francesca@preciprocal.com). Answering it there goes straight to the user.
--
-- reply_to_resend_id is our best guess at which email was answered: the
-- user's most recent email with the same subject (Re: stripped), else their
-- most recent email from her. email_sends.resend_id is not unique-indexed, so
-- this is a plain column, not a foreign key.
--
-- Service role only: RLS on, no policies. The ERP reads with the service role.

create table if not exists public.email_replies (
  id                  uuid primary key default gen_random_uuid(),
  -- Resend's receiving id: the idempotency key for webhook retries.
  resend_email_id     text not null unique,
  -- Null when the sender's address is not an account.
  user_id             uuid references auth.users(id) on delete cascade,
  from_address        text not null,
  subject             text,
  -- The reply with quoted history trimmed, at most 20,000 characters.
  body_text           text,
  reply_to_resend_id  text,
  reply_to_email_type text,
  -- 'subject' when matched on the subject line, 'latest' when it fell back to
  -- the most recent email, null when nothing was found.
  matched_by          text check (matched_by in ('subject', 'latest')),
  -- Out-of-office and other automatic replies (Auto-Submitted header, or a
  -- subject like "Automatic reply").
  is_auto             boolean not null default false,
  attachments         integer not null default 0,
  forwarded_at        timestamptz,
  forward_error       text,
  received_at         timestamptz not null default now()
);

create index if not exists email_replies_user_idx     on public.email_replies (user_id, received_at desc);
create index if not exists email_replies_received_idx on public.email_replies (received_at desc);
create index if not exists email_replies_send_idx     on public.email_replies (reply_to_resend_id) where reply_to_resend_id is not null;

comment on table public.email_replies is
  'Replies to Francesca''s emails, captured by Resend receiving (0079_email_replies.sql, lib/email/replies.ts).';

alter table public.email_replies enable row level security;
