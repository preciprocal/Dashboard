// lib/ai/support-agent.ts
// Writes a DRAFT reply to a support ticket into ai_drafts (migration 0077).
// Nothing here emails anyone: the ERP shows the draft prefilled in its ticket
// reply box, a person edits and sends it through the ERP's own reply path,
// and the ERP updates the row.
//
// ─── When it runs ───────────────────────────────────────────────────────────
//   ticket opened       app/api/support/ticket-created, inside after()
//   user adds message   app/api/support/notify-admin, inside after()
// Both run after the response, so the user never waits on Claude.
//
// ─── Rules ──────────────────────────────────────────────────────────────────
//   - Idempotent per message: context.source_message is "ticket:<id>" or
//     "reply:<reply id>", and a second call for the same message does nothing.
//   - A newer user message supersedes the older pending draft for the ticket
//     (and the unique index in 0077 stops two pending drafts racing in).
//   - If the last word on the ticket is already from staff, no draft.
//   - Answers only from the knowledge pack (lib/ai/support-knowledge.ts) and
//     the account facts (lib/ai/user-facts.ts). Anything else, and anything
//     about money, deletion or a bug, gets a warm holding reply and
//     context.needs_human saying what a person has to do.
//   - Claude failing means no draft, logged. Never an exception to the caller.
import { z } from 'zod';
import { supabaseAdmin } from '@/supabase/admin';
import { stripDashes } from '@/lib/ai/claude';
import { draftJson, DRAFT_MODEL, hasDashes, aiConfigured } from '@/lib/ai/drafts';
import { supportKnowledgePack } from '@/lib/ai/support-knowledge';
import { readUserFacts, factLines } from '@/lib/ai/user-facts';

export type SupportDraftTrigger = 'ticket_created' | 'user_message';

/** How existing support emails sign off (app/api/support/inbound-email, generateReplyEmail). */
const SIGNATURE = 'Best regards,\nPreciprocal Support';

const SYSTEM = `You draft replies to customer support tickets for Preciprocal, a job search and interview prep product for students and new grads. A teammate reviews every draft before it is sent, so accuracy matters more than sounding complete.

HOW TO ANSWER
- Use ONLY the product knowledge pack and the account facts below. If the answer is not there, do not guess: say a teammate will look into it and follow up, and put what is missing in needs_human.
- Never invent features, prices, limits, timelines, policies, discounts or credits. Never promise a fix date, a refund, a credit, an exception or a response time beyond what the pack says.
- Use account facts only to answer the question (for example how many mock interviews they have left). Do not recite their activity back to them.
- needs_human is REQUIRED (non-null) for: refunds, charges, billing or plan changes made on our side, account deletion or closure, data requests, anything legal, bugs or errors that need an engineer, anything the pack does not cover, and an angry or upset customer. In those cases write a friendly, short holding reply: thank them, show you understood the specific problem, say the team is looking into it and will reply on this ticket. Where the pack gives a self-serve path (for example Settings > Plan & Billing > Refunds) you may mention it.
- If the ticket is a closure request, acknowledge it and say the team is handling it; needs_human: "account closure".

TONE AND FORMAT
- Our users are mostly students and new grads hunting for jobs. Write the way a friendly, switched-on support person their age would: relaxed and human, but still professional and clear. Use contractions (you're, we'll, it's), short sentences and everyday words. A light touch like "Good question!", "Happy to help" or "No worries" is fine when it fits, at most one per reply. No slang, no emojis, no exclamation marks beyond one, no corporate stiffness ("we apologize for any inconvenience", "please be advised", "kindly"). Be encouraging about their search without being cheesy.
- Concise and specific. Plain text only, no markdown, no bold, no headings. Paragraphs separated by one blank line. Short "- " bullet lines only for steps.
- Start with "Hi <first name>," (or "Hi there," if no name). Do not repeat the ticket subject. 40 to 160 words for the body.
- End with exactly this sign-off on its own lines:
${SIGNATURE}
- Never use em dashes or en dashes. Use commas, periods, colons or a plain hyphen.
- Write in the language the customer wrote in.

OUTPUT: JSON with body_text (the full reply including greeting and sign-off), rationale (one or two sentences for the reviewer: what the reply answers and from which fact), confidence (high, medium or low), needs_human (string reason or null).`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['body_text', 'rationale', 'confidence', 'needs_human'],
  properties: {
    body_text: { type: 'string' },
    rationale: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    needs_human: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
};

const Draft = z.object({
  body_text: z.string().min(20).max(4000),
  rationale: z.string().min(1).max(600),
  confidence: z.enum(['high', 'medium', 'low']),
  needs_human: z.string().max(400).nullable(),
});

interface TicketRow {
  id: string;
  user_id: string | null;
  user_email: string | null;
  user_name: string | null;
  subject: string | null;
  message: string | null;
  category: string | null;
  priority: string | null;
  status: string | null;
  attachments: { name?: string }[] | null;
  created_at: string;
}

interface ReplyRow {
  id: string;
  body: string;
  is_staff: boolean;
  created_at: string;
}

