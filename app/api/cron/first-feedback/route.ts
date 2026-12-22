// app/api/cron/first-feedback/route.ts
// Sends the one-time "Your experience with Preciprocal so far" email from
// Francesca (lib/email/first-feedback.ts) to new users who have tried
// something. Triggered daily at 13:00 UTC (8:00 AM US Eastern in winter) by
// the Vercel cron in vercel.json, so it lands the morning after sign-up.
//
// ─── Who gets one ───────────────────────────────────────────────────────────
//   - created on or after ROLLOUT_AT: the users before it were written to by
//     hand, and an older account getting this out of nowhere reads as spam
//   - account 16 hours to 7 days old: the morning after sign-up, and never
//     a week later when "so far" no longer makes sense
//   - welcome email was sent, which only happens once the address is verified
//   - not opted out of next-step emails. A permanent bounce or spam report
//     switches that off too (app/api/webhooks/resend), so those are skipped
//   - used the Chrome extension (extension version) or tried at least one
//     feature (version about the earliest one). Tried nothing: no email
//   - no other email from us in the last 24 hours, the welcome email aside.
//     They are picked up on a later morning inside the 7 days instead
//   - on Mondays, nobody with a tracked application: the weekly digest goes
//     to them an hour later, and two emails in one morning is one too many
//   - at most ONE ever, claimed atomically on profiles (migration 0076)
//     before sending, and at most MAX_PER_RUN per run as a safety net
//
// ?dry=1 lists who would get which version (user ids only) without sending
// or claiming. ?user=<uuid> limits a run to one account.
import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { supabaseAdmin } from '@/supabase/admin';
import { unsubscribeUrl } from '@/lib/email/unsubscribe';
import { sendFirstFeedbackEmail, type FirstFeedbackVariant } from '@/lib/email/first-feedback';

export const runtime = 'nodejs';
export const maxDuration = 300;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ROLLOUT_AT = '2026-12-21T03:00:00Z';
const MIN_ACCOUNT_AGE_MS = 16 * HOUR_MS;
const MAX_ACCOUNT_AGE_MS = 7 * DAY_MS;
const MAX_PER_RUN = 200;

/** Same check as the other crons: fails closed without CRON_SECRET. */
function isAuthorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get('authorization') ?? '');
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

function onlyUser(req: NextRequest): Record<string, string> {
  const id = req.nextUrl.searchParams.get('user') ?? '';
  return /^[0-9a-f-]{36}$/i.test(id) ? { user_id: id } : {};
}

type Feature = Exclude<FirstFeedbackVariant, 'extension'>;

async function earliestCreatedAt(
  table: string,
  userId: string,
  filter?: { column: string; value: boolean },
): Promise<string | null> {
  let q = supabaseAdmin.from(table).select('created_at').eq('user_id', userId);
  if (filter) q = q.eq(filter.column, filter.value);
  const { data } = await q.order('created_at', { ascending: true }).limit(1).maybeSingle();
  return (data?.created_at as string | undefined) ?? null;
}

/**
 * Which version this user gets, or null when they have tried nothing.
 * The extension wins over everything; otherwise the earliest feature used.
 * Same tables as the activation cron's notion of "used".
 */
async function pickVariant(userId: string): Promise<FirstFeedbackVariant | null> {
  const { data: ext } = await supabaseAdmin
    .from('extension_events').select('id').eq('user_id', userId).limit(1).maybeSingle();
  if (ext) return 'extension';

  const sources: [Feature, Promise<string | null>][] = [
    ['resume', earliestCreatedAt('resumes', userId)],
    // A finished interview, not an opened setup screen, same as activation.
    ['interview', earliestCreatedAt('interviews', userId, { column: 'finalized', value: true })],
    ['coverLetter', earliestCreatedAt('cover_letters', userId)],
    ['tracker', earliestCreatedAt('job_applications', userId)],
    ['planner', earliestCreatedAt('interview_plans', userId)],
    ['debrief', earliestCreatedAt('interview_debriefs', userId)],
    ['linkedin', earliestCreatedAt('linkedin_optimizations', userId)],
    ['contacts', earliestCreatedAt('contact_searches', userId)],
  ];
  const stamps = await Promise.all(sources.map(([, p]) => p));

  let first: Feature | null = null;
  let firstAt = Infinity;
  for (let i = 0; i < sources.length; i++) {
    const at = stamps[i] ? Date.parse(stamps[i] as string) : NaN;
    if (at < firstAt) { first = sources[i][0]; firstAt = at; }
  }
  return first;
}

