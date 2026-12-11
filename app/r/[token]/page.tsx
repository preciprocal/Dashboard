// app/r/[token]/page.tsx
//
// The public page behind a tracked resume link from a student's outreach email
// (lib/outreach/links.ts). No sign-in: the reader is usually a recruiter.
// Opening it does not count as a view, because mail scanners open every link;
// ViewBeacon reports a view only once a person has had the page in front of
// them. The PDF comes through app/api/r/[token]/resume, which hands out a
// short-lived signed URL, so the storage bucket stays private.
//
// LayoutClient lists '/r/' as a public page, so it renders without the app
// shell and without the sign-in redirect.
import type { Metadata } from 'next';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { Download, ExternalLink, FileText } from 'lucide-react';
import { supabaseAdmin } from '@/supabase/admin';
import { activeLinkByToken, currentResume } from '@/lib/outreach/links';
import PublicResumeChrome from '@/components/outreach/PublicResumeChrome';
import ViewBeacon from '@/components/outreach/ViewBeacon';

type Props = { params: Promise<{ token: string }> };

// Shared by generateMetadata and the page, so one request reads once.
const load = cache(async (token: string) => {
  try {
    const link = await activeLinkByToken(token);
    if (!link) return null;
    const [resume, { data: profile }] = await Promise.all([
      currentResume(link.user_id),
      supabaseAdmin.from('profiles').select('name').eq('user_id', link.user_id).maybeSingle(),
    ]);
    if (!resume) return null;
    const name = ((profile?.name as string | null) ?? '').trim();
    return { name, fileName: resume.fileName };
  } catch (e) {
    console.error('⚠️ tracked resume page:', e instanceof Error ? e.message : e);
    return null;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const data = await load(token);
  return {
    title: data ? (data.name ? `${data.name}: Resume` : 'Resume') : 'Link not available',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function TrackedResumePage({ params }: Props) {
  const { token } = await params;
  const data = await load(token);
  if (!data) notFound();

  const file = `/api/r/${encodeURIComponent(token)}/resume`;
  const title = data.name || 'Resume';

  return (
    <PublicResumeChrome>
      <ViewBeacon token={token} />
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-[0.12em] text-[var(--text-4)]">Resume</p>
          <h1 className="font-display text-[26px] sm:text-[30px] font-semibold tracking-[-0.02em] text-[var(--text-1)] mt-1 break-words">{title}</h1>
        </div>
        <div className="flex gap-2 flex-shrink-0">
          <a href={file} target="_blank" rel="noopener noreferrer" className="btn-secondary !h-10 !text-[13px] flex-1 sm:flex-none justify-center"><ExternalLink className="w-4 h-4" /> Open</a>
          <a href={`${file}?download=1`} className="btn-primary !h-10 !text-[13px] flex-1 sm:flex-none justify-center"><Download className="w-4 h-4" /> Download PDF</a>
        </div>
      </header>

      {/* Phones and tablets mostly cannot show a PDF inside a page, so they get the file itself. */}
      <a href={file} target="_blank" rel="noopener noreferrer"
        className="sm:hidden mt-6 flex items-center gap-3 rounded-xl p-4 ring-1 ring-inset ring-white/[0.08] bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
        <span className="w-10 h-10 rounded-lg flex items-center justify-center bg-white/[0.04] ring-1 ring-inset ring-white/[0.08] flex-shrink-0"><FileText className="w-5 h-5 text-[var(--text-2)]" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-[var(--text-1)] truncate">{data.fileName}</span>
          <span className="block text-[12.5px] text-[var(--text-4)]">Tap to view the PDF</span>
        </span>
        <ExternalLink className="w-4 h-4 text-[var(--text-4)] flex-shrink-0" />
      </a>

      <div className="hidden sm:block mt-8 rounded-xl overflow-hidden ring-1 ring-inset ring-white/[0.08] bg-[var(--bg-surface)]">
        <iframe src={`${file}#view=FitH`} title={`${title} resume`} className="w-full h-[calc(100vh-220px)] min-h-[560px] block bg-white" />
      </div>
    </PublicResumeChrome>
  );
}
