// app/api/cron/ai-lifecycle/route.ts
// Daily at 11:00 UTC (6:00 AM US Eastern in winter) by the Vercel cron in
// vercel.json, so drafts are waiting for review in the morning.
//
// For each recently active user, lib/ai/lifecycle-agent.ts asks Claude whether
// ONE short email from Francesca would genuinely help, and if so writes it as
// a PENDING DRAFT in ai_drafts (migration 0077). Nothing is sent from here: a
// person approves each draft in the ERP, which calls
// POST /api/admin/ai-drafts/{id}/send.
//
// ─── Who is considered ──────────────────────────────────────────────────────
//   - activity in the last 7 days in any feature table the activation and
//     first-feedback crons read (resumes, finished interviews, cover letters,
//     tracked jobs created or moved, study plans, journal entries, LinkedIn
//     reviews, contact searches, job analyses) or in extension_events
//   - account at least 3 days old (first-feedback covers the first days)
//   - welcome email sent, which only happens once the address is verified
//   - not opted out of next-step emails (activation_email_opt_out, which the
//     'all' unsubscribe, bounces and spam reports also switch on)
//   - no email from us in the last 3 days other than the welcome email
//   - no lifecycle draft in the last 7 days that is pending, sent or
//     rejected (a rejection means the owner said no; respected for a week)
//   - no open support ticket (open or in-progress)
//   - at most MAX_DRAFTS drafts per run, MAX_CONSIDERED Claude calls
//
// ?dry=1 returns the candidate ids and their signals, with no Claude calls and
// no inserts. ?user=<uuid> limits the run to one account (exclusions still apply).
import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { supabaseAdmin } from '@/supabase/admin';
import { aiConfigured } from '@/lib/ai/drafts';
import { readUserFacts, factLines } from '@/lib/ai/user-facts';
import { draftLifecycleEmail } from '@/lib/ai/lifecycle-agent';

export const runtime = 'nodejs';
export const maxDuration = 300;

const DAY_MS = 86_400_000;
const ACTIVE_DAYS = 7;
const MIN_ACCOUNT_AGE_DAYS = 3;
const QUIET_EMAIL_DAYS = 3;
const DRAFT_COOLDOWN_DAYS = 7;
const MAX_DRAFTS = 25;
/** Bounds Claude spend and run time when many people get "no email". */
const MAX_CONSIDERED = 60;
const CONCURRENCY = 4;
const CHUNK = 200;

/** Same check as the other crons: fails closed without CRON_SECRET. */
function isAuthorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get('authorization') ?? '');
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

