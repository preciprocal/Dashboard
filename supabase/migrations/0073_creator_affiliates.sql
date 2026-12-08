-- 0073_creator_affiliates.sql
-- Creator affiliate program.
--
-- A creator earns a share of each PAID Pro/Premium subscription invoice from
-- a user they referred, for that user's first commission_months paid
-- invoices. Free sign-ups, the .edu free month and credit packs earn nothing.
-- Viewers get 10% off their first paid month with the creator's code.
--
-- Who writes what:
--   ERP (erp.preciprocal.com)  approves creators, creates each creator's
--                              Stripe promotion code on the shared CREATOR10
--                              coupon, records payouts.
--   Landing site               records clicks on preciprocal.com/?ref=<slug>
--                              and passes pr_ref=<slug> into the app.
--   App                        captures the referral at sign-up (link) or at
--                              checkout (code), writes commissions from the
--                              Stripe webhook, shows creators their numbers.
--
-- Every table is service role only: RLS on, no policies. The creator page
-- reads through a server route, never from the browser.
--
-- profiles is keyed on user_id (see 0001_initial_schema.sql), not id, so the
-- foreign keys below reference profiles(user_id).

-- ─── Creators ───────────────────────────────────────────────────────────────
create table if not exists public.affiliates (
  id                       uuid primary key default gen_random_uuid(),
  status                   text not null default 'pending'
                             check (status in ('pending', 'approved', 'rejected', 'paused')),
  name                     text not null,
  email                    text not null, -- stored lower-cased
  platform                 text,
  handle                   text,
  audience_url             text,
  audience_size            text,
  pitch                    text,
  payout_method            text check (payout_method in ('paypal', 'wise')),
  payout_email             text,
  -- Lower-case. Used in links: preciprocal.com/?ref=<slug>
  slug                     text unique,
  -- Upper-case promotion code viewers type at checkout, e.g. JANE10.
  code                     text unique,
  stripe_promotion_code_id text unique,
  -- Set by the app the first time the creator signs in with this email.
  user_id                  uuid references public.profiles(user_id) on delete set null,
  commission_rate          numeric(4,3) not null default 0.300,
  commission_months        int not null default 12,
  notes                    text,
  approved_at              timestamptz,
  created_at               timestamptz default now(),
  updated_at               timestamptz default now()
);

-- One live application per email; a rejected one does not block reapplying.
create unique index if not exists affiliates_email_live_idx
  on public.affiliates (lower(email)) where status <> 'rejected';

comment on table public.affiliates is
  'Creator affiliates. Approved and given a Stripe promotion code by the ERP (see 0073_creator_affiliates.sql).';

-- ─── Clicks on a creator link ───────────────────────────────────────────────
create table if not exists public.affiliate_clicks (
  id           bigint generated always as identity primary key,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  sid          text,
  path         text,
  at           timestamptz default now()
);

create index if not exists affiliate_clicks_affiliate_at_idx
  on public.affiliate_clicks (affiliate_id, at);

-- ─── Payouts (before commissions, which reference them) ─────────────────────
create table if not exists public.affiliate_payouts (
  id           uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(id),
  amount_cents int not null,
  currency     text default 'usd',
  method       text,
  reference    text,
  paid_at      timestamptz default now(),
  created_by   text
);

-- ─── Commissions, one per paid subscription invoice ─────────────────────────
create table if not exists public.affiliate_commissions (
  id                     uuid primary key default gen_random_uuid(),
  affiliate_id           uuid not null references public.affiliates(id),
  user_id                uuid not null references public.profiles(user_id),
  stripe_invoice_id      text unique not null,
  stripe_charge_id       text,
  stripe_subscription_id text,
  -- amount_paid minus tax, after any discount.
  invoice_paid_cents     int not null,
  commission_cents       int not null,
  currency               text not null default 'usd',
  period_index           int not null check (period_index between 1 and 12),
  status                 text not null default 'pending'
                           check (status in ('pending', 'paid', 'void')),
  -- Paid time + 60 days. Refunds and disputes inside the hold void it.
  available_at           timestamptz not null,
  -- On a 'paid' commission, voided_at + void_reason mark a refund or dispute
  -- after payout (a clawback for the owner); status stays 'paid'.
  voided_at              timestamptz,
  void_reason            text,
  -- Set by the ERP only. Ready to pay = pending, available_at <= now(),
  -- payout_id is null.
  payout_id              uuid references public.affiliate_payouts(id),
  created_at             timestamptz default now()
);

create index if not exists affiliate_commissions_affiliate_status_idx
  on public.affiliate_commissions (affiliate_id, status);
-- Refunds and disputes find the commission by charge.
create index if not exists affiliate_commissions_charge_idx
  on public.affiliate_commissions (stripe_charge_id) where stripe_charge_id is not null;
-- The webhook counts a user's earlier commissions on every invoice.
create index if not exists affiliate_commissions_user_idx
  on public.affiliate_commissions (user_id, affiliate_id);

-- ─── Who referred an account ────────────────────────────────────────────────
alter table public.profiles
  add column if not exists referred_by_affiliate uuid references public.affiliates(id) on delete set null,
  add column if not exists referred_at           timestamptz,
  add column if not exists referral_via          text check (referral_via in ('link', 'code'));

create index if not exists profiles_referred_by_affiliate_idx
  on public.profiles (referred_by_affiliate) where referred_by_affiliate is not null;

comment on column public.profiles.referred_by_affiliate is
  'The creator who referred this account (0073_creator_affiliates.sql). Set by link at sign-up, or by code at checkout until the first paid invoice.';

-- ─── Service role only ──────────────────────────────────────────────────────
alter table public.affiliates            enable row level security;
alter table public.affiliate_clicks      enable row level security;
alter table public.affiliate_payouts     enable row level security;
alter table public.affiliate_commissions enable row level security;
