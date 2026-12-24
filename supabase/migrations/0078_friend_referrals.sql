-- 0078_friend_referrals.sql
-- NOT run automatically. Review, then apply via the Supabase SQL editor.
--
-- Invite a friend, both get bonus credits (lib/referrals/friend.ts).
--
--   Link     app.preciprocal.com/sign-up?invite=<CODE>. A separate namespace
--            from creator links (?ref=<slug>, 0073_creator_affiliates.sql), so
--            a friend invite never touches creator attribution or commissions.
--   Record   at sign-up, through /api/attribution, once per account and never
--            replaced (friend_id is unique).
--   Qualify  the friend's first metered feature use (lib/ai/usage-guard.ts),
--            after the abuse checks in lib/referrals/friend.ts pass.
--   Reward   one credit_packs row for each side, $0, no payment intent:
--              referral_bonus    the sharer, at most REFERRAL_CAP times ever
--              referral_welcome  the friend
--
-- Bonus rows are not refundable (no payment intent: app/api/packs/refund) and
-- not transferable (credit_pack_transferable() in 0069 only allows paid,
-- group and transfer rows), so credits cannot be farmed into one account.
--
-- Service role only: RLS on, no policies. The app reads through /api/referrals.

-- ─── One invite code per account ────────────────────────────────────────────
create table if not exists public.referral_codes (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  -- Upper-case, 8 characters from an alphabet without 0/O/1/I/L.
  code         text not null unique,
  -- Device ids (lib/fingerprint.ts, already a sha256) seen when the owner
  -- opened their invite link. Compared with the friend's device at
  -- qualification. Capped at 10 by the app.
  fingerprints text[] not null default '{}',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ─── Who invited whom ───────────────────────────────────────────────────────
create table if not exists public.friend_referrals (
  id                 uuid primary key default gen_random_uuid(),
  sharer_id          uuid not null references auth.users(id) on delete cascade,
  -- Unique: an account has one inviter, recorded once, never replaced.
  friend_id          uuid not null unique references auth.users(id) on delete cascade,
  code               text not null,
  friend_fingerprint text,
  --   pending      signed up, no qualifying use yet (or held while flagged)
  --   rewarded     both sides credited
  --   friend_only  the sharer had reached the cap; only the friend credited
  --   rejected     an abuse check failed; see reject_reason
  status             text not null default 'pending'
                       check (status in ('pending', 'rewarded', 'friend_only', 'rejected')),
  reject_reason      text,
  qualified_at       timestamptz,
  created_at         timestamptz not null default now(),
  check (sharer_id <> friend_id)
);

create index if not exists friend_referrals_sharer_idx
  on public.friend_referrals (sharer_id, status);

comment on table public.friend_referrals is
  'Friend invites (0078_friend_referrals.sql). Written at sign-up, rewarded on the friend''s first metered use.';

-- ─── Link bonus packs to the referral that earned them ──────────────────────
alter table public.credit_packs
  add column if not exists referral_id uuid references public.friend_referrals(id) on delete set null;

-- Idempotency for free grants, which have no payment intent: one row per
-- (referral, recipient).
create unique index if not exists credit_packs_referral_key
  on public.credit_packs (referral_id, user_id)
  where referral_id is not null;

-- ─── Reward one referral, atomically ────────────────────────────────────────
-- The abuse checks run in the app first (they read flags, resume hashes and
-- device ids). This does the part that must not race: two friends of the same
-- sharer qualifying at once must not both take the last of the cap.
--
-- Returns the referral's status afterwards: 'rewarded' or 'friend_only' when
-- this call paid out, the existing status when it was not pending, or
-- 'missing'.
create or replace function public.reward_friend_referral(
  p_referral_id  uuid,
  p_sharer_grant jsonb,
  p_friend_grant jsonb,
  p_cap          integer
) returns text as $$
declare
  r        public.friend_referrals;
  v_count  integer;
  v_status text;
begin
  select * into r from public.friend_referrals where id = p_referral_id for update;
  if not found then return 'missing'; end if;
  if r.status <> 'pending' then return r.status; end if;

  -- Serialise on the sharer so the count below is stable.
  perform 1 from public.referral_codes where user_id = r.sharer_id for update;

  select count(*) into v_count
    from public.friend_referrals
   where sharer_id = r.sharer_id and status = 'rewarded';

  insert into public.credit_packs (user_id, pack_key, granted, consumed, price_cents, referral_id)
  values (r.friend_id, 'referral_welcome', p_friend_grant, '{}'::jsonb, 0, r.id)
  on conflict (referral_id, user_id) where referral_id is not null do nothing;

  if v_count < p_cap then
    insert into public.credit_packs (user_id, pack_key, granted, consumed, price_cents, referral_id)
    values (r.sharer_id, 'referral_bonus', p_sharer_grant, '{}'::jsonb, 0, r.id)
    on conflict (referral_id, user_id) where referral_id is not null do nothing;
    v_status := 'rewarded';
  else
    v_status := 'friend_only';
  end if;

  update public.friend_referrals
     set status = v_status, qualified_at = now()
   where id = r.id;

  return v_status;
end;
$$ language plpgsql;

alter table public.referral_codes   enable row level security;
alter table public.friend_referrals enable row level security;
