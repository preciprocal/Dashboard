// app/api/r/[token]/resume/route.ts
//
// GET [?download=1] -> 302 to a five-minute signed URL for the resume behind a
// tracked link (app/r/[token]). The bucket stays private: each visit to the
// page, the embed or the download button asks for a fresh URL here. Not a
// counted view; that is the page's beacon (app/api/r/[token]/view).
import { NextRequest, NextResponse } from 'next/server';
import { activeLinkByToken, currentResume, resumeFileUrl } from '@/lib/outreach/links';

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const gone = () => new NextResponse('This link is no longer available.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const link = await activeLinkByToken(token);
    if (!link) return gone();
    const resume = await currentResume(link.user_id);
    if (!resume) return gone();
    const url = await resumeFileUrl(resume, req.nextUrl.searchParams.get('download') === '1');
    if (!url) return gone();
    const res = NextResponse.redirect(url, 302);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('Referrer-Policy', 'no-referrer');
    return res;
  } catch (e) {
    console.error('⚠️ tracked resume file:', e instanceof Error ? e.message : e);
    return gone();
  }
}
