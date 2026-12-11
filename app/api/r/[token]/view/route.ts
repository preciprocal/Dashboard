// app/api/r/[token]/view/route.ts
//
// POST -> 204. Counts one view of a tracked resume link (app/r/[token]).
//
// Not the page load: mail security scanners (Safe Links, Mimecast, Proofpoint)
// fetch every link in an email before a person ever does. The page sends this
// beacon from the browser only after it has been visible for a couple of
// seconds, and here obvious bots, the student themselves, and repeats within
// 30 minutes are left out. What is stored: the time and 'desktop' or 'mobile'.
// No IP address, no raw user agent.
//
// The first counted view tells the student, with an in-app notification.
// Always answers 204, so the response says nothing about the link.
import { NextRequest, NextResponse } from 'next/server';
import { redis } from '@/lib/redis/redis-client';
import { supabaseAdmin } from '@/supabase/admin';
import { getAuthedUser } from '@/lib/auth/verify-request';
import { activeLinkByToken, isBotUa, uaClass } from '@/lib/outreach/links';

const DEDUPE_SECONDS = 30 * 60;
const done = () => new NextResponse(null, { status: 204 });

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const ua = req.headers.get('user-agent');
    if (isBotUa(ua)) return done();
    // Only from our own page. Browsers send this header; a missing one is let through.
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin') return done();

    const link = await activeLinkByToken(token);
    if (!link) return done();

    // The student checking their own link is not a reader.
    const viewer = await getAuthedUser(req).catch(() => null);
    if (viewer?.supabaseUserId === link.user_id) return done();

    // One counted view per link per 30 minutes: Redis when it is there, and
    // the last counted time either way.
    if (link.last_viewed_at && Date.now() - new Date(link.last_viewed_at).getTime() < DEDUPE_SECONDS * 1000) return done();
    if (redis) {
      const fresh = await redis.set(`olv:${link.id}`, '1', { nx: true, ex: DEDUPE_SECONDS }).catch(() => 'OK');
      if (fresh !== 'OK') return done();
    }

    const now = new Date().toISOString();
    // Conditional on the count read above, so two beacons at once count once
    // and only one of them sends the first-view notification.
    const { data: updated, error } = await supabaseAdmin.from('outreach_links')
      .update({ view_count: link.view_count + 1, last_viewed_at: now, first_viewed_at: link.first_viewed_at ?? now })
      .eq('id', link.id).eq('view_count', link.view_count)
      .select('id');
    if (error) throw error;
    if (!updated?.length) return done();

    const { error: vErr } = await supabaseAdmin.from('outreach_link_views').insert({ link_id: link.id, ua_class: uaClass(ua) });
    if (vErr) console.error('⚠️ outreach view row:', vErr.message);

    if (link.view_count === 0) {
      const who = link.recipient_name || link.recipient_email || 'a contact';
      const at = link.recipient_company ? ` at ${link.recipient_company}` : '';
      const { error: nErr } = await supabaseAdmin.from('notifications').insert({
        user_id: link.user_id, type: 'resume',
        title: 'Your resume link was opened',
        body: `Someone opened the resume link in your email to ${who}${at}. It may have been them, or someone they shared it with.`,
        action_url: '/job-tracker', action_label: 'Open tracker',
        metadata: { outreachLinkId: link.id, applicationId: link.application_id },
      });
      if (nErr) console.error('⚠️ outreach view notification:', nErr.message);
    }
  } catch (e) {
    console.error('⚠️ outreach view not counted:', e instanceof Error ? e.message : e);
  }
  return done();
}
