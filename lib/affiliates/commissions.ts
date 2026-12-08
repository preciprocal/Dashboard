// lib/affiliates/commissions.ts
// Creator commissions, written from the Stripe webhook
// (app/api/webhooks/stripe). See supabase/migrations/0073_creator_affiliates.sql.
//
//   invoice.payment_succeeded  one pending commission per paid Pro/Premium
//                              subscription invoice, for the referred user's
//                              first commission_months invoices
//   charge.refunded            a full refund voids it, a partial one shrinks it
//   charge.dispute.created     voids it
//
// Commissions are held 60 days (available_at) and paid by hand from the ERP,
// which sets status 'paid' and payout_id. The app never sets payout_id. A
// refund or dispute on a commission already paid keeps it 'paid' and sets
// voided_at and void_reason, a clawback flag for the owner to act on.
//
// NOTHING in this file may throw into the webhook. Billing has to keep
// working if these tables are missing or a lookup fails, so every export
// catches and logs.
//
// Stripe API "basil" (2025-07-30), stripe-node 18.4: an invoice no longer has
// charge, payment_intent or tax. Tax is the sum of invoice.total_taxes, and
// the charge is found through the invoice's InvoicePayments.
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/supabase/admin';
import { affiliateById, isSelfReferral, profileEmail, recordCodeReferral } from '@/lib/affiliates/referral';

const HOLD_DAYS = 60;
const MAX_PERIODS = 12; // affiliate_commissions.period_index check constraint

const idOf = (x: string | { id: string } | null | undefined) => (typeof x === 'string' ? x : x?.id ?? null);

/** Tax on the invoice, inclusive or exclusive: both are inside amount_paid. */
function taxCents(invoice: Stripe.Invoice): number {
  return (invoice.total_taxes ?? []).reduce((sum, t) => sum + (t.amount ?? 0), 0);
}

/** The charge that paid the invoice, for matching refunds and disputes later. */
async function chargeIdOf(stripe: Stripe, invoiceId: string): Promise<string | null> {
  try {
    const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 10, expand: ['data.payment.payment_intent'] });
    const paid = payments.data.find(p => p.status === 'paid') ?? payments.data[0];
    if (!paid) return null;
    const direct = idOf(paid.payment?.charge as string | Stripe.Charge | undefined);
    if (direct) return direct;
    const pi = paid.payment?.payment_intent;
    return pi && typeof pi === 'object' ? idOf(pi.latest_charge) : null;
  } catch (err) {
    console.error(`[affiliates] could not find the charge for invoice ${invoiceId}:`, err);
    return null;
  }
}

/**
 * The creator whose promotion code is on this invoice, if any. The ERP makes
 * one promotion code per creator on the shared CREATOR10 coupon, so the code
 * (not the coupon) says who it was.
 */
async function creatorFromDiscounts(stripe: Stripe, invoice: Stripe.Invoice): Promise<string | null> {
  if (!invoice.id || !invoice.discounts?.length) return null;
  const full = await stripe.invoices.retrieve(invoice.id, { expand: ['discounts'] });
  for (const d of full.discounts ?? []) {
    if (typeof d === 'string' || 'deleted' in d) continue;
    const promo = idOf(d.promotion_code);
    if (!promo) continue;
    const { data } = await supabaseAdmin.from('affiliates').select('id').eq('stripe_promotion_code_id', promo).maybeSingle();
    if (data?.id) return data.id as string;
  }
  return null;
}

/** Any earlier paid subscription invoice for this customer, other than this one. */
async function paidBefore(stripe: Stripe, customerId: string | null, invoiceId: string): Promise<boolean> {
  if (!customerId) return false;
  for await (const inv of stripe.invoices.list({ customer: customerId, status: 'paid', limit: 100 })) {
    if (inv.id !== invoiceId && inv.amount_paid > 0 && inv.parent?.type === 'subscription_details') return true;
  }
  return false;
}

interface InvoiceContext {
  supabaseUserId: string;
  /** The subscription's plan, from its price (lib/config/stripe-prices.ts). */
  plan: string;
  subscriptionId: string;
}

