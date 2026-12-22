// lib/ai/lifecycle-agent.ts
// Decides whether ONE short email from Francesca would genuinely help a
// recently active user right now, and if so writes it as a DRAFT in ai_drafts
// (migration 0077). It never sends: a person approves it in the ERP, which
// calls POST /api/admin/ai-drafts/{id}/send.
//
// Candidates and exclusions live in the cron (app/api/cron/ai-lifecycle).
//
// ─── Tone (same rules as lib/email/activation.ts) ───────────────────────────
// One specific suggestion grounded in what they actually did, never a feature
// tour. No guilt, no fake urgency, no claim we cannot back. It reads as a
// person who knows what they are working on ("as you prepare for your
// interviews"), never as someone watching them ("I saw you clicked...").
// Saying nothing is a valid answer, and the model is told so.
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/supabase/admin';
import { stripDashes } from '@/lib/ai/claude';
import { draftJson, DRAFT_MODEL, hasDashes } from '@/lib/ai/drafts';
import { supportKnowledgePack } from '@/lib/ai/support-knowledge';
import { factLines, type UserFacts } from '@/lib/ai/user-facts';
import { firstName } from '@/lib/email/layout';
import { SENDER_NAME, SENDER_ROLE } from '@/lib/email/sender';

export const MIN_WORDS = 80;
export const MAX_WORDS = 150;
export const MAX_SUBJECT = 59;

