// lib/email/new-year-pro.ts
//
// The New Year email: a free January of Pro, granted only when the reader
// clicks Claim (app/(root)/new-year/page.tsx -> app/api/new-year-pro/claim).
// Sent once by app/api/cron/new-year-pro on January 1. Gated by the
// productUpdates preference like the other announcement emails.
//
// email_sends carries everything, so the campaign needs no migration:
//   new_year_pro_2027          the email, one row per recipient
//   new_year_pro_2027_test     a test copy, never counted as the real send
//   new_year_pro_2027_claimed  the claim. Its resend_id is
//                              "new_year_pro_2027_claimed:<user id>", and
//                              resend_id is the table's primary key, so an
//                              account can only ever claim once.
//
// Pro comes from subscriptions.status = 'trialing' with trial_ends_at, the
// same mechanism as the no-card student month: lib/ai/usage-guard.ts drops
// the account back to Free once trial_ends_at passes, with no cron.

import { createHmac, timingSafeEqual } from 'crypto';
import { Resend } from 'resend';
import { supabaseAdmin } from '@/supabase/admin';
import { renderEmail, renderText } from '@/lib/email/layout';
import { SENDER_FROM, SENDER_REPLY_TO, senderSignature } from '@/lib/email/sender';
import { emailAppUrl } from '@/lib/email/app-url';
import { unsubscribeFooterHtml, unsubscribeFooterText, unsubscribeHeaders } from '@/lib/email/unsubscribe';
import { recordEmailSend } from '@/lib/email/track';
import { planFeatureLines } from '@/lib/config/plan-features';

export const NEW_YEAR = {
  id: 'new_year_pro_2027',
  testType: 'new_year_pro_2027_test',
  claimType: 'new_year_pro_2027_claimed',
  /** Claims open with the email. */
  opensAt: Date.parse('2027-01-01T00:00:00Z'),
  /** End of January 31 in Pacific time. Pro ends here and claims close. */
  proUntil: Date.parse('2027-02-01T08:00:00Z'),
} as const;

/** The claim row's key: one per account, enforced by email_sends' primary key. */
export const claimKey = (userId: string) => `${NEW_YEAR.claimType}:${userId}`;

export const claimWindow = (now = Date.now()): 'early' | 'open' | 'ended' =>
  now < NEW_YEAR.opensAt ? 'early' : now >= NEW_YEAR.proUntil ? 'ended' : 'open';

// ─── The claim link ─────────────────────────────────────────────────────────
// Signed like the unsubscribe links (lib/email/unsubscribe.ts): an HMAC of the
// campaign and the user id under CRON_SECRET. The link alone grants nothing:
// the claim also needs that same user signed in, so a forwarded email cannot
// be claimed by whoever it was forwarded to.

function sign(userId: string, key: string): string {
  return createHmac('sha256', key).update(`claim:${NEW_YEAR.id}:${userId}`).digest('hex').slice(0, 32);
}

