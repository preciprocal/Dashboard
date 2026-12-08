// lib/affiliates/creator.ts
// The signed-in creator's own affiliate row and numbers, for the /creator
// page (app/api/creator) and the sidebar entry (getCurrentUser).
//
// A creator is found by account first, then by email: the ERP approves an
// application by email, and the first time that person signs in here the
// row is linked to their account (affiliates.user_id). A row already linked
// to a different account is not shown to this one.
import { supabaseAdmin } from '@/supabase/admin';

export interface CreatorRow {
  id: string;
  name: string;
  slug: string | null;
  code: string | null;
  user_id: string | null;
  commission_rate: number | string;
  commission_months: number;
}

const COLUMNS = 'id, name, slug, code, user_id, commission_rate, commission_months';

/** The approved creator behind this account, or null. Never throws. */
export async function creatorForUser(supabaseUserId: string, email: string | null, opts: { link?: boolean } = {}): Promise<CreatorRow | null> {
  try {
    const { data: byUser, error } = await supabaseAdmin
      .from('affiliates').select(COLUMNS)
      .eq('user_id', supabaseUserId).eq('status', 'approved')
      .limit(1).maybeSingle();
    if (error) throw error;
    if (byUser) return byUser as CreatorRow;

    const mail = (email ?? '').trim().toLowerCase();
    if (!mail) return null;
    const { data: byEmail, error: emailErr } = await supabaseAdmin
      .from('affiliates').select(COLUMNS)
      .eq('email', mail).eq('status', 'approved').is('user_id', null)
      .limit(1).maybeSingle();
    if (emailErr) throw emailErr;
    if (!byEmail) return null;

    if (opts.link) {
      const { error: linkErr } = await supabaseAdmin
        .from('affiliates')
        .update({ user_id: supabaseUserId, updated_at: new Date().toISOString() })
        .eq('id', byEmail.id).is('user_id', null);
      if (linkErr) console.error('[affiliates] could not link creator to account:', linkErr.message);
      else byEmail.user_id = supabaseUserId;
    }
    return byEmail as CreatorRow;
  } catch (err) {
    // Includes the tables not existing yet.
    console.error('[affiliates] creator lookup failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface CreatorStats {
  link: string | null;
  code: string | null;
  ratePercent: number;
  months: number;
  clicks: number;
  signups: number;
  payingUsers: number;
  currency: string;
  pendingCents: number;
  readyCents: number;
  paidCents: number;
  recent: {
    id: string;
    month: string;          // ISO date of the invoice's commission
    user: string;           // "User 3": numbered by first commission, no names
    period: number;
    planCents: number;
    commissionCents: number;
    status: 'pending' | 'ready' | 'paid' | 'void';
  }[];
}

interface CommissionRow {
  id: string;
  // Null once the referred account is deleted (0074): the earning stays.
  user_id: string | null;
  status: 'pending' | 'paid' | 'void';
  invoice_paid_cents: number;
  commission_cents: number;
  currency: string;
  period_index: number;
  available_at: string;
  created_at: string;
  payout_id: string | null;
}

const LINK_BASE = 'https://preciprocal.com/?ref=';

export async function creatorStats(a: CreatorRow): Promise<CreatorStats> {
  const [clicks, signups, commissions, payouts] = await Promise.all([
    supabaseAdmin.from('affiliate_clicks').select('id', { count: 'exact', head: true }).eq('affiliate_id', a.id),
    supabaseAdmin.from('profiles').select('user_id', { count: 'exact', head: true }).eq('referred_by_affiliate', a.id),
    supabaseAdmin.from('affiliate_commissions')
      .select('id, user_id, status, invoice_paid_cents, commission_cents, currency, period_index, available_at, created_at, payout_id')
      .eq('affiliate_id', a.id)
      .order('created_at', { ascending: true })
      .limit(5000),
    supabaseAdmin.from('affiliate_payouts').select('amount_cents').eq('affiliate_id', a.id).limit(5000),
  ]);
  for (const r of [clicks, signups, commissions, payouts]) if (r.error) throw r.error;

  const rows = (commissions.data ?? []) as CommissionRow[];
  const now = Date.now();
  const live = rows.filter(r => r.status !== 'void');
  // The ERP's definition: pending, past the hold, not yet in a payout.
  const isReady = (r: CommissionRow) => r.status === 'pending' && Date.parse(r.available_at) <= now && !r.payout_id;

  // Stable, anonymous numbering: the order each user first earned.
  const userNo = new Map<string, number>();
  for (const r of rows) if (r.user_id && !userNo.has(r.user_id)) userNo.set(r.user_id, userNo.size + 1);

  return {
    link: a.slug ? `${LINK_BASE}${encodeURIComponent(a.slug)}` : null,
    code: a.code,
    ratePercent: Math.round(Number(a.commission_rate) * 1000) / 10,
    months: Number(a.commission_months),
    clicks: clicks.count ?? 0,
    signups: signups.count ?? 0,
    // A deleted account still counts in earnings, not as a paying user.
    payingUsers: new Set(live.map(r => r.user_id).filter(Boolean)).size,
    currency: rows[0]?.currency ?? 'usd',
    pendingCents: rows.filter(r => r.status === 'pending' && Date.parse(r.available_at) > now).reduce((s, r) => s + r.commission_cents, 0),
    readyCents: rows.filter(isReady).reduce((s, r) => s + r.commission_cents, 0),
    paidCents: ((payouts.data ?? []) as { amount_cents: number }[]).reduce((s, p) => s + (p.amount_cents ?? 0), 0),
    recent: rows.slice(-25).reverse().map(r => ({
      id: r.id,
      month: r.created_at,
      user: r.user_id ? `User ${userNo.get(r.user_id)}` : 'Deleted account',
      period: r.period_index,
      planCents: r.invoice_paid_cents,
      commissionCents: r.commission_cents,
      status: r.status === 'pending' && isReady(r) ? 'ready' : r.status,
    })),
  };
}
