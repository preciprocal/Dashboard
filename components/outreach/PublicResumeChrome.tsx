// components/outreach/PublicResumeChrome.tsx
//
// The frame around the public resume page (app/r/[token]): a slim header and
// footer, no app sidebar. Seen by people who do not use Preciprocal, so it
// stays quiet and points at the student, not at us.
import Image from 'next/image';
import logo from '@/public/logo.png';

export default function PublicResumeChrome({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)]">
      <main className="flex-1 w-full max-w-[960px] mx-auto px-4 sm:px-6 py-6 sm:py-10">{children}</main>
      <footer className="w-full max-w-[960px] mx-auto px-4 sm:px-6 pb-8">
        <a href="https://preciprocal.com" target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-2 text-[12px] text-[var(--text-5)] hover:text-[var(--text-3)] transition-colors">
          <Image src={logo} alt="" width={16} height={16} className="w-4 h-4 rounded-[5px] opacity-70" />
          Shared with Preciprocal
        </a>
      </footer>
    </div>
  );
}
