// app/r/[token]/not-found.tsx
// A tracked resume link that is unknown, turned off by the student, or whose
// resume was removed. Sent with a 404 status (notFound() in page.tsx).
import type { Metadata } from 'next';
import { Link2Off } from 'lucide-react';
import PublicResumeChrome from '@/components/outreach/PublicResumeChrome';

export const metadata: Metadata = {
  title: 'Link not available',
  robots: { index: false, follow: false },
};

export default function ResumeLinkNotFound() {
  return (
    <PublicResumeChrome>
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="max-w-[400px] text-center">
          <span className="w-11 h-11 rounded-xl flex items-center justify-center bg-white/[0.04] ring-1 ring-inset ring-white/[0.08] mx-auto"><Link2Off className="w-5 h-5 text-[var(--text-3)]" /></span>
          <h1 className="font-display text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-1)] mt-5">This link is no longer available</h1>
          <p className="text-[13.5px] text-[var(--text-3)] mt-2 leading-relaxed">The person who shared it may have turned it off or replaced it. If you were expecting a resume, reply to their email and ask for a new link.</p>
        </div>
      </div>
    </PublicResumeChrome>
  );
}
