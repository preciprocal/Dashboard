// app/api/new-year-pro/claim/route.ts
//
// The Claim button in the New Year email (lib/email/new-year-pro.ts) opens
// app/(root)/new-year, which calls this.
//
//   GET  ?u=<user id>&t=<token>   where the offer stands for this account
//   POST { u, t }                 claim it
//
// Both need the signed-in account to be the one the email went to: the token
// proves the link came from our email, the session proves who is clicking.

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthedUser } from '@/lib/auth/verify-request';
import { invalidateUserCache } from '@/lib/actions/auth.action';
import { supabaseAdmin } from '@/supabase/admin';
import { NEW_YEAR, claimKey, claimNewYearPro, claimWindow, verifyClaimToken } from '@/lib/email/new-year-pro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Link = z.object({ u: z.string().regex(/^[0-9a-f-]{36}$/i), t: z.string().regex(/^[0-9a-f]{32}$/) });

type Check =
  | { ok: false; res: NextResponse }
  | { ok: true; userId: string; firebaseId: string };

async function check(req: NextRequest, input: unknown): Promise<Check> {
  const user = await getAuthedUser(req);
  if (!user) return { ok: false, res: NextResponse.json({ error: 'Please sign in first.' }, { status: 401 }) };
  const link = Link.safeParse(input);
  if (!link.success || !verifyClaimToken(link.data.u, link.data.t)) {
    return { ok: false, res: NextResponse.json({ status: 'invalid', error: 'This claim link is not valid. Use the button in the email we sent you.' }, { status: 400 }) };
  }
  if (link.data.u !== user.supabaseUserId) {
    return { ok: false, res: NextResponse.json({ status: 'wrong_account', error: 'This offer was sent to a different account. Sign in with the email address that received it.' }, { status: 403 }) };
  }
  return { ok: true, userId: user.supabaseUserId, firebaseId: user.userId };
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const c = await check(req, { u: sp.get('u'), t: sp.get('t') });
  if (!c.ok) return c.res;
  const { data } = await supabaseAdmin.from('email_sends').select('resend_id').eq('resend_id', claimKey(c.userId)).maybeSingle();
  return NextResponse.json({
    window: claimWindow(),
    claimed: !!data,
    proUntil: new Date(NEW_YEAR.proUntil).toISOString(),
  });
}

export async function POST(req: NextRequest) {
  const c = await check(req, await req.json().catch(() => null));
  if (!c.ok) return c.res;
  try {
    const result = await claimNewYearPro(c.userId);
    if (result.status === 'claimed') {
      await invalidateUserCache(c.firebaseId);
      console.log(`🎉 New Year Pro claimed: uid=${c.userId}`);
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error('❌ New Year Pro claim failed:', err);
    return NextResponse.json({ error: 'Could not claim right now. Please try again in a minute.' }, { status: 500 });
  }
}
