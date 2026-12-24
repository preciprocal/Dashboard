// lib/email/replies.ts
// A reply to one of Francesca's emails: saved for the ERP, then forwarded to
// her inbox. See supabase/migrations/0079_email_replies.sql for the flow.
//
// Idempotent on Resend's receiving id. A retry after a failed forward finds
// the saved row and tries the forward again; a retry after a successful one
// does nothing. The forward itself carries an idempotency key as well.
import { Resend } from 'resend';
import { supabaseAdmin } from '@/supabase/admin';
import { emailToText } from '@/lib/inbound/classify';
import { REPLY_CAPTURE_ADDRESS, SENDER_ADDRESS } from '@/lib/email/sender';

const resend = new Resend(process.env.RESEND_API_KEY);

/** Our sending domain, so the forward is sent from an address Resend will accept. */
const FORWARD_FROM = 'Preciprocal replies <replies@preciprocal.com>';
const MAX_BODY = 20_000;

/** True when this inbound email was sent to the reply capture address. */
export function isReplyCapture(recipients: string[]): boolean {
  if (!REPLY_CAPTURE_ADDRESS) return false;
  return recipients.some(r => addressOf(r) === REPLY_CAPTURE_ADDRESS);
}

const addressOf = (s: string) => {
  const m = s.match(/<([^>]+)>/);
  return (m ? m[1] : s).trim().toLowerCase();
};

/** "Re: RE: Fwd: Your week" -> "your week" */
export const baseSubject = (s: string | null | undefined) =>
  (s ?? '').replace(/^\s*((re|aw|sv|fwd?|fw)\s*(\[\d+\])?\s*:\s*)+/i, '').trim().toLowerCase();

/** Drop the quoted original: everything from "On ... wrote:" or an Outlook header block. */
export function trimQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((l, i) =>
    /^On .{4,200}wrote:\s*$/i.test(l.trim())
    || /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim())
    || /^_{8,}\s*$/.test(l.trim())
    // Outlook: "From: ..." followed within two lines by "Sent:" or "Date:"
    || (i > 0 && /^From:\s/i.test(l.trim()) && /^(Sent|Date):\s/i.test((lines[i + 1] ?? '').trim() || (lines[i + 2] ?? '').trim()))
    || /^>/.test(l.trim()) && lines.slice(i).every(x => !x.trim() || /^>/.test(x.trim())));
  return (cut > 0 ? lines.slice(0, cut) : lines).join('\n').trim();
}

function looksAutomatic(subject: string, headers: Record<string, string> | null): boolean {
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()]));
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return true;
  if (h['x-autoreply'] || h['x-autorespond'] || h['precedence'] === 'auto_reply') return true;
  return /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply)/i.test(subject.trim());
}

async function userByEmail(address: string): Promise<string | null> {
  const clean = address.replace(/[\\%_]/g, c => `\\${c}`);
  const { data } = await supabaseAdmin.from('profiles').select('user_id').ilike('email', clean).limit(1).maybeSingle();
  return (data?.user_id as string | undefined) ?? null;
}

async function matchSend(userId: string, subject: string) {
  const { data } = await supabaseAdmin.from('email_sends')
    .select('resend_id, email_type, subject, sent_at')
    .eq('user_id', userId)
    .lte('sent_at', new Date().toISOString())
    .order('sent_at', { ascending: false })
    .limit(50);
  const rows = (data ?? []) as { resend_id: string; email_type: string; subject: string | null }[];
  const want = baseSubject(subject);
  const bySubject = want ? rows.find(r => baseSubject(r.subject) === want) : undefined;
  if (bySubject) return { send: bySubject, by: 'subject' as const };
  // Support and billing replies go to support@, not here, so the latest is a fair guess.
  const latest = rows.find(r => !/^(support_|ticket_|erp_)/.test(r.email_type)) ?? rows[0];
  return latest ? { send: latest, by: 'latest' as const } : null;
}

export type CaptureResult = { status: 'saved' | 'duplicate' | 'forward_retried'; forwarded: boolean };

export async function captureReply(resendEmailId: string): Promise<CaptureResult> {
  const { data: existing } = await supabaseAdmin.from('email_replies')
    .select('id, forwarded_at').eq('resend_email_id', resendEmailId).maybeSingle();
  if (existing?.forwarded_at) return { status: 'duplicate', forwarded: true };

  if (!existing) {
    const { data: email, error } = await resend.emails.receiving.get(resendEmailId);
    if (error || !email) throw new Error(`Could not fetch reply: ${error?.message ?? 'empty'}`);

    const from = addressOf(email.from ?? '');
    const subject = (email.subject ?? '').slice(0, 300);
    const userId = from ? await userByEmail(from) : null;
    const match = userId ? await matchSend(userId, subject) : null;

    const { error: insErr } = await supabaseAdmin.from('email_replies').insert({
      resend_email_id: resendEmailId,
      user_id: userId,
      from_address: from.slice(0, 200) || 'unknown',
      subject,
      body_text: trimQuoted(emailToText(email.text, email.html)).slice(0, MAX_BODY),
      reply_to_resend_id: match?.send.resend_id ?? null,
      reply_to_email_type: match?.send.email_type ?? null,
      matched_by: match?.by ?? null,
      is_auto: looksAutomatic(subject, email.headers),
      attachments: email.attachments?.length ?? 0,
      received_at: email.created_at ?? new Date().toISOString(),
    });
    // A concurrent retry saved it first; fall through to the forward check.
    if (insErr && !/duplicate key/i.test(insErr.message)) throw insErr;
    console.log(`💬 Reply captured from ${userId ?? from} (${match?.send.email_type ?? 'unmatched'})`);
  }

  const forwarded = await forward(resendEmailId);
  return { status: existing ? 'forward_retried' : 'saved', forwarded };
}

/** The original reply, attachments and all, to her inbox. Never throws. */
async function forward(resendEmailId: string): Promise<boolean> {
  try {
    const { error } = await resend.emails.receiving.forward(
      { emailId: resendEmailId, to: SENDER_ADDRESS, from: FORWARD_FROM, passthrough: true },
      { idempotencyKey: `reply-forward-${resendEmailId}` },
    );
    if (error) throw new Error(error.message);
    await supabaseAdmin.from('email_replies')
      .update({ forwarded_at: new Date().toISOString(), forward_error: null }).eq('resend_email_id', resendEmailId);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`❌ Reply forward failed for ${resendEmailId}:`, msg);
    await supabaseAdmin.from('email_replies').update({ forward_error: msg.slice(0, 500) }).eq('resend_email_id', resendEmailId);
    return false;
  }
}