/** invoice.payment_succeeded. Never throws. */
export async function recordInvoiceCommission(stripe: Stripe, invoice: Stripe.Invoice, ctx: InvoiceContext): Promise<void> {
  try {
    if (!invoice.id || invoice.amount_paid <= 0) return;            // $0 trial / fully discounted
    if (ctx.plan !== 'pro' && ctx.plan !== 'premium') return;      // only paid plans earn
    if (invoice.parent?.type !== 'subscription_details') return;   // never packs or one-off invoices

    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('email, referred_by_affiliate')
      .eq('user_id', ctx.supabaseUserId)
      .maybeSingle();
    if (profErr) throw profErr;
    let affiliateId = (profile?.referred_by_affiliate as string | null) ?? null;
    const email = (profile?.email as string | null) ?? null;

    // A creator code applied outside the app's checkout (the billing portal,
    // or by hand in Stripe) still counts, under the same rule as checkout:
    // the code wins only on the account's first paid invoice.
    const fromCode = await creatorFromDiscounts(stripe, invoice).catch(err => {
      console.error(`[affiliates] discount lookup failed for ${invoice.id}:`, err);
      return null;
    });
    if (fromCode && fromCode !== affiliateId) {
      const { count } = await supabaseAdmin
        .from('affiliate_commissions')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', ctx.supabaseUserId);
      const coded = await affiliateById(fromCode);
      if (
        (count ?? 0) === 0 && coded?.status === 'approved' &&
        !isSelfReferral(coded, { supabaseUserId: ctx.supabaseUserId, email }) &&
        !(await paidBefore(stripe, idOf(invoice.customer), invoice.id))
      ) {
        await recordCodeReferral(ctx.supabaseUserId, fromCode);
        affiliateId = fromCode;
      }
    }
    if (!affiliateId) return;

    const affiliate = await affiliateById(affiliateId);
    if (!affiliate || affiliate.status !== 'approved') return;      // paused earns nothing
    if (isSelfReferral(affiliate, { supabaseUserId: ctx.supabaseUserId, email: email ?? (await profileEmail(ctx.supabaseUserId)) })) return;

    const { count, error: countErr } = await supabaseAdmin
      .from('affiliate_commissions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', ctx.supabaseUserId)
      .eq('affiliate_id', affiliate.id)
      .neq('status', 'void');
    if (countErr) throw countErr;
    const earned = count ?? 0;
    const months = Math.min(Number(affiliate.commission_months) || 0, MAX_PERIODS);
    if (earned >= months) return;

    const paidCents = invoice.amount_paid - taxCents(invoice);
    if (paidCents <= 0) return;
    const rate = Number(affiliate.commission_rate);
    if (!(rate > 0)) return;
    const commissionCents = Math.round(rate * paidCents);

    const paidAt = (invoice.status_transitions?.paid_at ?? Math.floor(Date.now() / 1000)) * 1000;
    const { error: insErr } = await supabaseAdmin.from('affiliate_commissions').upsert({
      affiliate_id: affiliate.id,
      user_id: ctx.supabaseUserId,
      stripe_invoice_id: invoice.id,
      stripe_charge_id: await chargeIdOf(stripe, invoice.id),
      stripe_subscription_id: ctx.subscriptionId,
      invoice_paid_cents: paidCents,
      commission_cents: commissionCents,
      currency: invoice.currency ?? 'usd',
      period_index: earned + 1,
      status: 'pending',
      available_at: new Date(paidAt + HOLD_DAYS * 86_400_000).toISOString(),
    }, { onConflict: 'stripe_invoice_id', ignoreDuplicates: true });
    if (insErr) throw insErr;
    console.log(`[affiliates] commission ${commissionCents}c for affiliate ${affiliate.id} on ${invoice.id} (period ${earned + 1})`);
  } catch (err) {
    console.error(`[affiliates] commission for invoice ${invoice.id} not recorded:`, err);
  }
}

