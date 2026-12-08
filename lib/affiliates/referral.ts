// lib/affiliates/referral.ts
// Who referred an account: the creator affiliate program's lookup and
// attribution rules (supabase/migrations/0073_creator_affiliates.sql).
//
//   Link  preciprocal.com/?ref=<slug> (the landing site passes pr_ref on to
//         the app) or app.preciprocal.com/sign-up?ref=<slug>. Recorded once,
//         at sign-up, and never replaces an earlier referrer.
//   Code  the creator's promotion code at checkout. Replaces a link referral,
//         but only while the account has never paid a subscription invoice:
//         after the first paid invoice the referrer is locked.
//
// A creator never earns from their own account (same user, or same email).
// Server only: every read goes through the service role.
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/supabase/admin';

export interface Affiliate {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'paused';
  name: string;
  email: string;
  slug: string | null;
  code: string | null;
  stripe_promotion_code_id: string | null;
  user_id: string | null;
  commission_rate: number | string;
  commission_months: number;
}

const COLUMNS = 'id, status, name, email, slug, code, stripe_promotion_code_id, user_id, commission_rate, commission_months';

/** Slugs are lower-case letters, digits, hyphens and underscores. */
export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Promotion codes are upper-case letters and digits (Stripe allows a little more). */
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,63}$/;

export function normaliseSlug(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().toLowerCase();
  return SLUG_RE.test(s) ? s : null;
}

export function normaliseCode(raw: string | null | undefined): string | null {
  const c = (raw ?? '').trim().toUpperCase();
  return CODE_RE.test(c) ? c : null;
}

async function findOne(column: 'slug' | 'code' | 'id', value: string): Promise<Affiliate | null> {
  const { data, error } = await supabaseAdmin.from('affiliates').select(COLUMNS).eq(column, value).maybeSingle();
  if (error) {
    // Includes the table not existing yet: the program is simply off.
    console.error(`[affiliates] lookup by ${column} failed:`, error.message);
    return null;
  }
  return (data as Affiliate | null) ?? null;
}

/** An approved creator by link slug, or null. */
export async function approvedBySlug(raw: string | null | undefined): Promise<Affiliate | null> {
  const slug = normaliseSlug(raw);
  if (!slug) return null;
  const a = await findOne('slug', slug);
  return a?.status === 'approved' ? a : null;
}

/** An approved creator by checkout code, or null. */
export async function approvedByCode(raw: string | null | undefined): Promise<Affiliate | null> {
  const code = normaliseCode(raw);
  if (!code) return null;
  const a = await findOne('code', code);
  return a?.status === 'approved' ? a : null;
}

export async function affiliateById(id: string): Promise<Affiliate | null> {
  return findOne('id', id);
}

/** True when the creator would be referring their own account. */
export function isSelfReferral(a: Pick<Affiliate, 'user_id' | 'email'>, user: { supabaseUserId: string; email: string | null }): boolean {
  if (a.user_id && a.user_id === user.supabaseUserId) return true;
  const mine = (user.email ?? '').trim().toLowerCase();
  return !!mine && a.email.trim().toLowerCase() === mine;
}

/** The account's email from profiles, for the self-referral check. */
export async function profileEmail(supabaseUserId: string): Promise<string | null> {
  const { data } = await supabaseAdmin.from('profiles').select('email').eq('user_id', supabaseUserId).maybeSingle();
  return (data?.email as string | undefined) ?? null;
}

/**
 * Whether the account has ever paid a subscription invoice (amount > 0).
 *
 * Asked of Stripe, not of subscriptions.last_payment_at: the webhook sets
 * last_payment_at on every succeeded invoice, including the $0 invoice that
 * opens a student trial, so it cannot tell "paid" from "trial started". A
 * commission row is also proof, and is checked first because it is cheaper.
 * Any doubt (Stripe unreachable) answers true, which keeps the existing
 * referrer: locking is the safe direction.
 */
export async function hasPaidSubscriptionInvoice(stripe: Stripe, supabaseUserId: string, customerId: string | null): Promise<boolean> {
  if (!supabaseUserId) return false; // signed out: checked again at checkout
  const { count } = await supabaseAdmin
    .from('affiliate_commissions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', supabaseUserId);
  if ((count ?? 0) > 0) return true;
  if (!customerId) return false;
  try {
    for await (const inv of stripe.invoices.list({ customer: customerId, status: 'paid', limit: 100 })) {
      if (inv.amount_paid > 0 && inv.parent?.type === 'subscription_details') return true;
    }
    return false;
  } catch (err) {
    console.error('[affiliates] paid-invoice check failed, treating as paid:', err);
    return true;
  }
}

/**
 * Link referral at sign-up. Only fills an empty referrer; never throws.
 * Returns whether the account was attributed.
 */
export async function recordLinkReferral(supabaseUserId: string, rawSlug: string | null | undefined): Promise<boolean> {
  try {
    const a = await approvedBySlug(rawSlug);
    if (!a) return false;
    if (isSelfReferral(a, { supabaseUserId, email: await profileEmail(supabaseUserId) })) return false;
    const { data, error } = await supabaseAdmin
      .from('profiles')
      .update({ referred_by_affiliate: a.id, referred_at: new Date().toISOString(), referral_via: 'link' })
      .eq('user_id', supabaseUserId)
      .is('referred_by_affiliate', null)
      .select('user_id');
    if (error) throw error;
    return (data?.length ?? 0) > 0;
  } catch (err) {
    console.error('[affiliates] link referral failed:', err);
    return false;
  }
}

/**
 * Code referral at checkout. The caller has already checked that the account
 * has never paid, so this may replace a link referral. Never throws.
 */
export async function recordCodeReferral(supabaseUserId: string, affiliateId: string): Promise<void> {
  try {
    const { error } = await supabaseAdmin
      .from('profiles')
      .update({ referred_by_affiliate: affiliateId, referred_at: new Date().toISOString(), referral_via: 'code' })
      .eq('user_id', supabaseUserId);
    if (error) throw error;
  } catch (err) {
    console.error('[affiliates] code referral failed:', err);
  }
}

export type CreatorCodeCheck =
  | { ok: true; affiliate: Affiliate }
  | { ok: false; error: string };

/**
 * Everything a creator code must pass before it is applied at checkout.
 * `customerId` may be null for an account that has never had a Stripe
 * customer, which by definition has never paid.
 */
export async function checkCreatorCode(
  stripe: Stripe,
  rawCode: string,
  user: { supabaseUserId: string; email: string | null },
  customerId: string | null,
): Promise<CreatorCodeCheck | null> {
  const a = await approvedByCode(rawCode);
  if (!a) return null; // not a creator code
  if (!a.stripe_promotion_code_id) {
    console.error(`[affiliates] approved creator ${a.id} has no Stripe promotion code yet`);
    return { ok: false, error: "This creator code isn't active yet. Please try again later." };
  }
  if (isSelfReferral(a, user)) {
    return { ok: false, error: "You can't use your own creator code." };
  }
  if (await hasPaidSubscriptionInvoice(stripe, user.supabaseUserId, customerId)) {
    return { ok: false, error: 'Creator codes are for your first paid month only.' };
  }
  return { ok: true, affiliate: a };
}

/** Creator codes take 10% off the first paid month (the CREATOR10 coupon). */
export const CREATOR_DISCOUNT_PERCENT = 10;
