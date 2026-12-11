// app/api/outreach/links/route.ts
//
// Tracked resume links for notes sent from Find Contacts (lib/outreach/links.ts).
//
// GET   ?applicationId=           -> { links, resume }  the student's links, newest first,
//                                                     and the resume a link would show
// POST  { recipientEmail, ... }   -> { link }          a link for this note, or { link: null }
//                                                     when there is no resume or the table
//                                                     is not there yet (0075 not applied)
// PATCH { id, disabled }          -> { link }          turn a link off or back on
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthedUser } from '@/lib/auth/verify-request';
import { applyRateLimit } from '@/lib/ai/rate-limit';
import { supabaseAdmin } from '@/supabase/admin';
import { LINK_COLUMNS, currentResume, makeToken, toLink, type LinkRow } from '@/lib/outreach/links';

const uuid = z.string().uuid();

export async function GET(req: NextRequest) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const appId = req.nextUrl.searchParams.get('applicationId');
  const wantResume = req.nextUrl.searchParams.get('resume') === '1';
  let q = supabaseAdmin.from('outreach_links').select(LINK_COLUMNS)
    .eq('user_id', user.supabaseUserId)
    .order('created_at', { ascending: false })
    .limit(500);
  if (appId && uuid.safeParse(appId).success) q = q.eq('application_id', appId);

  const [{ data, error }, resume] = await Promise.all([
    q,
    wantResume ? currentResume(user.supabaseUserId).catch(() => null) : Promise.resolve(null),
  ]);
  if (error) console.error('⚠️ outreach links list (is 0075 applied?):', error.message);
  return NextResponse.json({
    links: error ? [] : (data as LinkRow[]).map(toLink),
    resume: resume ? { fileName: resume.fileName } : null,
  });
}

const createSchema = z.object({
  recipientEmail: z.string().trim().toLowerCase().email().max(254),
  recipientName: z.string().trim().max(200).optional().nullable(),
  recipientCompany: z.string().trim().max(200).optional().nullable(),
  applicationId: uuid.optional().nullable(),
  channel: z.enum(['gmail', 'outlook', 'mailto']),
});

export async function POST(req: NextRequest) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const limited = await applyRateLimit(req, user.userId, 'light');
  if (limited) return limited;

  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const { recipientEmail, recipientName, recipientCompany, channel } = parsed.data;

  try {
    const resume = await currentResume(user.supabaseUserId);
    if (!resume) return NextResponse.json({ link: null, reason: 'no_resume' });

    // Only the student's own application can be linked.
    let applicationId: string | null = null;
    if (parsed.data.applicationId) {
      const { data: app } = await supabaseAdmin.from('job_applications').select('id')
        .eq('id', parsed.data.applicationId).eq('user_id', user.supabaseUserId).maybeSingle();
      applicationId = (app?.id as string | undefined) ?? null;
    }

    // One link per recipient per application: opening the same note in a
    // second mail app, or again later, reuses it.
    let existing = supabaseAdmin.from('outreach_links').select(LINK_COLUMNS)
      .eq('user_id', user.supabaseUserId).eq('recipient_email', recipientEmail).is('disabled_at', null)
      .order('created_at', { ascending: false }).limit(1);
    existing = applicationId ? existing.eq('application_id', applicationId) : existing.is('application_id', null);
    const { data: found, error: findErr } = await existing;
    if (findErr) throw findErr;
    if (found?.[0]) {
      const row = found[0] as LinkRow;
      if (row.channel !== channel) await supabaseAdmin.from('outreach_links').update({ channel }).eq('id', row.id);
      return NextResponse.json({ link: toLink({ ...row, channel }) });
    }

    // A token collision is vanishingly unlikely; one retry covers it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error } = await supabaseAdmin.from('outreach_links').insert({
        token: makeToken(), user_id: user.supabaseUserId, application_id: applicationId,
        recipient_email: recipientEmail, recipient_name: recipientName || null,
        recipient_company: recipientCompany || null, channel,
      }).select(LINK_COLUMNS).single();
      if (!error && data) return NextResponse.json({ link: toLink(data as LinkRow) });
      if (error?.code !== '23505') throw error;
    }
    throw new Error('token collision twice');
  } catch (e) {
    // The note still opens, without a link.
    console.error('⚠️ outreach link not created (is 0075 applied?):', e instanceof Error ? e.message : e);
    return NextResponse.json({ link: null, reason: 'unavailable' });
  }
}

const patchSchema = z.object({ id: uuid, disabled: z.boolean() });

export async function PATCH(req: NextRequest) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  const { data, error } = await supabaseAdmin.from('outreach_links')
    .update({ disabled_at: parsed.data.disabled ? new Date().toISOString() : null })
    .eq('id', parsed.data.id).eq('user_id', user.supabaseUserId)
    .select(LINK_COLUMNS).maybeSingle();
  if (error) {
    console.error('❌ outreach link update:', error.message);
    return NextResponse.json({ error: 'Could not update the link. Please try again.' }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Link not found' }, { status: 404 });
  return NextResponse.json({ link: toLink(data as LinkRow) });
}
