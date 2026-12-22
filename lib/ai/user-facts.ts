// lib/ai/user-facts.ts
// One read of "who is this person and what have they done", shared by the two
// draft-writing agents (lib/ai/support-agent.ts, lib/ai/lifecycle-agent.ts).
//
// Read-only selects with the service role. Every query is allowed to fail on
// its own (a table not migrated yet, a timeout): the fact is then missing,
// never invented, and the rest of the profile still comes back.
//
// Nothing typed by the user is read here except titles they gave things
// (a resume's target role, a tracked job's company and role). No resume text,
// no transcripts, no job descriptions.
import { supabaseAdmin } from '@/supabase/admin';
import { USAGE_LIMITS, resolvePlanKey, type FeatureType } from '@/lib/config/usage-limits';
import { FEATURE_FIELD } from '@/lib/ai/usage-guard';
import { computeUsagePeriod, pickAnchor } from '@/lib/usage/period';

const DAY_MS = 86_400_000;

export interface FeatureUse {
  total: number;
  last7d: number;
  lastAt: string | null;
}

export interface UserFacts {
  userId: string;
  name: string | null;
  email: string | null;
  signedUpAt: string | null;
  plan: string;
  planStatus: string | null;
  /** This usage period, by feature: used / limit (-1 unlimited). Only features with a limit or use. */
  usage: { feature: FeatureType; used: number; limit: number }[];
  /** Unused pack credits by feature. */
  packCredits: Record<string, number>;
  extension: {
    installed: boolean;
    version: string | null;
    lastSeenAt: string | null;
    uninstalledAt: string | null;
    /** Event name -> count, last 7 days. */
    events7d: Record<string, number>;
    /** Event name -> count, all time (last 500 events). */
    eventsAll: Record<string, number>;
    /** Failed extension actions in the last 14 days, e.g. "autofill on Workday: no fields found". */
    recentErrors: string[];
    platforms: string[];
  };
  features: Record<'resumes' | 'interviews' | 'coverLetters' | 'applications' | 'plans' | 'debriefs' | 'linkedin' | 'contacts' | 'jobAnalyses', FeatureUse>;
  latestResume: { score: number | null; role: string | null; at: string } | null;
  /** Most recent finished interviews with their scores. */
  interviews: { role: string | null; type: string | null; company: string | null; score: number | null; at: string }[];
  /** Tracked applications by status, e.g. { applied: 4, 'phone-screen': 1 }. */
  applicationStages: Record<string, number>;
  /** Applications that moved stage in the last 7 days, e.g. "Acme, Data Analyst: phone-screen". */
  recentApplicationMoves: string[];
  lastActiveAt: string | null;
}