/** Any email from us in the window other than the welcome email. */
async function emailedRecently(userId: string, sinceIso: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('email_sends').select('resend_id')
    .eq('user_id', userId).neq('email_type', 'welcome').gte('sent_at', sinceIso)
    .limit(1).maybeSingle();
  return Boolean(data);
}

async function hasTrackedApplication(userId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('job_applications').select('id').eq('user_id', userId).limit(1).maybeSingle();
  return Boolean(data);
}

export async function GET(req: NextRequest) {
  if (!isAuthorised(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = Date.now();
  const dry = req.nextUrl.searchParams.get('dry') === '1';
  const scope = onlyUser(req);
  const iso = (ms: number) => new Date(ms).toISOString();
  const oldest = Math.max(Date.parse(ROLLOUT_AT), now - MAX_ACCOUNT_AGE_MS);
  const isDigestMorning = new Date(now).getUTCDay() === 1;

  let considered = 0, sent = 0, skippedNothing = 0, skippedRecent = 0, skippedDigest = 0, failed = 0;
  const wouldSend: { userId: string; variant: FirstFeedbackVariant }[] = [];

  try {
    const { data: candidates, error } = await supabaseAdmin
      .from('profiles')
      .select('user_id, name, email')
      .is('first_feedback_email_sent_at', null)
      .eq('activation_email_opt_out', false)
      .not('welcome_email_sent_at', 'is', null)
      .not('email', 'is', null)
      .gte('created_at', iso(oldest))
      .lte('created_at', iso(now - MIN_ACCOUNT_AGE_MS))
      .match(scope)
      .order('created_at', { ascending: true })
      .limit(2000);
    if (error) throw error;

    for (const profile of candidates ?? []) {
      if (sent + wouldSend.length >= MAX_PER_RUN) break;
      const userId = profile.user_id as string;
      const email = profile.email as string | null;
      if (!email) continue;
      considered += 1;

      try {
        const variant = await pickVariant(userId);
        if (!variant) { skippedNothing += 1; continue; }
        if (await emailedRecently(userId, iso(now - DAY_MS))) { skippedRecent += 1; continue; }
        if (isDigestMorning && await hasTrackedApplication(userId)) { skippedDigest += 1; continue; }

        if (dry) { wouldSend.push({ userId, variant }); continue; }

        // The claim: only one caller can move the column off null. The opt-out
        // is checked again here in case they unsubscribed during the run.
        const claimedAt = new Date().toISOString();
        const { data: claimed, error: claimErr } = await supabaseAdmin
          .from('profiles')
          .update({ first_feedback_email_sent_at: claimedAt })
          .eq('user_id', userId)
          .is('first_feedback_email_sent_at', null)
          .eq('activation_email_opt_out', false)
          .select('user_id');
        if (claimErr) throw claimErr;
        if (!claimed || claimed.length === 0) continue;

        const ok = await sendFirstFeedbackEmail({
          userId,
          email,
          name: profile.name as string | null,
          variant,
          unsubscribeUrl: unsubscribeUrl(userId, 'activation'),
        });

        if (ok) {
          sent += 1;
        } else {
          failed += 1;
          // Give the claim back so an outage does not cost them the email,
          // but only if it is still ours.
          await supabaseAdmin
            .from('profiles')
            .update({ first_feedback_email_sent_at: null })
            .eq('user_id', userId)
            .eq('first_feedback_email_sent_at', claimedAt);
        }
      } catch (userErr) {
        failed += 1;
        console.error('⚠️ First feedback email failed for user:', userId, userErr);
      }
    }

    const summary = { dry, considered, sent, skippedNothing, skippedRecent, skippedDigest, failed, ms: Date.now() - now };
    console.log('💬 First feedback run:', JSON.stringify(summary));
    return NextResponse.json({ success: true, ...summary, ...(dry ? { wouldSend } : {}) });
  } catch (err) {
    console.error('❌ First feedback cron failed:', err);
    return NextResponse.json({ error: 'First feedback run failed', considered, sent, failed }, { status: 500 });
  }
}
