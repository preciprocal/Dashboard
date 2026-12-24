"use client";
// components/referrals/InviteFriend.tsx
// Invite a friend, both get bonus credits (lib/referrals/friend.ts).
//
//   InviteFriendOffer   compact, inside the limit-reached gates. Free accounts
//                       only, and hidden once the cap is reached.
//   InviteFriendsPanel  Settings > Plan & Billing: rewards, link, progress.
//
// Both render nothing until /api/referrals answers, and nothing if it fails
// (for example before migration 0078 is applied). The *View exports take the
// summary as a prop, so they can be rendered without the API.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Gift, Linkedin, Mail, MessageCircle, Share2, UserPlus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { getDeviceFingerprint } from "@/lib/fingerprint";
import { useUsageTracking } from "@/lib/hooks/useUsageTracking";

export interface ReferralSummaryView {
  link: string;
  code: string;
  invited: number;
  pending: number;
  rewarded: number;
  cap: number;
  sharerBonus: string[];
  friendBonus: string[];
  sharerCredits: number;
  friendCredits: number;
}

function useReferrals(enabled = true): ReferralSummaryView | null {
  const [s, setS] = useState<ReferralSummaryView | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    getDeviceFingerprint().catch(() => null)
      .then(fp => fetch("/api/referrals", { headers: fp ? { "x-device-id": fp } : {} }))
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (live && j?.link) setS(j as ReferralSummaryView); })
      .catch(() => {});
    return () => { live = false; };
  }, [enabled]);
  return s;
}

// ─── Sharing ────────────────────────────────────────────────────────────────

const MESSAGE = "I've been using Preciprocal for job applications and interview prep. Sign up with my link and we both get free bonus credits:";

function shareTargets(link: string) {
  const text = `${MESSAGE} ${link}`;
  return [
    { key: "email", label: "Email", Icon: Mail,
      href: `mailto:?subject=${encodeURIComponent("Free credits on Preciprocal")}&body=${encodeURIComponent(text)}` },
    { key: "whatsapp", label: "WhatsApp", Icon: MessageCircle,
      href: `https://wa.me/?text=${encodeURIComponent(text)}` },
    { key: "linkedin", label: "LinkedIn", Icon: Linkedin,
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(link)}` },
  ];
}

function useCopy(link: string) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the link and copy it instead.");
    }
  };
  return { copied, copy };
}

function LinkField({ link, size = "md" }: { link: string; size?: "sm" | "md" }) {
  const { copied, copy } = useCopy(link);
  const h = size === "sm" ? "h-9" : "h-10";
  return (
    <div className={`flex items-center gap-1.5 ${h} pl-3 pr-1 rounded-[var(--r-md)] bg-[var(--bg-subtle)] ring-1 ring-inset ring-[var(--border)] focus-within:ring-[var(--border-strong)] transition-shadow`}>
      <input readOnly value={link.replace(/^https?:\/\//, "")} aria-label="Your invite link" onFocus={e => e.currentTarget.select()}
        className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-[var(--text-2)] font-mono tracking-tight truncate" />
      <button type="button" onClick={copy} aria-live="polite"
        className={`btn-primary !h-7 !px-3 !text-[12.5px] !rounded-[var(--r-sm)] justify-center flex-shrink-0 ${copied ? "!bg-[var(--success)] !text-white" : ""}`}>
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function ShareRow({ link, compact = false }: { link: string; compact?: boolean }) {
  const [canShare, setCanShare] = useState(false);
  useEffect(() => { setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"); }, []);
  const share = () =>
    navigator.share({ title: "Free credits on Preciprocal", text: MESSAGE, url: link }).catch(() => { /* closed */ });

  const btn = "inline-flex items-center gap-1.5 h-8 px-3 rounded-[var(--r)] text-[12.5px] font-medium text-[var(--text-2)] bg-white/[0.03] ring-1 ring-inset ring-[var(--border)] hover:bg-white/[0.06] hover:text-white hover:ring-[var(--border-hover)] transition-colors";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!compact && <span className="text-[12px] text-[var(--text-4)] mr-1">Share via</span>}
      {shareTargets(link).map(({ key, label, Icon, href }) => (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer" className={btn}>
          <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
        </a>
      ))}
      {canShare && (
        <button type="button" onClick={share} className={btn}>
          <Share2 className="w-3.5 h-3.5" aria-hidden="true" /> More
        </button>
      )}
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function Progress({ s }: { s: ReferralSummaryView }) {
  const slots = Array.from({ length: s.cap }, (_, i) => (i < s.rewarded ? "done" : i < s.rewarded + s.pending ? "pending" : "empty"));
  return (
    <div>
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-[var(--text-3)]">Friends rewarded</span>
        <span className="text-white font-medium tabular-nums">{s.rewarded} of {s.cap}</span>
      </div>
      <div className="mt-2 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${s.cap}, minmax(0, 1fr))` }} aria-hidden="true">
        {slots.map((k, i) => (
          <span key={i} className={`h-1.5 rounded-full ${k === "done" ? "bg-[var(--success)]" : k === "pending" ? "bg-[var(--accent)]/50" : "bg-white/[0.07]"}`} />
        ))}
      </div>
      {s.pending > 0 && (
        <p className="text-[11.5px] text-[var(--text-4)] mt-2">
          {s.pending} {s.pending === 1 ? "friend has" : "friends have"} signed up and will count after their first use.
        </p>
      )}
    </div>
  );
}

