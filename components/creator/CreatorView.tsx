"use client";
// components/creator/CreatorView.tsx
// What a creator affiliate sees on /creator: their link and code to share,
// and how they are doing. Data from app/api/creator. Referred users are never
// named; rows say "User 1", "User 2" in the order each first earned.
import { useEffect, useState } from "react";
import Link from "next/link";
import { Megaphone, Copy, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import PageHeader from "@/components/PageHeader";

interface Stats {
  name: string;
  link: string | null;
  code: string | null;
  ratePercent: number;
  months: number;
  clicks: number;
  signups: number;
  payingUsers: number;
  currency: string;
  pendingCents: number;
  readyCents: number;
  paidCents: number;
  recent: {
    id: string;
    month: string;
    user: string;
    period: number;
    planCents: number;
    commissionCents: number;
    status: "pending" | "ready" | "paid" | "void";
  }[];
}

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);

const monthOf = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric" });

const STATUS: Record<Stats["recent"][number]["status"], { label: string; cls: string }> = {
  pending: { label: "Held",         cls: "text-[var(--text-3)] bg-white/[0.04] ring-white/[0.08]" },
  ready:   { label: "Ready to pay", cls: "text-emerald-300 bg-emerald-500/[0.08] ring-emerald-400/20" },
  paid:    { label: "Paid",         cls: "text-[#c5cbf5] bg-[var(--accent-subtle)] ring-[var(--accent-border)]" },
  void:    { label: "Void",         cls: "text-[var(--text-5)] bg-white/[0.02] ring-white/[0.06] line-through" },
};

function CopyField({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Could not copy. Select the text and copy it instead.");
    }
  };
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium text-[var(--text-4)] uppercase tracking-[0.08em] mb-1.5">{label}</p>
      <div className="flex gap-2">
        <input readOnly value={value} aria-label={label} onFocus={e => e.currentTarget.select()}
          className="field flex-1 min-w-0 !h-10 !text-[13.5px] font-medium" />
        <button type="button" onClick={copy} className="btn-secondary !h-10 flex-shrink-0" aria-label={`Copy ${label.toLowerCase()}`}>
          {done ? <Check /> : <Copy />}
          <span className="hidden sm:inline">{done ? "Copied" : "Copy"}</span>
        </button>
      </div>
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="glass-card p-4 min-w-0">
      <p className="text-[12px] text-[var(--text-4)] truncate">{label}</p>
      <p className="text-[22px] font-semibold text-[var(--text-1)] tabular-nums mt-1 truncate">{value}</p>
      {hint && <p className="text-[11.5px] text-[var(--text-5)] mt-0.5 truncate">{hint}</p>}
    </div>
  );
}

export default function CreatorView() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "none" | "error">("loading");

  useEffect(() => {
    fetch("/api/creator")
      .then(async r => {
        if (r.status === 404) { setState("none"); return; }
        if (!r.ok) throw new Error();
        setStats(await r.json());
        setState("ok");
      })
      .catch(() => setState("error"));
  }, []);

  const header = (
    <PageHeader
      title="Creator"
      description="Your referral link, your code, and what you have earned."
      icon={<Megaphone strokeWidth={1.75} aria-hidden="true" />}
    />
  );

  if (state === "loading") {
    return (
      <div className="space-y-4 pt-4 pb-12">
        {header}
        <div className="glass-card p-8 flex items-center justify-center text-[var(--text-4)]">
          <Loader2 className="w-5 h-5 animate-spin" aria-label="Loading" />
        </div>
      </div>
    );
  }

  if (state !== "ok" || !stats) {
    return (
      <div className="space-y-4 pt-4 pb-12">
        {header}
        <div className="glass-card p-6">
          <p className="text-[15px] font-semibold text-[var(--text-1)]">
            {state === "none" ? "This account is not a creator account" : "Your numbers could not be loaded"}
          </p>
          <p className="text-[13px] text-[var(--text-3)] mt-1">
            {state === "none"
              ? "The creator dashboard opens for approved creators, signed in with the email they applied with."
              : "Please refresh the page in a moment."}
          </p>
          {state === "none" && <Link href="/" className="btn-secondary mt-4">Back to Overview</Link>}
        </div>
      </div>
    );
  }

  const m = (c: number) => money(c, stats.currency);

  return (
    <div className="space-y-4 pt-4 pb-12">
      {header}

      <section className="glass-card p-5" aria-labelledby="creator-share-h">
        <h3 id="creator-share-h" className="text-[15px] font-semibold text-[var(--text-1)]">Share</h3>
        <p className="text-[12.5px] text-[var(--text-4)] mt-0.5 mb-4">
          New accounts that sign up through your link, or use your code at checkout, are credited to you. Your code also takes 10% off their first paid month.
          You earn {stats.ratePercent}% of each paid Pro or Premium month for their first {stats.months} paid months.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {stats.link && <CopyField label="Your link" value={stats.link} />}
          {stats.code && <CopyField label="Your code" value={stats.code} />}
        </div>
        {!stats.link && !stats.code && (
          <p className="text-[13px] text-[var(--text-3)]">Your link and code are being set up.</p>
        )}
      </section>

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <Tile label="Clicks" value={stats.clicks.toLocaleString("en-US")} hint="On your link" />
        <Tile label="Sign-ups" value={stats.signups.toLocaleString("en-US")} hint="Accounts you referred" />
        <Tile label="Paying users" value={stats.payingUsers.toLocaleString("en-US")} />
        <Tile label="Earnings held" value={m(stats.pendingCents)} hint="Held for 60 days" />
        <Tile label="Ready to pay" value={m(stats.readyCents)} hint="Past the 60-day hold" />
        <Tile label="Paid to date" value={m(stats.paidCents)} />
      </div>

      <section className="glass-card p-5" aria-labelledby="creator-recent-h">
        <h3 id="creator-recent-h" className="text-[15px] font-semibold text-[var(--text-1)]">Recent commissions</h3>
        <p className="text-[12.5px] text-[var(--text-4)] mt-0.5 mb-4">
          One row per paid month. A refunded or disputed payment voids its commission.
        </p>
        {stats.recent.length === 0 ? (
          <p className="text-[13px] text-[var(--text-3)]">No commissions yet. They appear here when someone you referred pays for a month.</p>
        ) : (
          <div className="overflow-x-auto -mx-5 px-5">
            <table className="w-full min-w-[520px] text-[13px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-[0.08em] text-[var(--text-4)]">
                  <th className="font-medium pb-2 pr-3">Month</th>
                  <th className="font-medium pb-2 pr-3">User</th>
                  <th className="font-medium pb-2 pr-3 text-right">Plan amount</th>
                  <th className="font-medium pb-2 pr-3 text-right">Commission</th>
                  <th className="font-medium pb-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {stats.recent.map(r => (
                  <tr key={r.id} className="text-[var(--text-2)]">
                    <td className="py-2.5 pr-3 whitespace-nowrap">{monthOf(r.month)}</td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">{r.user} <span className="text-[var(--text-5)]">· month {r.period}</span></td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{m(r.planCents)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-[var(--text-1)]">{m(r.commissionCents)}</td>
                    <td className="py-2.5">
                      <span className={`inline-flex items-center h-6 px-2 rounded-md text-[11.5px] font-medium ring-1 ring-inset whitespace-nowrap ${STATUS[r.status].cls}`}>
                        {STATUS[r.status].label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
