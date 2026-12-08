-- 0074_affiliate_commissions_unlink.sql
-- Deleting a referred account keeps its commission records, unlinked.
--
-- 0073 made affiliate_commissions.user_id NOT NULL with a plain foreign key
-- to profiles(user_id), so deleting the profile of a referred user who had
-- earned a creator anything failed. The owner chose to keep the records: the
-- creator's earnings, payouts and clawback flags stay, and the row simply no
-- longer points at a person.
--
-- The app copes with a null user_id: the webhook only looks commissions up by
-- a live user id or by charge id, and the /creator page counts an unlinked
-- row in earnings but not as a paying user, labelled "Deleted account".

alter table public.affiliate_commissions
  alter column user_id drop not null;

alter table public.affiliate_commissions
  drop constraint if exists affiliate_commissions_user_id_fkey;

alter table public.affiliate_commissions
  add constraint affiliate_commissions_user_id_fkey
  foreign key (user_id) references public.profiles(user_id) on delete set null;