function RewardCard({ title, credits, lines, note, highlight }: { title: string; credits: number; lines: string[]; note?: string; highlight?: boolean }) {
  return (
    <div className={`rounded-[var(--r-lg)] p-4 ring-1 ring-inset ${highlight ? "bg-[var(--accent-subtle)] ring-[var(--accent-border)]" : "bg-white/[0.02] ring-[var(--border)]"}`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--text-3)]">{title}</p>
        <p className="text-[12px] text-[var(--text-3)]"><span className="font-display text-[20px] font-semibold text-white tabular-nums">{credits}</span> credits</p>
      </div>
      <ul className="mt-3 space-y-1.5">
        {lines.map(l => (
          <li key={l} className="flex items-start gap-2 text-[12.5px] text-[var(--text-2)]">
            <Check className={`w-3.5 h-3.5 mt-[2px] flex-shrink-0 ${highlight ? "text-[var(--accent-hover)]" : "text-[var(--success)]"}`} aria-hidden="true" />
            <span>{l}</span>
          </li>
        ))}
      </ul>
      {note && <p className="text-[11.5px] text-[var(--text-4)] mt-3">{note}</p>}
    </div>
  );
}

const STEPS = [
  { Icon: Share2, title: "Share your link", body: "Send it to a friend who is job hunting." },
  { Icon: UserPlus, title: "They sign up", body: "With your link, on their own account." },
  { Icon: Sparkles, title: "They try a feature", body: "After their first use, you both get credits." },
];

// ─── Settings panel ─────────────────────────────────────────────────────────

export function InviteFriendsPanelView({ s }: { s: ReferralSummaryView }) {
  const done = s.rewarded >= s.cap;
  return (
    <section className="glass-card overflow-hidden" aria-labelledby="invite-friends-h">
      <div className="px-5 py-4 border-b border-white/[0.06] flex items-center gap-3">
        <div className="w-9 h-9 rounded-[10px] flex items-center justify-center bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] flex-shrink-0">
          <Gift className="w-4 h-4 text-[var(--accent)]" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 id="invite-friends-h" className="text-[14px] font-semibold text-white">Invite friends, get free credits</h3>
          <p className="text-[12.5px] text-[var(--text-3)] mt-0.5">Both of you get bonus credits when a friend joins and tries Preciprocal.</p>
        </div>
        {done && (
          <span className="hidden sm:inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11.5px] font-medium text-[var(--success)] bg-[var(--success-subtle)]">
            <Check className="w-3 h-3" /> All rewards earned
          </span>
        )}
      </div>

      <div className="p-5 space-y-5">
        <div className="grid sm:grid-cols-2 gap-3">
          <RewardCard title="You, per friend" credits={s.sharerCredits} lines={s.sharerBonus} highlight />
          <RewardCard title="Your friend" credits={s.friendCredits} lines={s.friendBonus} note="On top of their own Free plan." />
        </div>

        <div className="space-y-3">
          <LinkField link={s.link} />
          <ShareRow link={s.link} />
        </div>

        <ol className="grid sm:grid-cols-3 gap-3">
          {STEPS.map(({ Icon, title, body }, i) => (
            <li key={title} className="flex sm:flex-col gap-3 sm:gap-2.5 rounded-[var(--r-lg)] p-3.5 bg-white/[0.02] ring-1 ring-inset ring-[var(--border)]">
              <span className="w-7 h-7 rounded-full flex items-center justify-center bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] text-[var(--text-2)] flex-shrink-0">
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
              <div>
                <p className="text-[13px] font-medium text-white"><span className="text-[var(--text-4)] tabular-nums mr-1">{i + 1}.</span>{title}</p>
                <p className="text-[12px] text-[var(--text-3)] mt-0.5">{body}</p>
              </div>
            </li>
          ))}
        </ol>

        <Progress s={s} />

        <p className="text-[11.5px] leading-relaxed text-[var(--text-4)] pt-4 border-t border-white/[0.06]">
          Bonus credits are used after your monthly allowance runs out, and they never expire. You earn them for up to {s.cap} friends;
          friends after that still get their own bonus. A second account of your own does not count, and bonus credits cannot be refunded or sent on.
        </p>
      </div>
    </section>
  );
}

export function InviteFriendsPanel() {
  const s = useReferrals();
  return s ? <InviteFriendsPanelView s={s} /> : null;
}

// ─── Inside a limit-reached gate ────────────────────────────────────────────

export function InviteFriendOfferView({ s }: { s: ReferralSummaryView }) {
  const left = s.cap - s.rewarded;
  return (
    <div className="mt-6 rounded-[var(--r-lg)] p-4 sm:p-5 bg-[var(--accent-subtle)] ring-1 ring-inset ring-[var(--accent-border)]">
      <div className="flex items-start gap-3">
        <span className="w-9 h-9 rounded-[10px] flex items-center justify-center bg-white/[0.06] ring-1 ring-inset ring-white/[0.1] flex-shrink-0">
          <Gift className="w-4 h-4 text-[var(--accent-hover)]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-white">Or invite a friend for free credits</p>
          <p className="text-[12.5px] text-[var(--text-3)] mt-0.5">
            You get <span className="text-white font-medium">{s.sharerCredits} bonus credits</span> and they get {s.friendCredits}, once they sign up with your link and try any feature.
            {left < s.cap && <> {left} {left === 1 ? "reward" : "rewards"} left.</>}
          </p>
        </div>
      </div>
      <div className="mt-4 space-y-2.5">
        <LinkField link={s.link} size="sm" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ShareRow link={s.link} compact />
          <Link href="/settings?section=billing" className="inline-flex items-center gap-1 text-[12.5px] text-[var(--text-3)] hover:text-white transition-colors">
            What you each get <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    </div>
  );
}

export function InviteFriendOffer() {
  const { usageData, loading } = useUsageTracking();
  const isFree = !loading && usageData?.plan === "free";
  const s = useReferrals(isFree);
  if (!isFree || !s || s.rewarded >= s.cap) return null;
  return <InviteFriendOfferView s={s} />;
}