function threadText(t: TicketRow, replies: ReplyRow[]): string {
  const attach = (t.attachments ?? []).map(a => a.name).filter(Boolean);
  const head = [
    `Ticket opened ${t.created_at.slice(0, 16).replace('T', ' ')} UTC`,
    `Category: ${t.category ?? 'general'} | Priority: ${t.priority ?? 'medium'} | Status: ${t.status ?? 'open'}`,
    `Subject: ${t.subject ?? '(no subject)'}`,
    attach.length ? `Attachments (not visible to you): ${attach.join(', ')}` : '',
    '',
    `CUSTOMER:\n${(t.message ?? '').slice(0, 6000)}`,
  ].filter(s => s !== '').join('\n');
  const rest = replies.map(r =>
    `${r.is_staff ? 'SUPPORT TEAM' : 'CUSTOMER'} (${r.created_at.slice(0, 16).replace('T', ' ')} UTC):\n${r.body.slice(0, 4000)}`,
  );
  return [head, ...rest].join('\n\n');
}

function isUniqueViolation(err: { code?: string } | null): boolean {
  return err?.code === '23505';
}

/**
 * Generate and store a draft reply. Never throws. Returns the new draft id,
 * or null when it skipped (already drafted, staff spoke last, Claude failed).
 */
export async function draftSupportReply(ticketId: string, trigger: SupportDraftTrigger): Promise<string | null> {
  try {
    if (!aiConfigured()) return null;

    const [{ data: ticket }, { data: replyRows }] = await Promise.all([
      supabaseAdmin
        .from('support_tickets')
        .select('id, user_id, user_email, user_name, subject, message, category, priority, status, attachments, created_at')
        .eq('id', ticketId)
        .maybeSingle(),
      supabaseAdmin
        .from('support_ticket_replies')
        .select('id, body, is_staff, created_at')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true })
        .limit(100),
    ]);
    if (!ticket) return null;
    const t = ticket as TicketRow;
    const replies = (replyRows ?? []) as ReplyRow[];

    // Someone on the team already answered the latest message.
    const last = replies.at(-1);
    if (last?.is_staff) return null;

    const lastUser = [...replies].reverse().find(r => !r.is_staff);
    const sourceMessage = trigger === 'user_message' && lastUser ? `reply:${lastUser.id}` : `ticket:${t.id}`;

    const { data: existing } = await supabaseAdmin
      .from('ai_drafts')
      .select('id')
      .eq('ticket_id', t.id)
      .eq('context->>source_message', sourceMessage)
      .limit(1)
      .maybeSingle();
    if (existing) return null;

    const toEmail = t.user_email ?? null;
    let facts = null;
    if (t.user_id) facts = await readUserFacts(t.user_id);
    const email = toEmail ?? facts?.email ?? null;
    if (!email) return null;
    const signals = facts ? factLines(facts) : ['No account found for this ticket'];

    const user = [
      supportKnowledgePack(),
      `ACCOUNT FACTS (from our database, current as of now)\n${signals.map(s => `- ${s}`).join('\n')}`,
      `TICKET THREAD (oldest first). Draft the next SUPPORT TEAM reply to the latest customer message.\n\n${threadText(t, replies)}`,
    ].join('\n\n');

    const result = await draftJson({
      label: 'support-draft',
      system: SYSTEM,
      user,
      schema: SCHEMA,
      validator: Draft,
      maxTokens: 1500,
    });
    if (!result) return null;
    const d = result.value;

    let body = d.body_text.trim();
    if (!/Preciprocal Support\s*$/.test(body)) body = `${body}\n\n${SIGNATURE}`;
    if (hasDashes(body)) body = stripDashes(body);

    // Newer message, newer draft: the old pending one is out of date.
    await supabaseAdmin
      .from('ai_drafts')
      .update({ status: 'superseded' })
      .eq('ticket_id', t.id)
      .eq('status', 'pending');

    const { data: inserted, error } = await supabaseAdmin
      .from('ai_drafts')
      .insert({
        kind: 'support_reply',
        status: 'pending',
        user_id: t.user_id,
        ticket_id: t.id,
        to_email: email,
        to_name: t.user_name ?? facts?.name ?? null,
        subject: null,
        body_text: body,
        rationale: stripDashes(d.rationale),
        context: {
          signals,
          plan: facts?.plan ?? null,
          confidence: d.confidence,
          needs_human: d.needs_human ? stripDashes(d.needs_human) : null,
          trigger,
          source_message: sourceMessage,
        },
        model: result.model || DRAFT_MODEL,
      })
      .select('id')
      .single();
    if (error) {
      if (isUniqueViolation(error)) {
        console.log('↩️ Support draft skipped, another pending draft won the race:', t.id);
        return null;
      }
      throw error;
    }
    console.log(`📝 Support draft written for ticket ${t.id.slice(0, 8)} (${trigger}, ${d.confidence}${d.needs_human ? ', needs human' : ''})`);
    return inserted.id as string;
  } catch (err) {
    console.error('⚠️ Support draft failed for ticket:', ticketId, err);
    return null;
  }
}

/**
 * A staff reply arrived by some other path (the inbound email webhook): any
 * pending AI draft for the ticket now answers a question already answered.
 */
export async function supersedePendingSupportDrafts(ticketId: string): Promise<void> {
  try {
    await supabaseAdmin
      .from('ai_drafts')
      .update({ status: 'superseded' })
      .eq('ticket_id', ticketId)
      .eq('kind', 'support_reply')
      .eq('status', 'pending');
  } catch (err) {
    console.error('⚠️ Could not supersede pending support drafts:', ticketId, err);
  }
}