export function verifyClaimToken(userId: string, token: string): boolean {
  const key = process.env.CRON_SECRET;
  if (!key) return false;
  const a = Buffer.from(sign(userId, key));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Null without CRON_SECRET: the campaign refuses to send unclaimable emails. */
export function claimUrl(userId: string): string | null {
  const key = process.env.CRON_SECRET;
  if (!key) return null;
  const params = new URLSearchParams({ u: userId, t: sign(userId, key) });
  return `${emailAppUrl()}/new-year?${params}`;
}

// ─── The email ──────────────────────────────────────────────────────────────

export type NewYearEmail = { subject: string; html: string; text: string };

const SUBJECT = 'Happy New Year! January of Pro is on us';
const HEADING = 'Happy New Year from all of us';

/**
 * What Pro gives, from the live plan limits (lib/config/usage-limits.ts), so
 * the email can never promise more than the plan does. Unlimited lines are
 * left out because Free has them too.
 */
function proLines(): string[] {
  const free = new Map(planFeatureLines('free').map(l => [l.feature, l.text]));
  return planFeatureLines('pro')
    .filter(l => l.text !== free.get(l.feature))
    .slice(0, 6)
    .map(l => l.text);
}

export function buildNewYearEmail(claimLink: string, unsubscribeUrl: string): NewYearEmail {
  const paragraphs = [
    'Hi there,',
    'Thank you for being part of Preciprocal this year. Job hunting asks a lot of patience, and we hope 2027 is the year it pays off for you.',
    'To start the year well, we would like to give you all of January on Pro, free. Click the button below to claim it. There is no card to add and nothing to cancel: on January 31 your account simply goes back to Free, and everything you made stays yours.',
  ];
  const lines = proLines();
  const closing = 'The offer is open until January 31, and it only starts when you click Claim.';
  const cta = { label: 'Claim your free January of Pro', url: claimLink };
  const signature = senderSignature('Questions? Just reply to this email. We read every message.');
  const footerNote = 'You are receiving this because you have a Preciprocal account. We send announcements like this only a few times a year.';

  const html = renderEmail({
    preheader: 'A small gift for the new year: every Pro feature, free for all of January. No card needed.',
    eyebrow: 'Happy New Year',
    heading: HEADING,
    paragraphs,
    panel: { title: 'Your January on Pro', rows: [{ label: 'Pro includes', items: lines }] },
    closing,
    cta,
    signature,
    footerNote,
    footerExtraHtml: unsubscribeFooterHtml(unsubscribeUrl, 'productUpdates'),
    campaign: NEW_YEAR.id,
  });
  const text = renderText({
    heading: HEADING,
    paragraphs,
    panel: { title: 'Your January on Pro', lines },
    closing,
    cta,
    signature,
    footerNote: `${footerNote}\n${unsubscribeFooterText(unsubscribeUrl, 'productUpdates')}`,
    campaign: NEW_YEAR.id,
  });
  return { subject: SUBJECT, html, text };
}

const resend = new Resend(process.env.RESEND_API_KEY);

/** True when Resend accepted it. Logged to email_sends so a rerun skips this user. */
export async function sendNewYearEmail(
  to: string,
  userId: string,
  email: NewYearEmail,
  unsubscribeUrl: string,
  opts: { test?: boolean } = {},
): Promise<boolean> {
  const subject = opts.test ? `[Test] ${email.subject}` : email.subject;
  const { data, error } = await resend.emails.send({
    from: SENDER_FROM,
    to,
    replyTo: SENDER_REPLY_TO,
    subject,
    html: email.html,
    text: email.text,
    headers: unsubscribeHeaders(unsubscribeUrl),
  });
  if (error) {
    console.error('❌ New Year email not sent:', error.message);
    return false;
  }
  await recordEmailSend({ resendId: data?.id, userId, emailType: opts.test ? NEW_YEAR.testType : NEW_YEAR.id, subject });
  return true;
}

// ─── The claim ──────────────────────────────────────────────────────────────

export type ClaimResult =
  | { status: 'claimed'; proUntil: string }
  | { status: 'already_claimed'; proUntil: string }
  | { status: 'already_pro'; proUntil: string | null }
  | { status: 'early' | 'ended' };

type SubRow = { plan: string | null; status: string | null; stripe_subscription_id: string | null; trial_ends_at: string | null };

/** A Stripe subscription that still grants a plan. Never touched here. */
const PAID_STATUSES = new Set(['active', 'trialing', 'past_due']);

export async function claimNewYearPro(userId: string, now = Date.now()): Promise<ClaimResult> {
  const window = claimWindow(now);
  if (window !== 'open') return { status: window };
  const until = new Date(NEW_YEAR.proUntil).toISOString();

  const { data: existing } = await supabaseAdmin
    .from('email_sends').select('resend_id').eq('resend_id', claimKey(userId)).maybeSingle();
  if (existing) return { status: 'already_claimed', proUntil: until };

  const { data: sub, error: readErr } = await supabaseAdmin
    .from('subscriptions')
    .select('plan, status, stripe_subscription_id, trial_ends_at')
    .eq('user_id', userId)
    .maybeSingle<SubRow>();
  if (readErr) throw readErr;

  // A real subscription, or a trial that already runs past January: leave it.
  // Nothing is recorded, so this is not counted as a claim.
  if (sub?.stripe_subscription_id && PAID_STATUSES.has(sub.status ?? '')) {
    return { status: 'already_pro', proUntil: null };
  }
  const trialEnd = sub?.status === 'trialing' && sub.trial_ends_at ? Date.parse(sub.trial_ends_at) : 0;
  if (trialEnd >= NEW_YEAR.proUntil) return { status: 'already_pro', proUntil: sub!.trial_ends_at };
  // Pro granted by hand (status active, no Stripe, no end date) already has it.
  if (sub && (sub.plan === 'pro' || sub.plan === 'premium') && sub.status === 'active' && !sub.stripe_subscription_id) {
    return { status: 'already_pro', proUntil: null };
  }

  // Record the claim first. The primary key makes this the one write two
  // simultaneous clicks cannot both win.
  const { error: claimErr } = await supabaseAdmin.from('email_sends').insert({
    resend_id: claimKey(userId),
    user_id: userId,
    email_type: NEW_YEAR.claimType,
    subject: 'Claimed: free January of Pro',
  });
  if (claimErr) {
    if (claimErr.code === '23505') return { status: 'already_claimed', proUntil: until };
    throw claimErr;
  }

  // A student month still running keeps its plan and only gets a later end.
  const patch = trialEnd > now
    ? { trial_ends_at: until, current_period_end: until, updated_at: new Date(now).toISOString() }
    : { plan: 'pro', status: 'trialing', trial_ends_at: until, current_period_end: until, updated_at: new Date(now).toISOString() };

  const write = sub
    ? await supabaseAdmin.from('subscriptions').update(patch).eq('user_id', userId)
    : await supabaseAdmin.from('subscriptions').insert({ user_id: userId, ...patch });
  if (write.error) {
    // Undo the claim so the person can try again rather than be stuck with a
    // claim that granted nothing.
    await supabaseAdmin.from('email_sends').delete().eq('resend_id', claimKey(userId));
    throw write.error;
  }
  return { status: 'claimed', proUntil: until };
}

/** Accounts that claimed, for lib/student/month-ending.ts to leave out. */
export async function newYearClaimers(userIds: string[]): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const { data } = await supabaseAdmin
    .from('email_sends').select('user_id').eq('email_type', NEW_YEAR.claimType).in('user_id', userIds);
  return new Set((data ?? []).map(r => r.user_id as string));
}