const SYSTEM = `You are ${SENDER_NAME}, ${SENDER_ROLE}. You write short, personal emails to people using Preciprocal, a job search and interview prep product for students and new grads. A teammate reviews every draft before anything is sent.

YOUR JOB: decide whether ONE short email would genuinely help this person right now. Often the honest answer is no: they are doing fine, there is nothing specific and useful to say, or an email would only be a nudge. Then set send to false. Only write when you can make one concrete, useful suggestion that builds on what they are already doing.

WHAT A GOOD EMAIL DOES
- Exactly one suggestion, grounded only in their real activity (the facts below) and real product features (the knowledge pack). Never a feature tour, never two asks, no "you could also try" second feature.
- Builds on what they did: for example a finished mock interview with a weak area suggests a specific next practice; a resume score suggests the next fix; an interview stage in the Job Tracker suggests the Planner for that round; heavy extension use suggests saving answers in Auto-apply.
- Suggests only features available on their plan with allowance left (see usage). Never pitch an upgrade, a paid plan or a credit pack. Never mention prices.
- Refers to their work naturally, the way a helpful person would ("as you prepare for your phone screens", "since your resume is in good shape"). Never mention tracking, clicks, timestamps, counts of visits, "I noticed", "I saw", "our data shows", or the extension's telemetry.
- No guilt ("you haven't..."), no fake urgency, no exaggerated claims, no promises about outcomes, no invented numbers or statistics.

FORMAT
- subject: under 60 characters, plain, specific, no clickbait, no emoji, not all caps.
- body_text: plain text, ${MIN_WORDS} to ${MAX_WORDS} words, starting with "Hi <first name>," on its own line, paragraphs separated by one blank line. Lines starting with "- " are allowed for at most three short steps. Close with an open invitation to reply (for example asking how it is going). Do NOT add a sign-off or signature; it is added automatically.
- Professional and warm. Never use em dashes or en dashes; use commas, periods, colons or a plain hyphen.
- rationale: one or two sentences for the reviewer: why this person, why now, which facts.
- signals_used: the facts (copied from the list) the email relies on.
- confidence: how sure you are this email helps (high, medium, low).
- If send is false: subject and body_text are empty strings, rationale says why not.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['send', 'subject', 'body_text', 'rationale', 'signals_used', 'confidence'],
  properties: {
    send: { type: 'boolean' },
    subject: { type: 'string' },
    body_text: { type: 'string' },
    rationale: { type: 'string' },
    signals_used: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
};

const Draft = z.object({
  send: z.boolean(),
  subject: z.string().max(200),
  body_text: z.string().max(4000),
  rationale: z.string().max(800),
  signals_used: z.array(z.string().max(300)).max(20),
  confidence: z.enum(['high', 'medium', 'low']),
});
type DraftValue = z.infer<typeof Draft>;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** A sign-off the model added anyway; the send endpoint adds the real one. */
function stripSignoff(body: string): string {
  return body.replace(/\n+(best( regards)?|kind regards|warm regards|regards|cheers|thanks|thank you|all the best),?\s*\n[\s\S]*$/i, '').trim();
}

/** What is wrong with a draft that wants to send, or null when it is fine. */
function problems(d: DraftValue): string[] {
  const out: string[] = [];
  const n = words(d.body_text);
  if (!d.subject.trim()) out.push('subject is empty');
  if (d.subject.length > MAX_SUBJECT) out.push(`subject is ${d.subject.length} characters, must be under 60`);
  if (n < MIN_WORDS || n > MAX_WORDS) out.push(`body is ${n} words, must be ${MIN_WORDS} to ${MAX_WORDS}`);
  if (hasDashes(d.subject) || hasDashes(d.body_text)) out.push('contains an em dash or en dash');
  if (!/^hi\b/i.test(d.body_text.trim())) out.push('body must start with "Hi <first name>,"');
  return out;
}

export interface LifecycleDecision {
  /** Present when a draft row was inserted (or would be, for dry runs). */
  draftId: string | null;
  /** True when a draft was written. */
  wrote: boolean;
  rationale: string;
}

/**
 * Ask Claude about one user and insert a pending draft when it says an email
 * would help. Never throws; returns null when Claude failed.
 */
export async function draftLifecycleEmail(facts: UserFacts): Promise<LifecycleDecision | null> {
  if (!facts.email) return null;
  const signals = factLines(facts);
  const user = [
    supportKnowledgePack(),
    `THE PERSON\nFirst name: ${firstName(facts.name)}\nToday: ${new Date().toISOString().slice(0, 10)}\nFacts:\n${signals.map(s => `- ${s}`).join('\n')}`,
    'Decide, and if an email would genuinely help, write it.',
  ].join('\n\n');

  let result = await draftJson({ label: 'lifecycle-draft', system: SYSTEM, user, schema: SCHEMA, validator: Draft, maxTokens: 1500 });
  if (!result) return null;

  if (result.value.send) {
    result.value.body_text = stripSignoff(result.value.body_text);
    const issues = problems(result.value);
    if (issues.length) {
      // One retry that says exactly what to fix.
      const history: Anthropic.MessageParam[] = [
        { role: 'user', content: user },
        { role: 'assistant', content: result.raw },
      ];
      const retry = await draftJson({
        label: 'lifecycle-draft-retry',
        system: SYSTEM,
        user: `Fix these problems and return the full JSON again: ${issues.join('; ')}.`,
        schema: SCHEMA,
        validator: Draft,
        maxTokens: 1500,
        history,
      });
      if (!retry) return null;
      result = retry;
      result.value.body_text = stripSignoff(result.value.body_text);
    }
  }

  const d = result.value;
  if (!d.send) return { draftId: null, wrote: false, rationale: d.rationale };

  // Last line of defence: dashes become hyphens, anything else still wrong drops the draft.
  d.subject = stripDashes(d.subject).trim();
  d.body_text = stripDashes(d.body_text).trim();
  const remaining = problems(d);
  if (remaining.length) {
    console.warn('⚠️ Lifecycle draft dropped:', facts.userId, remaining.join('; '));
    return { draftId: null, wrote: false, rationale: `dropped: ${remaining.join('; ')}` };
  }

  const { data, error } = await supabaseAdmin
    .from('ai_drafts')
    .insert({
      kind: 'lifecycle_email',
      status: 'pending',
      user_id: facts.userId,
      to_email: facts.email,
      to_name: facts.name,
      subject: d.subject,
      body_text: d.body_text,
      rationale: stripDashes(d.rationale),
      context: {
        signals: d.signals_used.length ? d.signals_used.map(stripDashes) : signals,
        all_signals: signals,
        plan: facts.plan,
        confidence: d.confidence,
        needs_human: null,
      },
      model: result.model || DRAFT_MODEL,
    })
    .select('id')
    .single();
  if (error) {
    console.error('⚠️ Lifecycle draft insert failed:', facts.userId, error.message);
    return null;
  }
  return { draftId: data.id as string, wrote: true, rationale: d.rationale };
}