function onlyUser(req: NextRequest): string | null {
  const id = req.nextUrl.searchParams.get('user') ?? '';
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/** Tables whose new rows mean "did something", and the column to read. */
const ACTIVITY: { table: string; column: string; filter?: [string, boolean] }[] = [
  { table: 'resumes', column: 'created_at', filter: ['deleted', false] },
  { table: 'interviews', column: 'created_at', filter: ['finalized', true] },
  { table: 'cover_letters', column: 'created_at' },
  { table: 'job_applications', column: 'created_at' },
  // Moving a card between columns is activity too (same as the activation cron).
  { table: 'job_applications', column: 'updated_at' },
  { table: 'interview_plans', column: 'created_at' },
  { table: 'interview_debriefs', column: 'created_at' },
  { table: 'linkedin_optimizations', column: 'created_at' },
  { table: 'contact_searches', column: 'created_at' },
  { table: 'job_analyses', column: 'created_at' },
  { table: 'extension_events', column: 'created_at' },
];

/** user id -> latest activity stamp, across every activity table. */
async function activeUsers(sinceIso: string, only: string | null): Promise<Map<string, string>> {
  const latest = new Map<string, string>();
  await Promise.all(ACTIVITY.map(async ({ table, column, filter }) => {
    try {
      let q = supabaseAdmin.from(table).select(`user_id, ${column}`).gte(column, sinceIso).not('user_id', 'is', null);
      if (filter) q = q.eq(filter[0], filter[1]);
      if (only) q = q.eq('user_id', only);
      const { data, error } = await q.order(column, { ascending: false }).limit(5000);
      if (error) throw error;
      for (const row of (data ?? []) as unknown as Record<string, string>[]) {
        const id = row.user_id;
        const at = row[column];
        if (id && at && (!latest.has(id) || (latest.get(id) as string) < at)) latest.set(id, at);
      }
    } catch (err) {
      console.error(`⚠️ ai-lifecycle: activity read failed (${table}.${column}):`, err);
    }
  }));
  return latest;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Ids from `ids` that appear in `table` under the given filter. */
async function idsIn(
  ids: string[],
  build: (chunk: string[]) => PromiseLike<{ data: { user_id: string | null }[] | null; error: unknown }>,
): Promise<Set<string>> {
  const hit = new Set<string>();
  for (const part of chunks(ids, CHUNK)) {
    const { data, error } = await build(part);
    if (error) throw error;
    for (const r of data ?? []) if (r.user_id) hit.add(r.user_id);
  }
  return hit;
}

export async function GET(req: NextRequest) {
  if (!isAuthorised(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const started = Date.now();
  const dry = req.nextUrl.searchParams.get('dry') === '1';
  const only = onlyUser(req);
  const iso = (ms: number) => new Date(ms).toISOString();

  try {
    // 1. Recently active.
    const active = await activeUsers(iso(started - ACTIVE_DAYS * DAY_MS), only);
    let ids = [...active.keys()];

    // 2. Eligible accounts: verified, old enough, not opted out.
    const eligible: { user_id: string; email: string; name: string | null }[] = [];
    for (const part of chunks(ids, CHUNK)) {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('user_id, email, name')
        .in('user_id', part)
        .eq('activation_email_opt_out', false)
        .not('welcome_email_sent_at', 'is', null)
        .not('email', 'is', null)
        .lte('created_at', iso(started - MIN_ACCOUNT_AGE_DAYS * DAY_MS));
      if (error) throw error;
      eligible.push(...((data ?? []) as typeof eligible));
    }
    ids = eligible.map(p => p.user_id);
    const skipped = { optedOutUnverifiedOrNew: active.size - ids.length, emailedRecently: 0, draftCooldown: 0, openTicket: 0 };

    // 3. Exclusions, one query per kind.
    const [emailed, hasDraft, ticketed] = await Promise.all([
      idsIn(ids, part => supabaseAdmin.from('email_sends').select('user_id')
        .in('user_id', part).neq('email_type', 'welcome').gte('sent_at', iso(started - QUIET_EMAIL_DAYS * DAY_MS))),
      idsIn(ids, part => supabaseAdmin.from('ai_drafts').select('user_id')
        .in('user_id', part).eq('kind', 'lifecycle_email').in('status', ['pending', 'sent', 'rejected'])
        .gte('created_at', iso(started - DRAFT_COOLDOWN_DAYS * DAY_MS))),
      idsIn(ids, part => supabaseAdmin.from('support_tickets').select('user_id')
        .in('user_id', part).in('status', ['open', 'in-progress'])),
    ]);

    const candidates = eligible
      .filter(p => {
        if (emailed.has(p.user_id)) { skipped.emailedRecently += 1; return false; }
        if (hasDraft.has(p.user_id)) { skipped.draftCooldown += 1; return false; }
        if (ticketed.has(p.user_id)) { skipped.openTicket += 1; return false; }
        return true;
      })
      // Most recently active first.
      .sort((a, b) => ((active.get(b.user_id) ?? '') < (active.get(a.user_id) ?? '') ? -1 : 1))
      .slice(0, MAX_CONSIDERED);

    if (dry) {
      const preview = [];
      for (const group of chunks(candidates, CONCURRENCY)) {
        preview.push(...await Promise.all(group.map(async p => ({
          userId: p.user_id,
          lastActiveAt: active.get(p.user_id) ?? null,
          signals: factLines(await readUserFacts(p.user_id, started)),
        }))));
      }
      return NextResponse.json({ success: true, dry, active: active.size, skipped, candidates: preview, ms: Date.now() - started });
    }

    if (!aiConfigured()) {
      return NextResponse.json({ error: 'AI not configured' }, { status: 503 });
    }

    // 4. Ask Claude, a few at a time, until MAX_DRAFTS drafts are written.
    let considered = 0, written = 0, declined = 0, failed = 0;
    const declinedReasons: { userId: string; reason: string }[] = [];
    for (const group of chunks(candidates, CONCURRENCY)) {
      if (written >= MAX_DRAFTS) break;
      if (Date.now() - started > (maxDuration - 45) * 1000) break;
      const room = MAX_DRAFTS - written;
      const batch = group.slice(0, room);
      const results = await Promise.all(batch.map(async p => {
        try {
          const facts = await readUserFacts(p.user_id, started);
          return { p, decision: await draftLifecycleEmail(facts) };
        } catch (err) {
          console.error('⚠️ ai-lifecycle failed for user:', p.user_id, err);
          return { p, decision: null };
        }
      }));
      for (const { p, decision } of results) {
        considered += 1;
        if (!decision) failed += 1;
        else if (decision.wrote) written += 1;
        else { declined += 1; declinedReasons.push({ userId: p.user_id, reason: decision.rationale.slice(0, 200) }); }
      }
    }

    const summary = { dry, active: active.size, skipped, considered, drafted: written, declined, failed, ms: Date.now() - started };
    console.log('✉️ AI lifecycle run:', JSON.stringify(summary));
    return NextResponse.json({ success: true, ...summary, declinedReasons });
  } catch (err) {
    console.error('❌ AI lifecycle cron failed:', err);
    return NextResponse.json({ error: 'AI lifecycle run failed' }, { status: 500 });
  }
}
