-- 0077_ai_drafts.sql
-- NOT run automatically. Review, then apply via the Supabase SQL editor.
--
-- Drafts written by the two background AI agents. Nothing in this table ever
-- reaches a user on its own: a person reviews each row in the ERP
-- (erp.preciprocal.com) and sends it, edits it, or rejects it.
--
--   support_reply    written when a ticket is opened (app/api/support/
--                    ticket-created) and when the user adds a message to it
--                    (app/api/support/notify-admin). lib/ai/support-agent.ts.
--                    The ERP prefills its ticket reply box with body_text,
--                    sends through its own reply path and updates the row.
--   lifecycle_email  written by the daily cron app/api/cron/ai-lifecycle
--                    (lib/ai/lifecycle-agent.ts). Sent, once approved, by
--                    POST /api/admin/ai-drafts/{id}/send on the Dashboard, so
--                    the sender, unsubscribe link and email_sends log stay in
--                    one place.
--
-- status: pending -> sent | rejected | failed, or superseded when a newer
-- draft for the same ticket replaces it (a new user message, or a staff reply
-- that arrived by email first).
--
-- Service role only, like email_sends: RLS on, no policies.
--
-- support_tickets.id is uuid (0001_initial_schema.sql); profiles is keyed by
-- user_id (same as 0073_creator_affiliates.sql).

create table if not exists public.ai_drafts (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('support_reply','lifecycle_email')),
  status          text not null default 'pending' check (status in ('pending','sent','rejected','failed','superseded')),
  user_id         uuid references public.profiles(user_id) on delete cascade,
  ticket_id       uuid references public.support_tickets(id) on delete cascade,
  to_email        text not null,
  to_name         text,
  subject         text,
  body_text       text not null,
  rationale       text,
  context         jsonb not null default '{}'::jsonb,
  model           text,
  created_at      timestamptz not null default now(),
  reviewed_at     timestamptz,
  reviewed_by     text,
  final_subject   text,
  final_body_text text,
  sent_at         timestamptz,
  resend_id       text,
  error           text
);

create index if not exists ai_drafts_status_kind_created_idx
  on public.ai_drafts (status, kind, created_at desc);

-- The lifecycle cron looks drafts up per user ("anything in the last 7 days?").
create index if not exists ai_drafts_user_created_idx
  on public.ai_drafts (user_id, created_at desc);

-- At most one pending reply per ticket. The support agent supersedes the old
-- one before inserting, and this makes a race between two inserts fail
-- instead of leaving two drafts for the reviewer to choose between.
create unique index if not exists ai_drafts_one_pending_per_ticket
  on public.ai_drafts (ticket_id)
  where status = 'pending' and ticket_id is not null;

alter table public.ai_drafts enable row level security;
