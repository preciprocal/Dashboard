-- 0075_outreach_links.sql
-- Tracked resume links for outreach emails sent from Find Contacts.
-- NOT run automatically. Apply via the Supabase SQL editor.
--
-- The student sends the email from their own Gmail, Outlook or mail app, so
-- we never see it and cannot track opens. Instead the drafted note carries a
-- short link to their resume, one per draft per recipient:
--
--   outreach_links       one row per link. token is the unguessable part of
--                        https://app.preciprocal.com/r/<token>. view_count and
--                        the viewed_at columns only move when the public page
--                        sends its client-side beacon (app/api/r/[token]/view),
--                        so a mail scanner that fetches the URL is not a view.
--   outreach_link_views  one row per counted view. ua_class is 'desktop' or
--                        'mobile' only. No IP address and no raw user agent is
--                        stored.
--
-- Service-role only: RLS is on with no policies, and the app reads and writes
-- through server routes (app/api/outreach/links, app/api/r/[token]/*).

create table if not exists public.outreach_links (
  id                 uuid primary key default gen_random_uuid(),
  token              text not null unique,
  user_id            uuid not null references public.profiles(user_id) on delete cascade,
  application_id     uuid references public.job_applications(id) on delete set null,
  recipient_name     text,
  recipient_email    text,
  recipient_company  text,
  channel            text check (channel in ('gmail', 'outlook', 'mailto')),
  disabled_at        timestamptz,
  created_at         timestamptz not null default now(),
  first_viewed_at    timestamptz,
  last_viewed_at     timestamptz,
  view_count         integer not null default 0
);
create index if not exists outreach_links_user_created_idx on public.outreach_links (user_id, created_at desc);
create index if not exists outreach_links_application_idx on public.outreach_links (application_id);

create table if not exists public.outreach_link_views (
  id        bigint generated always as identity primary key,
  link_id   uuid not null references public.outreach_links(id) on delete cascade,
  at        timestamptz not null default now(),
  ua_class  text
);
create index if not exists outreach_link_views_link_idx on public.outreach_link_views (link_id, at desc);

alter table public.outreach_links enable row level security;
alter table public.outreach_link_views enable row level security;
