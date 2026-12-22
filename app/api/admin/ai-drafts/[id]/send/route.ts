// app/api/admin/ai-drafts/[id]/send/route.ts
// Sends one AI-drafted lifecycle email after a person approved it in the ERP
// (erp.preciprocal.com). The Dashboard owns this send so the sender identity,
// unsubscribe link and email_sends log stay in one place.
//
//   POST /api/admin/ai-drafts/{id}/send
//   Authorization: Bearer ${AI_DRAFTS_SECRET}
//   { "subject": string, "body_text": string, "reviewer": string }
//
//   200 { ok: true, resend_id }   sent
//   400 bad body                  401 bad secret
//   404 no such draft             409 not a pending lifecycle_email
//   422 user opted out (the draft is set to 'rejected', error 'opted out')
//   502 Resend failed (the draft is set to 'failed' with the error)
//   503 AI_DRAFTS_SECRET not configured
//
// The claim: reviewed_at goes from null to now in one conditional UPDATE
// (... where status = 'pending' and reviewed_at is null). Only one request can
// win it, so a double click cannot send twice. Support replies are never sent
// here: the ERP sends those through its own ticket reply path.
import { NextRequest, NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { supabaseAdmin } from '@/supabase/admin';
import { unsubscribeUrl } from '@/lib/email/unsubscribe';
import { sendAiLifecycleEmail } from '@/lib/email/ai-lifecycle';

export const runtime = 'nodejs';

/** Constant time, and the hash makes the comparison length-independent too. */
function authorised(req: NextRequest, secret: string): boolean {
  const given = createHash('sha256').update(req.headers.get('authorization') ?? '').digest();
  const expected = createHash('sha256').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(given, expected);
}

const Body = z.object({
  subject: z.string().trim().min(1).max(200),
  body_text: z.string().trim().min(1).max(20_000),
  reviewer: z.string().trim().min(1).max(200),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const secret = process.env.AI_DRAFTS_SECRET;
  if (!secret) return NextResponse.json({ error: 'Not configured' }, { status: 503 });
  if (!authorised(req, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
  const { subject, body_text: bodyText, reviewer } = parsed.data;

  const { data: draft, error: readErr } = await supabaseAdmin
    .from('ai_drafts')
    .select('id, kind, status, user_id, to_email, reviewed_at')
    .eq('id', id)
    .maybeSingle();
  if (readErr) {
    console.error('❌ ai-drafts send: read failed:', readErr.message);
    return NextResponse.json({ error: 'Read failed' }, { status: 500 });
  }
  if (!draft) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (draft.kind !== 'lifecycle_email') {
    return NextResponse.json({ error: 'Only lifecycle emails are sent here' }, { status: 409 });
  }
  if (draft.status !== 'pending' || draft.reviewed_at) {
    return NextResponse.json({ error: `Draft is ${draft.status}`, status: draft.status }, { status: 409 });
  }

  // The claim.
  const reviewedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await supabaseAdmin
    .from('ai_drafts')
    .update({ reviewed_at: reviewedAt, reviewed_by: reviewer, final_subject: subject, final_body_text: bodyText })
    .eq('id', id)
    .eq('kind', 'lifecycle_email')
    .eq('status', 'pending')
    .is('reviewed_at', null)
    .select('id');
  if (claimErr) {
    console.error('❌ ai-drafts send: claim failed:', claimErr.message);
    return NextResponse.json({ error: 'Claim failed' }, { status: 500 });
  }
  if (!claimed || claimed.length === 0) {
    return NextResponse.json({ error: 'Draft is no longer pending' }, { status: 409 });
  }

  const fail = async (status: 'failed' | 'rejected', error: string) => {
    await supabaseAdmin.from('ai_drafts').update({ status, error: error.slice(0, 500) }).eq('id', id);
  };

  const userId = draft.user_id as string | null;
  if (!userId) {
    await fail('failed', 'no user on draft');
    return NextResponse.json({ error: 'Draft has no user' }, { status: 409 });
  }

  // Opt-out, checked right before sending, and failing closed: unlike the
  // preference helper, a read error here means we do not send.
  const { data: profile, error: prefErr } = await supabaseAdmin
    .from('profiles')
    .select('activation_email_opt_out')
    .eq('user_id', userId)
    .maybeSingle();
  if (prefErr || !profile) {
    await fail('failed', prefErr ? `opt-out check failed: ${prefErr.message}` : 'profile not found');
    return NextResponse.json({ error: 'Could not check opt-out' }, { status: 500 });
  }
  if (profile.activation_email_opt_out === true) {
    await fail('rejected', 'opted out');
    return NextResponse.json({ error: 'User opted out' }, { status: 422 });
  }

  try {
    const resendId = await sendAiLifecycleEmail({
      userId,
      to: draft.to_email as string,
      subject,
      bodyText,
      unsubscribeUrl: unsubscribeUrl(userId, 'activation'),
    });
    const { error: doneErr } = await supabaseAdmin
      .from('ai_drafts')
      .update({ status: 'sent', sent_at: new Date().toISOString(), resend_id: resendId, error: null })
      .eq('id', id);
    if (doneErr) console.error('⚠️ ai-drafts send: sent but not marked:', id, doneErr.message);
    console.log(`✉️ AI lifecycle draft ${id.slice(0, 8)} sent by ${reviewer}`);
    return NextResponse.json({ ok: true, resend_id: resendId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('❌ ai-drafts send failed:', id, message);
    await fail('failed', message);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