async function safe<T>(p: PromiseLike<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the query builder's generics do not survive being passed around */
type Filter = (q: any) => any;

/** Count, count in the last 7 days, and latest row of one feature table. */
async function featureUse(table: string, userId: string, since7: string, extra: Filter = q => q): Promise<FeatureUse> {
  const scoped = (cols: string, opts?: { count: 'exact'; head: true }) =>
    extra(supabaseAdmin.from(table).select(cols, opts).eq('user_id', userId));
  const [total, recent, last] = await Promise.all([
    safe(scoped('id', { count: 'exact', head: true }).then((r: any) => (r.count as number | null) ?? 0), 0),
    safe(scoped('id', { count: 'exact', head: true }).gte('created_at', since7).then((r: any) => (r.count as number | null) ?? 0), 0),
    safe(
      scoped('created_at').order('created_at', { ascending: false }).limit(1).maybeSingle()
        .then((r: any) => (r.data?.created_at as string | undefined) ?? null),
      null as string | null,
    ),
  ]);
  return { total, last7d: recent, lastAt: last };
}

const notDeleted: Filter = q => q.eq('deleted', false);
const finalized: Filter = q => q.eq('finalized', true);
/* eslint-enable @typescript-eslint/no-explicit-any */

function tally(values: (string | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) {
    if (!v) continue;
    out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

export async function readUserFacts(userId: string, now = Date.now()): Promise<UserFacts> {
  const since7 = new Date(now - 7 * DAY_MS).toISOString();
  const since14 = new Date(now - 14 * DAY_MS).toISOString();

  const [profile, sub] = await Promise.all([
    safe(supabaseAdmin.from('profiles').select('name, email, created_at, is_admin').eq('user_id', userId).maybeSingle().then(r => r.data), null),
    safe(supabaseAdmin.from('subscriptions').select('plan, status, current_period_start, subscription_started_at').eq('user_id', userId).maybeSingle().then(r => r.data), null),
  ]);

  const planKey = resolvePlanKey(sub?.plan as string | undefined, { isAdmin: profile?.is_admin === true });
  const limits = USAGE_LIMITS[planKey];
  const { periodStart } = computeUsagePeriod(
    pickAnchor(sub?.subscription_started_at as string | undefined, sub?.current_period_start as string | undefined, profile?.created_at as string | undefined),
  );

  const [
    counter, packs, installs, extEvents,
    resumes, interviews, coverLetters, applications, plans, debriefs, linkedin, contacts, jobAnalyses,
    latestResume, recentInterviews, appRows,
  ] = await Promise.all([
    safe(supabaseAdmin.from('usage_counters').select('*').eq('user_id', userId).eq('period_start', periodStart).maybeSingle().then(r => r.data as Record<string, unknown> | null), null),
    safe(supabaseAdmin.from('credit_packs').select('granted, consumed').eq('user_id', userId).is('refunded_at', null).then(r => r.data ?? []), []),
    safe(supabaseAdmin.from('extension_installs').select('version, last_seen_at, uninstalled_at').eq('user_id', userId).order('last_seen_at', { ascending: false }).limit(5).then(r => r.data ?? []), []),
    safe(supabaseAdmin.from('extension_events').select('event, version, platform, detail, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(500).then(r => r.data ?? []), []),
    featureUse('resumes', userId, since7, notDeleted),
    featureUse('interviews', userId, since7, finalized),
    featureUse('cover_letters', userId, since7),
    featureUse('job_applications', userId, since7),
    featureUse('interview_plans', userId, since7),
    featureUse('interview_debriefs', userId, since7),
    featureUse('linkedin_optimizations', userId, since7),
    featureUse('contact_searches', userId, since7),
    featureUse('job_analyses', userId, since7),
    safe(supabaseAdmin.from('resumes').select('score, job_title, created_at').eq('user_id', userId).eq('deleted', false).order('created_at', { ascending: false }).limit(1).maybeSingle().then(r => r.data), null),
    safe(supabaseAdmin.from('interviews').select('id, role, type, company, created_at').eq('user_id', userId).eq('finalized', true).order('created_at', { ascending: false }).limit(3).then(r => r.data ?? []), []),
    safe(supabaseAdmin.from('job_applications').select('company, role, status, updated_at, created_at').eq('user_id', userId).order('updated_at', { ascending: false }).limit(500).then(r => r.data ?? []), []),
  ]);

  // Interview scores live on interview_feedback.
  const ids = recentInterviews.map(i => i.id as string);
  const feedback = ids.length
    ? await safe(supabaseAdmin.from('interview_feedback').select('interview_id, total_score').in('interview_id', ids).then(r => r.data ?? []), [])
    : [];
  const scoreBy = new Map(feedback.map(f => [f.interview_id as string, f.total_score as number | null]));

  // Usage this period.
  const usage: UserFacts['usage'] = [];
  for (const [feature, field] of Object.entries(FEATURE_FIELD) as [FeatureType, string][]) {
    const used = Number(counter?.[field] ?? 0) || 0;
    const limit = limits[feature];
    if (used > 0 || limit !== -1) usage.push({ feature, used, limit });
  }

  // Pack credits, computed the same way as pack_credit_balance (0030).
  const packCredits: Record<string, number> = {};
  for (const p of packs as { granted: Record<string, number>; consumed: Record<string, number> }[]) {
    for (const [k, g] of Object.entries(p.granted ?? {})) {
      packCredits[k] = (packCredits[k] ?? 0) + (Number(g) || 0) - (Number(p.consumed?.[k]) || 0);
    }
  }
  for (const k of Object.keys(packCredits)) if (packCredits[k] <= 0) delete packCredits[k];

  // Extension.
  const activeInstall = installs.find(i => !i.uninstalled_at) ?? null;
  const events = extEvents as { event: string; version: string | null; platform: string | null; detail: Record<string, unknown> | null; created_at: string }[];
  const recentErrors = events
    .filter(e => e.created_at >= since14 && e.detail && (e.detail.ok === false || typeof e.detail.error === 'string'))
    .slice(0, 5)
    .map(e => `${e.event}${e.platform ? ` on ${e.platform}` : ''}${typeof e.detail?.error === 'string' ? `: ${String(e.detail.error).slice(0, 120)}` : ' failed'}`);

  // Applications.
  const apps = appRows as { company: string | null; role: string | null; status: string | null; updated_at: string; created_at: string }[];
  const recentApplicationMoves = apps
    .filter(a => a.updated_at >= since7 && a.updated_at !== a.created_at && a.status)
    .slice(0, 5)
    .map(a => `${a.company ?? 'Unknown company'}${a.role ? `, ${a.role}` : ''}: ${a.status}`);

  const features = { resumes, interviews, coverLetters, applications, plans, debriefs, linkedin, contacts, jobAnalyses };
  const stamps = [
    ...Object.values(features).map(f => f.lastAt),
    apps[0]?.updated_at ?? null,
    events[0]?.created_at ?? null,
  ].filter((v): v is string => Boolean(v));

  return {
    userId,
    name: (profile?.name as string | null) ?? null,
    email: (profile?.email as string | null) ?? null,
    signedUpAt: (profile?.created_at as string | null) ?? null,
    plan: planKey,
    planStatus: (sub?.status as string | null) ?? null,
    usage,
    packCredits,
    extension: {
      installed: Boolean(activeInstall) || (installs.length === 0 && events.length > 0),
      version: (activeInstall?.version as string | null) ?? events.find(e => e.version)?.version ?? null,
      lastSeenAt: (activeInstall?.last_seen_at as string | null) ?? events[0]?.created_at ?? null,
      uninstalledAt: !activeInstall && installs[0]?.uninstalled_at ? (installs[0].uninstalled_at as string) : null,
      events7d: tally(events.filter(e => e.created_at >= since7).map(e => e.event)),
      eventsAll: tally(events.map(e => e.event)),
      recentErrors,
      platforms: Object.keys(tally(events.map(e => e.platform))).slice(0, 6),
    },
    features,
    latestResume: latestResume
      ? { score: typeof latestResume.score === 'number' ? latestResume.score : null, role: (latestResume.job_title as string | null)?.trim() || null, at: latestResume.created_at as string }
      : null,
    interviews: recentInterviews.map(i => ({
      role: (i.role as string | null) ?? null,
      type: (i.type as string | null) ?? null,
      company: (i.company as string | null) ?? null,
      score: scoreBy.get(i.id as string) ?? null,
      at: i.created_at as string,
    })),
    applicationStages: tally(apps.map(a => a.status)),
    recentApplicationMoves,
    lastActiveAt: stamps.sort().at(-1) ?? null,
  };
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'unknown');

/**
 * The facts as short plain lines, for a prompt and for context.signals in the
 * draft row (what the reviewer sees as "why this person").
 */
export function factLines(f: UserFacts): string[] {
  const out: string[] = [];
  out.push(`Plan: ${f.plan}${f.planStatus && f.planStatus !== 'active' ? ` (${f.planStatus})` : ''}`);
  out.push(`Signed up: ${day(f.signedUpAt)}`);
  const usage = f.usage
    .filter(u => u.used > 0 || u.limit > 0)
    .map(u => `${u.feature} ${u.used}/${u.limit === -1 ? 'unlimited' : u.limit}`);
  if (usage.length) out.push(`Usage this period: ${usage.join(', ')}`);
  const packs = Object.entries(f.packCredits).map(([k, n]) => `${k} ${n}`);
  if (packs.length) out.push(`Unused pack credits: ${packs.join(', ')}`);

  const e = f.extension;
  if (e.installed) {
    const used = Object.entries(e.events7d).map(([k, n]) => `${k} x${n}`).join(', ');
    out.push(`Chrome extension: installed${e.version ? ` v${e.version}` : ''}, last seen ${day(e.lastSeenAt)}${used ? `; last 7 days: ${used}` : ''}${e.platforms.length ? `; sites: ${e.platforms.join(', ')}` : ''}`);
  } else if (e.uninstalledAt) {
    out.push(`Chrome extension: uninstalled ${day(e.uninstalledAt)}`);
  } else {
    out.push('Chrome extension: not installed');
  }
  if (e.recentErrors.length) out.push(`Recent extension errors: ${e.recentErrors.join('; ')}`);

  const label: Record<keyof UserFacts['features'], string> = {
    resumes: 'Resume analyses', interviews: 'Finished mock interviews', coverLetters: 'Cover letters',
    applications: 'Tracked jobs', plans: 'Study plans', debriefs: 'Interview Journal entries',
    linkedin: 'LinkedIn reviews', contacts: 'Contact searches', jobAnalyses: 'Job analyses',
  };
  for (const [k, v] of Object.entries(f.features) as [keyof UserFacts['features'], FeatureUse][]) {
    if (v.total > 0) out.push(`${label[k]}: ${v.total} total, ${v.last7d} in the last 7 days, latest ${day(v.lastAt)}`);
  }
  if (f.latestResume) {
    out.push(`Latest resume: ${f.latestResume.score !== null ? `score ${f.latestResume.score}` : 'no score yet'}${f.latestResume.role ? `, target role "${f.latestResume.role}"` : ''}`);
  }
  for (const i of f.interviews) {
    out.push(`Mock interview ${day(i.at)}: ${[i.type, i.role, i.company && `at ${i.company}`].filter(Boolean).join(' ')}${i.score !== null ? `, score ${i.score}` : ''}`);
  }
  const stages = Object.entries(f.applicationStages).map(([k, n]) => `${k} ${n}`);
  if (stages.length) out.push(`Job Tracker stages: ${stages.join(', ')}`);
  if (f.recentApplicationMoves.length) out.push(`Moved this week: ${f.recentApplicationMoves.join('; ')}`);
  out.push(`Last active: ${day(f.lastActiveAt)}`);
  return out;
}
