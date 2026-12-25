'use client';
// app/(root)/new-year/page.tsx
//
// Where the Claim button in the New Year email lands (lib/email/new-year-pro.ts).
// Signed out: off to sign in, then back here. Pro is only granted when the
// person clicks Claim on this page, never by opening the link.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check, Gift, Loader2 } from 'lucide-react';
import { useSupabaseUser } from '@/lib/hooks/useSupabaseUser';

type Status = { window: 'early' | 'open' | 'ended'; claimed: boolean; proUntil: string };
type Result = { ok: boolean; title: string; message: string };

const day = (iso: string) =>
  new Date(Date.parse(iso) - 1).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' });

function Claim() {
  const params = useSearchParams();
  const router = useRouter();
  const [user, loading] = useSupabaseUser();
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const u = params.get('u') ?? '';
  const t = params.get('t') ?? '';

  useEffect(() => {
    if (!loading && !user) router.push(`/sign-in?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }, [loading, user, router]);

  useEffect(() => {
    if (!user) return;
    fetch(`/api/new-year-pro/claim?${new URLSearchParams({ u, t })}`, { cache: 'no-store' })
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error || 'This claim link is not valid.'); setStatus(j); })
      .catch(e => setError(e instanceof Error ? e.message : 'This claim link is not valid.'));
  }, [user, u, t]);

  const claim = async () => {
    setClaiming(true);
    try {
      const r = await fetch('/api/new-year-pro/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ u, t }) });
      const j = await r.json();
      const until = j.proUntil ? day(j.proUntil) : null;
      if (!r.ok) setResult({ ok: false, title: 'Could not claim', message: j.error || 'Please try again in a minute.' });
      else if (j.status === 'claimed') setResult({ ok: true, title: 'You are on Pro. Happy New Year!', message: `Pro is yours until ${until}. After that your account goes back to Free on its own, with nothing to cancel.` });
      else if (j.status === 'already_claimed') setResult({ ok: true, title: 'You already claimed this', message: `You have Pro until ${until}.` });
      else if (j.status === 'already_pro') setResult({ ok: true, title: 'You already have Pro', message: until ? `Your Pro access runs until ${until}, past the end of January, so there is nothing to add.` : 'Your current plan already includes everything in this offer.' });
      else if (j.status === 'ended') setResult({ ok: false, title: 'This offer has ended', message: 'The free January of Pro closed on January 31.' });
      else setResult({ ok: false, title: 'Not open yet', message: 'The offer opens on January 1.' });
    } catch {
      setResult({ ok: false, title: 'Could not claim', message: 'Could not reach the server. Check your connection and try again.' });
    } finally {
      setClaiming(false);
    }
  };

  let body: React.ReactNode;
  if (error) {
    body = (
      <>
        <h1 className="font-display text-[19px] font-semibold text-white">Link not valid</h1>
        <p className="text-[13.5px] text-[var(--text-3)] mt-2">{error}</p>
        <Link href="/" className="btn-secondary mt-6 inline-flex">Go to your dashboard</Link>
      </>
    );
  } else if (!status) {
    body = <div className="flex items-center gap-2 text-[13.5px] text-[var(--text-3)]"><Loader2 className="w-4 h-4 animate-spin" /> Loading your offer</div>;
  } else if (result || status.claimed || status.window !== 'open') {
    const r = result ?? (status.claimed
      ? { ok: true, title: 'You already claimed this', message: `You have Pro until ${day(status.proUntil)}.` }
      : status.window === 'ended'
        ? { ok: false, title: 'This offer has ended', message: 'The free January of Pro closed on January 31.' }
        : { ok: false, title: 'Not open yet', message: 'The offer opens on January 1. Come back then and click Claim.' });
    body = (
      <>
        <h1 className="font-display text-[19px] font-semibold text-white">{r.title}</h1>
        <p className="text-[13.5px] text-[var(--text-3)] mt-2">{r.message}</p>
        <Link href={r.ok ? '/jobs' : '/'} className={`${r.ok ? 'btn-primary' : 'btn-secondary'} mt-6 inline-flex`}>{r.ok ? 'Start using Pro' : 'Go to your dashboard'}</Link>
      </>
    );
  } else {
    body = (
      <>
        <p className="text-[12.5px] text-[var(--text-4)]">Happy New Year from Preciprocal</p>
        <h1 className="font-display text-[19px] font-semibold text-white mt-1">Your free January of Pro</h1>
        <p className="text-[13.5px] text-[var(--text-3)] mt-2">Everything in Pro, free until {day(status.proUntil)}.</p>
        <ul className="mt-5 space-y-2">
          {['No card needed', `Ends on ${day(status.proUntil)} with nothing to cancel`, 'Your account goes back to Free on its own, and everything you made stays'].map(line => (
            <li key={line} className="flex items-center gap-2.5 text-[13.5px] text-[var(--text-2)]"><Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />{line}</li>
          ))}
        </ul>
        <button onClick={claim} disabled={claiming} className="btn-primary w-full justify-center mt-6">
          {claiming && <Loader2 className="w-4 h-4 animate-spin" />} Claim your free January of Pro
        </button>
      </>
    );
  }

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-[460px] rounded-2xl bg-[#151618] shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_24px_60px_-16px_rgba(0,0,0,0.8)] p-6 sm:p-7 prc-fade">
        <span className="w-11 h-11 rounded-xl flex items-center justify-center bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] mb-5">
          <Gift className="w-5 h-5 text-[var(--text-2)]" />
        </span>
        {body}
      </div>
    </div>
  );
}

export default function NewYearClaimPage() {
  return <Suspense fallback={null}><Claim /></Suspense>;
}
