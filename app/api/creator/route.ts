// app/api/creator/route.ts
// GET: the signed-in creator's link, code and numbers (lib/affiliates/creator.ts).
// 404 for anyone who is not an approved creator. Read with the service role:
// the affiliate tables have no public policies.
import { NextRequest, NextResponse } from 'next/server';
import { getAuthedUser } from '@/lib/auth/verify-request';
import { creatorForUser, creatorStats } from '@/lib/affiliates/creator';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const creator = await creatorForUser(user.supabaseUserId, user.email, { link: true });
  if (!creator) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  try {
    return NextResponse.json({ name: creator.name, ...(await creatorStats(creator)) }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    console.error('[creator] stats failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not load your numbers' }, { status: 500 });
  }
}