interface CommissionRow {
  id: string;
  affiliate_id: string;
  status: 'pending' | 'paid' | 'void';
  invoice_paid_cents: number;
  commission_cents: number;
}

async function commissionsForCharge(chargeId: string): Promise<CommissionRow[]> {
  const { data, error } = await supabaseAdmin
    .from('affiliate_commissions')
    .select('id, affiliate_id, status, invoice_paid_cents, commission_cents')
    .eq('stripe_charge_id', chargeId);
  if (error) throw error;
  return (data ?? []) as CommissionRow[];
}

/** Already paid out: flagged for clawback, status left 'paid'. */
async function flagPaid(rows: CommissionRow[], chargeId: string, reason: 'refund' | 'dispute') {
  const ids = rows.filter(r => r.status === 'paid').map(r => r.id);
  if (!ids.length) return;
  console.warn(`[affiliates] ${reason} on charge ${chargeId} after commission(s) ${ids.join(', ')} were paid out; flagged for clawback`);
  const { error } = await supabaseAdmin
    .from('affiliate_commissions')
    .update({ voided_at: new Date().toISOString(), void_reason: reason })
    .in('id', ids)
    .eq('status', 'paid')
    .is('voided_at', null);
  if (error) throw error;
}

async function voidPending(rows: CommissionRow[], reason: 'refund' | 'dispute') {
  const ids = rows.filter(r => r.status === 'pending').map(r => r.id);
  if (!ids.length) return;
  const { error } = await supabaseAdmin
    .from('affiliate_commissions')
    .update({ status: 'void', void_reason: reason, voided_at: new Date().toISOString() })
    .in('id', ids)
    .eq('status', 'pending');
  if (error) throw error;
  console.log(`[affiliates] voided ${ids.length} commission(s) for ${reason}`);
}

/**
 * charge.refunded. A full refund voids the pending commission; a partial one
 * scales it to the share of the charge that was kept. amount_refunded is the
 * running total, so a redelivery or a second partial refund lands on the
 * same answer. Never throws.
 */
export async function adjustCommissionForRefund(charge: Stripe.Charge): Promise<void> {
  try {
    const rows = await commissionsForCharge(charge.id);
    if (!rows.length) return;
    await flagPaid(rows, charge.id, 'refund');

    if (charge.refunded || charge.amount_refunded >= charge.amount) {
      await voidPending(rows, 'refund');
      return;
    }
    if (charge.amount <= 0 || charge.amount_refunded <= 0) return;
    const kept = (charge.amount - charge.amount_refunded) / charge.amount;
    for (const r of rows.filter(x => x.status === 'pending')) {
      const { data: a } = await supabaseAdmin.from('affiliates').select('commission_rate').eq('id', r.affiliate_id).maybeSingle();
      const rate = Number(a?.commission_rate);
      // The full commission, recomputed so repeated partial refunds do not compound.
      const full = rate > 0 ? Math.round(rate * r.invoice_paid_cents) : r.commission_cents;
      const next = Math.min(r.commission_cents, Math.max(0, Math.round(full * kept)));
      if (next === r.commission_cents) continue;
      const { error } = await supabaseAdmin
        .from('affiliate_commissions')
        .update({ commission_cents: next })
        .eq('id', r.id)
        .eq('status', 'pending');
      if (error) throw error;
      console.log(`[affiliates] commission ${r.id} reduced to ${next}c after a partial refund`);
    }
  } catch (err) {
    console.error(`[affiliates] refund adjustment for charge ${charge.id} failed:`, err);
  }
}

/** charge.dispute.created. Voids the pending commission. Never throws. */
export async function voidCommissionForDispute(dispute: Stripe.Dispute): Promise<void> {
  const chargeId = idOf(dispute.charge);
  if (!chargeId) return;
  try {
    const rows = await commissionsForCharge(chargeId);
    if (!rows.length) return;
    await flagPaid(rows, chargeId, 'dispute');
    await voidPending(rows, 'dispute');
  } catch (err) {
    console.error(`[affiliates] dispute void for charge ${chargeId} failed:`, err);
  }
}
