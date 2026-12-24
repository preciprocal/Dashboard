// app/(root)/settings/page.tsx
'use client';
import { extensionStoreUrl } from '@/lib/extension';
import { Target as ExtTarget, ShieldCheck as ExtShield, Lightbulb as ExtBulb, Zap as ExtZap } from 'lucide-react';
import { Breadcrumbs, crumbsFor } from '@/components/PageHeader';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useSupabaseUser } from '@/lib/hooks/useSupabaseUser';
import { supabase } from '@/supabase/client';
import { toast } from 'sonner';
import AnimatedLoader from '@/components/loader/AnimatedLoader';
import ExtensionConnection from '@/components/ExtensionConnection';
import RefundPanel from '@/components/billing/RefundPanel';
import GroupPacksPanel from '@/components/billing/GroupPacksPanel';
import SendCreditsPanel from '@/components/billing/SendCreditsPanel';
import { InviteFriendsPanel } from '@/components/referrals/InviteFriend';
import AutoPayPanel from '@/components/billing/AutoPayPanel';
import BillingPanel from '@/components/billing/BillingPanel';
import DevicesPanel from '@/components/settings/DevicesPanel';
import JobSetupPanel from '@/components/settings/JobSetupPanel';
import GoogleCalendarSettings, { useCalendarStatus } from '@/components/calendar/GoogleCalendarSettings';
import {
  USAGE_LIMITS, FEATURE_NAMES, isUnlimited, type FeatureType,
} from '@/lib/config/usage-limits';
import {
  Bell, User, Shield, CreditCard, Chrome, Loader2,
  AlertTriangle, Check, Eye, EyeOff, Trash2, Mail, Lock, Zap,
  Star, AlertCircle, RefreshCw, ExternalLink, Building2, Link2, RotateCcw, MonitorSmartphone, Plug, Briefcase,
} from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';

// ─── Types ────────────────────────────────────────────────────────────────────

// Named after senders that exist. The previous three (email,
// interviewReminders, systemUpdates) were read by nothing, and two of them
// described mail this product has never sent. See lib/notifications/preferences.ts.
interface NotificationSettings {
  supportReplies: boolean;
  weeklyDigest: boolean;
  activation: boolean;
  coaching: boolean;
  jobAlerts: boolean;
  productUpdates: boolean;
}
interface AppSettings {
  notifications: NotificationSettings;
}
const defaultSettings: AppSettings = {
  notifications: { supportReplies: true, weeklyDigest: true, activation: true, coaching: true, jobAlerts: true, productUpdates: true },
};
interface PlanInfo {
  name: string;
  // 'admin' is a real tier, not a flavour of Premium. profiles.is_admin
  // grants uncapped usage, and labelling it "Premium Plan" put "Unlimited"
  // beside a plan name that is capped on every feature.
  tier: 'free' | 'pro' | 'enterprise' | 'admin';
  /** Raw key from /api/usage - 'admin' is a real value and is not a tier. */
  planKey: string;
  /** The whole quota table, so the panel is not limited to two features. */
  limits: Record<string, number>;
  usage:  Record<string, number>;
}

/** Order the usage rows are shown in. Leads with what people compare plans on. */
const USAGE_ROWS: { key: FeatureType; usageKey: string }[] = [
  { key: 'applications',          usageKey: 'applicationsUsed' },
  { key: 'interviews',            usageKey: 'interviewsUsed' },
  { key: 'resumes',               usageKey: 'resumesUsed' },
  { key: 'coverLetters',          usageKey: 'coverLettersUsed' },
  { key: 'studyPlans',            usageKey: 'studyPlansUsed' },
  { key: 'debriefAnalyses',       usageKey: 'debriefAnalysesUsed' },
  { key: 'interviewDebriefs',     usageKey: 'interviewDebriefsUsed' },
  { key: 'linkedinOptimisations', usageKey: 'linkedinOptimisationsUsed' },
  { key: 'coldOutreach',          usageKey: 'coldOutreachUsed' },
  { key: 'findContacts',          usageKey: 'findContactsUsed' },
  { key: 'jobTracker',            usageKey: 'jobTrackerUsed' },
];

// ─── Design-system primitives ─────────────────────────────────────────────────

function SectionCard({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`glass-card overflow-hidden ${className}`}>
      {children}
    </div>
  );
}

function SectionHeader({
  icon: Icon, title, subtitle,
}: {
  icon: React.ElementType; iconColor?: string; iconBg?: string; title: string; subtitle: string;
}) {
  return (
    <div className="px-5 py-4 border-b border-white/[0.06] flex items-center gap-3">
      <div className="w-9 h-9 rounded-[10px] flex items-center justify-center bg-white/[0.04] ring-1 ring-inset ring-white/[0.07] flex-shrink-0">
        <Icon className="w-4 h-4 text-[var(--accent)]" />
      </div>
      <div className="min-w-0">
        <h3 className="text-[14px] font-semibold text-white">{title}</h3>
        <p className="text-[12.5px] text-[var(--text-3)] mt-0.5">{subtitle}</p>
      </div>
    </div>
  );
}

function Toggle({
  checked, onChange, disabled, color = 'emerald',
}: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; color?: string;
}) {
  const colorMap: Record<string, string> = {
    emerald: 'peer-checked:bg-emerald-600',
    blue:    'peer-checked:bg-blue-600',
    purple:  'peer-checked:bg-purple-600',
  };
  return (
    <label className="relative inline-flex items-center cursor-pointer">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
        disabled={disabled} className="sr-only peer" />
      <div className={`w-10 h-5 bg-white/[0.08] rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-disabled:opacity-50 ${colorMap[color] ?? colorMap.emerald}`} />
    </label>
  );
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium text-slate-400 mb-1.5">{label}</label>
      {children}
    </div>
  );
}

function Input({ ...props }: React.InputHTMLAttributes<HTMLInputElement> & { className?: string }) {
  return (
    <input
      {...props}
      className={`w-full px-3.5 py-2.5 bg-white/[0.042] border border-white/[0.08] rounded-xl text-sm text-white
                  placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/40 focus:border-indigo-500/30
                  disabled:opacity-40 disabled:cursor-not-allowed transition-all ${props.className ?? ''}`}
    />
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [user, loading] = useSupabaseUser();
  const router = useRouter();

  const [activeSection,   setActiveSection]   = useState('account');
  // Google Calendar. The Integrations tab only appears once it is configured
  // (env vars and migration 0063), so it never shows a dead button.
  const calendar = useCalendarStatus(!!user);
  // Same source as the sidebar and Profile, so the three never disagree.
  const [profileName, setProfileName] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    let live = true;
    supabase.from('profiles').select('name').eq('user_id', user.id).maybeSingle()
      .then(({ data }) => { if (live) setProfileName((data?.name as string | undefined)?.trim() || null); });
    return () => { live = false; };
  }, [user]);
  const [pageLoading,     setPageLoading]     = useState(true);
  const [savingEmail,     setSavingEmail]     = useState(false);
  const [savingPassword,  setSavingPassword]  = useState(false);
  const [savingNotifKey,  setSavingNotifKey]  = useState<string | null>(null);
  const [settings,        setSettings]        = useState<AppSettings>(defaultSettings);
  const notifTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ?section=notifications deep-links a tab. Unsubscribe emails and pages send
  // people here to turn mail back on, and landing on Account left them hunting.
  // Read from window rather than useSearchParams, which would need a Suspense
  // boundary around the whole page.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('section');
    if (requested && ['account', 'job-setup', 'notifications', 'security', 'devices', 'billing', 'extension', 'integrations', 'danger'].includes(requested)) {
      setActiveSection(requested);
    }
  }, []);

  // Email form
  const [newEmail,          setNewEmail]          = useState('');
  const [emailPassword,     setEmailPassword]     = useState('');
  const [showEmailPassword, setShowEmailPassword] = useState(false);

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword,     setNewPassword]     = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw,   setShowCurrentPw]   = useState(false);
  const [showNewPw,       setShowNewPw]       = useState(false);

  // Usage stats
  const [plan, setPlan] = useState<PlanInfo>({
    name: 'Free Plan', tier: 'free', planKey: 'free',
    limits: USAGE_LIMITS.free as unknown as Record<string, number>,
    usage: {},
  });
  const [statsLoading, setStatsLoading] = useState(true);

  // Danger zone
  const [deletionReason, setDeletionReason] = useState('');

  // ── Auth guard ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!loading && !user) router.push('/sign-in');
  }, [loading, user, router]);

  useEffect(() => {
    if (user) { setNewEmail(user.email ?? ''); loadSettings(); loadStats(); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const loadStats = async () => {
    if (!user) return;
    setStatsLoading(true);
    try {
      // /api/usage is the single source of truth for plan + limits + usage,
      // backed by the same USAGE_LIMITS table lib/ai/usage-guard.ts gates on.
      //
      // This previously called /api/user and /api/interviews, neither of which
      // exists. Both 404'd, so userData was always null and every account -
      // including paying ones - rendered as "Free Plan" with hardcoded
      // fallback limits that did not match the real quotas either.
      // No Authorization header needed: the Supabase session cookie is sent
      // automatically for this same-origin request.
      const usageRes = await fetch('/api/usage');
      if (!usageRes.ok) throw new Error(`usage ${usageRes.status}`);
      const usage = await usageRes.json() as {
        plan: string;
        limits: Record<string, number>;
        usage: Record<string, number>;
      };

      const tierMap: Record<string, PlanInfo['tier']> = {
        free: 'free', pro: 'pro', premium: 'enterprise',
        admin: 'admin', starter: 'free',
      };
      const tier = tierMap[usage.plan] ?? 'free';
      const tierNames: Record<PlanInfo['tier'], string> = {
        free: 'Free Plan', pro: 'Pro Plan', enterprise: 'Premium Plan',
        admin: 'Admin Account',
      };

      setPlan({
        name: tierNames[tier], tier, planKey: usage.plan,
        limits: usage.limits, usage: usage.usage,
      });
    } catch (err) {
      console.error('Failed to load stats:', err);
    } finally {
      setStatsLoading(false);
    }
  };

  const loadSettings = async () => {
    if (!user) return;
    setPageLoading(true);
    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        const data = await res.json();
        if (data.settings) setSettings(data.settings);
      }
    } catch (err) { console.error(err); }
    finally { setPageLoading(false); }
  };

  const handleUpdateEmail = async () => {
    if (!user || !user.email) return;
    if (!newEmail.trim() || newEmail === user.email) { toast.info('Enter a different email address'); return; }
    if (!emailPassword) { toast.error('Enter your current password to confirm'); return; }
    setSavingEmail(true);
    try {
      // Re-verify the current password before allowing an email change.
      const { error: reauthError } = await supabase.auth.signInWithPassword({ email: user.email, password: emailPassword });
      if (reauthError) { toast.error('Incorrect password'); return; }

      const { error } = await supabase.auth.updateUser({ email: newEmail.trim() });
      if (error) {
        if (error.message.toLowerCase().includes('already')) toast.error('Email already in use');
        else toast.error(error.message || 'Failed to update email');
        return;
      }
      toast.success('Confirmation link sent to your new email - click it to finish the change');
      // Recorded, and the current address is told, in case it was not them.
      void fetch('/api/account/security-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ type: 'email_change_requested', newEmail: newEmail.trim() }) }).catch(() => undefined);
      setEmailPassword('');
    } catch {
      toast.error('Failed to update email');
    } finally { setSavingEmail(false); }
  };

  const handleUpdatePassword = async () => {
    if (!user || !user.email) return;
    if (newPassword.length < 8)         { toast.error('New password must be at least 8 characters'); return; }
    if (newPassword !== confirmPassword) { toast.error('Passwords do not match'); return; }
    setSavingPassword(true);
    try {
      // Re-verify the current password before allowing a password change.
      const { error: reauthError } = await supabase.auth.signInWithPassword({ email: user.email, password: currentPassword });
      if (reauthError) { toast.error('Current password is incorrect'); return; }

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) { toast.error(error.message || 'Failed to update password'); return; }
      toast.success('Password updated successfully');
      void fetch('/api/account/security-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ type: 'password_changed' }) }).catch(() => undefined);
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
    } catch {
      toast.error('Failed to update password');
    } finally { setSavingPassword(false); }
  };

  const toggleNotification = useCallback(async (key: keyof NotificationSettings, value: boolean) => {
    if (!user) return;
    const applyUpdate = (prev: AppSettings): AppSettings => ({
      ...prev, notifications: { ...prev.notifications, [key]: value },
    });
    setSettings(applyUpdate);
    if (notifTimer.current) clearTimeout(notifTimer.current);
    setSavingNotifKey(key);
    notifTimer.current = setTimeout(async () => {
      try {
        setSettings(prev => {
          const next = applyUpdate(prev);
          (async () => {
            const res = await fetch('/api/settings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ settings: next }),
            });
            if (res.ok) toast.success('Saved', { duration: 1200 });
            else {
              setSettings(p => ({ ...p, notifications: { ...p.notifications, [key]: !value } }));
              toast.error('Failed to save');
            }
            setSavingNotifKey(null);
          })();
          return prev;
        });
      } catch {
        setSettings(p => ({ ...p, notifications: { ...p.notifications, [key]: !value } }));
        toast.error('Failed to save');
        setSavingNotifKey(null);
      }
    }, 400);
  }, [user]);

  // A closure request is a support ticket, not a mail draft: a draft the user
  // closes, or sends from no mail client at all, left no record anywhere. The
  // ticket is in the support queue and the ERP, and ticket-created emails the
  // team and confirms receipt to the user, which starts the legal clock.
  const [closureSent, setClosureSent] = useState(false);
  const [closureSending, setClosureSending] = useState(false);
  const handleRequestDeletion = async () => {
    if (!user || closureSending) return;
    setClosureSending(true);
    try {
      const name = (user.user_metadata?.name as string) || (user.user_metadata?.full_name as string) || 'User';
      const message = [
        'I would like to close my account and have all associated data deleted.',
        '',
        `Reason: ${deletionReason.trim() || 'Not provided'}`,
        '',
        `Account ID: ${user.id}`,
        `Sign-in method: ${isGoogleUser ? 'Google' : 'Email and password'}`,
        `Member since: ${user.created_at ?? 'unknown'}`,
      ].join('\n');
      const { data: created, error } = await supabase.from('support_tickets').insert({
        user_id: user.id, user_email: user.email, user_name: name,
        subject: 'Account closure request', message, category: 'account', priority: 'high', status: 'open',
      }).select('id').single();
      if (error || !created) throw error ?? new Error('No ticket');
      await fetch('/api/support/ticket-created', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: created.id }),
      }).catch(() => undefined);
      setClosureSent(true);
      toast.success('Closure request received. We will email you to confirm.');
    } catch {
      toast.error('Could not send the request. Please email support@preciprocal.com.');
    } finally {
      setClosureSending(false);
    }
  };

  const isGoogleUser  = (user?.app_metadata?.providers as string[] | undefined)?.includes('google') ?? false;
  const avatarUrl     = user?.user_metadata?.avatar_url as string | undefined;
  const userInitials  = ((user?.user_metadata?.name as string) || (user?.user_metadata?.full_name as string) || user?.email || 'U').split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
  // null = nothing to draw. isUnlimited(-1) short-circuits before the divide,
  // which previously produced a negative width for uncapped plans and NaN% for
  // limit 0. Both rendered as an invisible bar next to a "0 / -1" label.
  const usagePct = (used: number, limit: number): number | null => {
    if (isUnlimited(limit) || limit <= 0) return null;
    return Math.min(100, Math.round((used / limit) * 100));
  };

  if (loading || pageLoading) return <AnimatedLoader isVisible loadingText="Loading settings…" showNavigation />;
  if (!user) return null;

  const sections = [
    { id: 'account',       label: 'Account',          icon: User,          danger: false, badge: null },
    { id: 'job-setup',     label: 'Job setup',        icon: Briefcase,     danger: false, badge: null },
    { id: 'notifications', label: 'Notifications',    icon: Bell,          danger: false, badge: null },
    { id: 'security',      label: 'Security',         icon: Shield,        danger: false, badge: null },
    { id: 'devices',       label: 'Devices',          icon: MonitorSmartphone, danger: false, badge: null },
    { id: 'billing',       label: 'Plan & Billing',   icon: CreditCard,    danger: false, badge: plan.tier === 'free' ? 'Upgrade' : null },
    { id: 'extension',     label: 'Extension',        icon: Chrome,        danger: false, badge: null },
    ...(calendar.status.configured ? [{ id: 'integrations', label: 'Integrations', icon: Plug, danger: false, badge: calendar.status.broken ? 'Fix' : null }] : []),
    { id: 'danger',        label: 'Danger Zone',      icon: AlertTriangle, danger: true,  badge: null },
  ];

  return (
    <div className="space-y-6 px-4 sm:px-0 pt-4 pb-12">

      {/* ── Page Header ── */}
      <header>
        <Breadcrumbs crumbs={crumbsFor('/settings', 'Settings')} className="mb-2.5" />
        <div className="flex items-center gap-4">
          <div className="relative flex-shrink-0">
            {avatarUrl ? (
              <Image src={avatarUrl} alt="Profile" width={48} height={48} className="rounded-xl object-cover" />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-[var(--accent)] flex items-center justify-center text-white font-semibold text-lg">{userInitials}</div>
            )}
            <div className="absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-emerald-500 border-2 border-[var(--sheet)]" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-[24px] font-semibold text-white tracking-[-0.024em] leading-tight">Settings</h1>
            <p className="text-[13px] text-[var(--text-3)] mt-1 truncate flex items-center gap-2">
              <span className="truncate">{(user.user_metadata?.name as string) || (user.user_metadata?.full_name as string) || user.email}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 h-5 px-2 rounded-md text-[11px] font-medium text-[var(--text-2)] bg-white/[0.05] ring-1 ring-inset ring-white/[0.07] flex-shrink-0">
                {plan.tier === 'pro' && <Star className="w-3 h-3" />}{plan.tier === 'enterprise' && <Building2 className="w-3 h-3" />}{plan.name}
              </span>
              {isGoogleUser && <span className="hidden sm:inline-flex h-5 px-2 items-center rounded-md text-[11px] text-[var(--text-3)] bg-white/[0.04] ring-1 ring-inset ring-white/[0.06] flex-shrink-0">Google</span>}
            </p>
          </div>
        </div>
      </header>

      <div className="lg:grid lg:grid-cols-[210px_minmax(0,1fr)] lg:gap-8 lg:items-start space-y-4 lg:space-y-0">
      {/* ── Sections: a column on desktop, a scrolling row on phones ── */}
      <nav aria-label="Settings sections" className="lg:sticky lg:top-24">
        <div className="relative lg:hidden">
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 z-10 bg-gradient-to-l from-[var(--sheet)] to-transparent" />
          <div className="flex overflow-x-auto border-b border-white/[0.07]" style={{ scrollbarWidth: 'none' }}>
            {sections.map(s => {
              const on = activeSection === s.id;
              return (
                <button key={s.id} onClick={e => { setActiveSection(s.id); e.currentTarget.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }}
                  className={`relative flex-shrink-0 flex items-center gap-2 px-3.5 h-11 text-[13px] font-medium whitespace-nowrap transition-colors ${on ? (s.danger ? 'text-rose-300' : 'text-white') : 'text-[var(--text-3)] hover:text-white'}`}>
                  <s.icon className="w-4 h-4" />{s.label}
                  {s.badge && <span className="text-[10px] px-1.5 py-[3px] rounded-full bg-[var(--accent-subtle)] text-[#c5cbf5] ring-1 ring-inset ring-[var(--accent-border)] font-semibold leading-none">{s.badge}</span>}
                  {on && <span className={`absolute left-2 right-2 -bottom-px h-[2px] rounded-full ${s.danger ? 'bg-rose-400' : 'bg-white'}`} />}
                </button>
              );
            })}
          </div>
        </div>
        <div className="hidden lg:block space-y-px">
          {sections.map(s => {
            const on = activeSection === s.id;
            return (
              <button key={s.id} onClick={() => setActiveSection(s.id)} aria-current={on ? 'page' : undefined}
                className={`group w-full flex items-center gap-2.5 h-9 px-3 rounded-lg text-[13px] text-left transition-colors ${s.danger ? 'mt-3' : ''} ${on ? (s.danger ? 'bg-rose-500/[0.08] text-rose-300 font-medium' : 'bg-white/[0.06] text-white font-medium shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]') : (s.danger ? 'text-[var(--text-3)] hover:text-rose-300 hover:bg-rose-500/[0.05]' : 'text-[var(--text-3)] hover:text-white hover:bg-white/[0.04]')}`}>
                <s.icon className={`w-4 h-4 flex-shrink-0 ${on && !s.danger ? 'text-[var(--accent)]' : ''}`} />
                <span className="flex-1 truncate">{s.label}</span>
                {s.badge && <span className="text-[10px] px-1.5 py-[3px] rounded-full bg-[var(--accent-subtle)] text-[#c5cbf5] ring-1 ring-inset ring-[var(--accent-border)] font-semibold leading-none">{s.badge}</span>}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ── Content ── */}
      <div className="space-y-4">

        {/* ════ ACCOUNT ════ */}
        {activeSection === 'account' && (
          <SectionCard>
            <SectionHeader icon={User} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
              title="Account Overview" subtitle="Your profile and account details" />
            <div className="p-5 space-y-5">
              <div className="flex items-center gap-4 pb-5 border-b border-white/[0.06]">
                {avatarUrl ? (
                  <Image src={avatarUrl} alt="Avatar" width={56} height={56} className="rounded-xl flex-shrink-0" />
                ) : (
                  <div className="w-14 h-14 rounded-xl bg-[var(--accent)] flex items-center justify-center text-white font-bold text-xl flex-shrink-0">
                    {userInitials}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-white font-semibold text-sm truncate">{profileName || (user.user_metadata?.name as string) || (user.user_metadata?.full_name as string) || 'No name set'}</p>
                  <p className="text-slate-400 text-xs mt-0.5 truncate">{user.email}</p>
                  <div className="flex items-center gap-2 mt-2">
                    <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium border ${
                      plan.tier === 'free'
                        ? 'bg-slate-800/60 text-slate-400 border-slate-700/50'
                        : 'bg-blue-500/10 text-blue-400 border-blue-500/20'
                    }`}>
                      {plan.tier === 'pro' && <Star className="w-2.5 h-2.5" />}
                      {plan.name}
                    </span>
                  </div>
                </div>
                <Link href="/profile"
                  className="flex-shrink-0 inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white
                             border border-white/[0.06] hover:border-white/10 px-3 py-2 rounded-xl transition-all">
                  <Link2 className="w-3.5 h-3.5" /> Edit Profile
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  { label: 'Account ID',    value: user.id.slice(0, 20) + '…', mono: true },
                  {
                    label: 'Sign-in method', value: isGoogleUser ? 'Google' : 'Email & Password',
                    badge: isGoogleUser
                      ? { text: 'Google', color: 'bg-blue-500/10 border-blue-500/20 text-blue-400' }
                      : { text: 'Email',  color: 'bg-slate-700/50 border-slate-600/40 text-slate-300' },
                  },
                  {
                    label: 'Email verified', value: user.email_confirmed_at ? 'Verified' : 'Not verified',
                    badge: user.email_confirmed_at
                      ? { text: 'Verified',   color: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' }
                      : { text: 'Unverified', color: 'bg-orange-500/10 border-orange-500/20 text-orange-400'   },
                  },
                  {
                    label: 'Member since', value: user.created_at
                      ? new Date(user.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '-',
                  },
                  {
                    label: 'Last sign-in', value: user.last_sign_in_at
                      ? new Date(user.last_sign_in_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-',
                  },
                ].map(({ label, value, mono, badge }) => (
                  <div key={label} className="flex flex-col gap-1.5 p-3.5 rounded-xl bg-white/[0.035] border border-white/[0.05] hover:border-white/[0.08] transition-colors">
                    <span className="text-[11px] text-slate-400 font-semibold uppercase tracking-wider">{label}</span>
                    {badge ? (
                      <span className={`self-start inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full border ${badge.color}`}>
                        <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />{badge.text}
                      </span>
                    ) : (
                      <span className={`text-sm text-slate-200 ${mono ? 'font-mono' : 'font-medium'}`}>{value}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </SectionCard>
        )}

        {/* ════ NOTIFICATIONS ════ */}
        {activeSection === 'notifications' && (
          <SectionCard>
            <SectionHeader icon={Bell} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
              title="Notification Preferences" subtitle="Changes are saved automatically" />
            <div className="p-5 space-y-2">
              {(
                [
                  { key: 'supportReplies' as const, label: 'Support replies',  desc: 'Email me when the support team answers one of my tickets. Replies always appear in the app regardless.' },
                  { key: 'weeklyDigest'   as const, label: 'Weekly digest',    desc: 'A Monday summary of your applications, interviews and progress.' },
                  { key: 'jobAlerts'      as const, label: 'New job matches', desc: 'Sunday evenings and Wednesday mornings, new postings that match your job setup. Only sent when there are new ones.' },
                  { key: 'coaching'       as const, label: 'Application coaching', desc: 'When an application in your tracker changes stage, an email the next morning on what to do next. One a day at most.' },
                  { key: 'activation'     as const, label: 'Next-step suggestions', desc: 'Up to three Tuesday emails after you sign up, each suggesting one feature you have not tried yet.' },
                  { key: 'productUpdates' as const, label: 'Product updates',  desc: 'Occasional announcements of new features. Personal emails from our team have their own unsubscribe link.' },
                ] satisfies { key: keyof NotificationSettings; label: string; desc: string }[]
              ).map(item => {
                const isSaving = savingNotifKey === item.key;
                return (
                  <div key={item.key}
                    className="flex items-center justify-between p-3.5 rounded-xl border border-white/[0.05] bg-white/[0.025] hover:bg-white/[0.072] transition-colors gap-4">
                    <div className="flex-1 min-w-0">
                      <h4 className="text-white text-sm font-medium">{item.label}</h4>
                      <p className="text-slate-400 text-xs mt-0.5 leading-relaxed">{item.desc}</p>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {isSaving && <Loader2 className="w-3 h-3 text-emerald-400 animate-spin" />}
                      <Toggle checked={settings.notifications[item.key]} onChange={v => toggleNotification(item.key, v)} disabled={isSaving} />
                    </div>
                  </div>
                );
              })}
              <p className="text-xs text-slate-500 leading-relaxed px-1 pt-1">
                Security and account email - password resets, new-device alerts and
                billing receipts - is always sent and cannot be turned off.
              </p>
            </div>
          </SectionCard>
        )}

        {/* ════ SECURITY ════ */}
        {activeSection === 'job-setup' && <JobSetupPanel />}

        {activeSection === 'devices' && <DevicesPanel />}

        {activeSection === 'security' && (
          <div className="space-y-4">
            {isGoogleUser ? (
              <SectionCard>
                <SectionHeader icon={Shield} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                  title="Security" subtitle="Your account security settings" />
                <div className="p-5">
                  <div className="flex items-start gap-3 p-4 bg-white/[0.02] ring-1 ring-inset ring-white/[0.07] rounded-xl">
                    <AlertCircle className="w-4 h-4 text-[var(--text-3)] mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-white text-sm font-medium">Managed by Google</p>
                      <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                        Your account is signed in with Google. Password and email changes are managed through your Google account settings.
                      </p>
                      <a href="https://myaccount.google.com/security" target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 mt-2 transition-colors">
                        Manage Google security <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                </div>
              </SectionCard>
            ) : (
              <>
                <SectionCard>
                  <SectionHeader icon={Mail} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                    title="Email Address" subtitle="Update your sign-in email" />
                  <div className="p-5 space-y-3">
                    <FieldRow label="Current email">
                      <Input type="email" value={user.email ?? ''} readOnly className="opacity-40 cursor-not-allowed" />
                    </FieldRow>
                    <FieldRow label="New email address">
                      <Input type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="new@email.com" />
                    </FieldRow>
                    <FieldRow label="Confirm with current password">
                      <div className="relative">
                        <Input type={showEmailPassword ? 'text' : 'password'} value={emailPassword}
                          onChange={e => setEmailPassword(e.target.value)} placeholder="Your current password" className="pr-9" />
                        <button type="button" onClick={() => setShowEmailPassword(p => !p)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-300 cursor-pointer">
                          {showEmailPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </FieldRow>
                    <div className="flex justify-end">
                      <button onClick={handleUpdateEmail} disabled={savingEmail}
                        className="btn-primary !h-9 !text-[13px] disabled:opacity-50">
                        {savingEmail ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Updating…</> : <><Check className="w-3.5 h-3.5" />Update Email</>}
                      </button>
                    </div>
                  </div>
                </SectionCard>

                <SectionCard>
                  <SectionHeader icon={Lock} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                    title="Password" subtitle="Use a strong, unique password" />
                  <div className="p-5 space-y-3">
                    {[
                      { label: 'Current password',     value: currentPassword,  setter: setCurrentPassword, show: showCurrentPw, toggle: () => setShowCurrentPw(p => !p), ph: 'Enter current password'  },
                      { label: 'New password',         value: newPassword,      setter: setNewPassword,     show: showNewPw,     toggle: () => setShowNewPw(p => !p),     ph: 'Min. 8 characters'       },
                      { label: 'Confirm new password', value: confirmPassword,  setter: setConfirmPassword, show: showNewPw,     toggle: () => setShowNewPw(p => !p),     ph: 'Re-enter new password'   },
                    ].map(field => (
                      <FieldRow key={field.label} label={field.label}>
                        <div className="relative">
                          <Input type={field.show ? 'text' : 'password'} value={field.value}
                            onChange={e => field.setter(e.target.value)} placeholder={field.ph} className="pr-9" />
                          <button type="button" onClick={field.toggle}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-300 cursor-pointer">
                            {field.show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </FieldRow>
                    ))}

                    {newPassword && (
                      <div className="space-y-1">
                        <div className="flex gap-1">
                          {[1, 2, 3, 4].map(n => (
                            <div key={n} className={`h-1 flex-1 rounded-full transition-all ${
                              newPassword.length >= n * 3
                                ? newPassword.length >= 12 ? 'bg-emerald-500' : 'bg-amber-500'
                                : 'bg-slate-700'
                            }`} />
                          ))}
                        </div>
                        <p className="text-xs text-slate-400">
                          {newPassword.length < 8 ? 'Too short' : newPassword.length < 12 ? 'Fair - consider longer' : 'Strong password'}
                        </p>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button onClick={handleUpdatePassword} disabled={savingPassword}
                        className="btn-primary !h-9 !text-[13px] disabled:opacity-50">
                        {savingPassword ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Updating…</> : <><Lock className="w-3.5 h-3.5" />Update Password</>}
                      </button>
                    </div>
                  </div>
                </SectionCard>
              </>
            )}
          </div>
        )}

        {/* ════ BILLING ════ */}
        {activeSection === 'billing' && (
          <div className="space-y-4">
            <SectionCard>
              <SectionHeader icon={CreditCard} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Current Plan" subtitle="Your subscription and usage" />
              <div className="p-5 space-y-5">
                <div className="flex items-center justify-between p-4 rounded-xl bg-white/[0.042] border border-white/[0.06]">
                  <div className="flex-1 min-w-0">
                    {statsLoading ? (
                      <div className="space-y-1.5">
                        <div className="h-4 w-24 bg-white/[0.08] rounded animate-pulse" />
                        <div className="h-3 w-48 bg-[var(--bg-raised)] rounded animate-pulse" />
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <p className="text-white font-semibold text-sm">{plan.name}</p>
                          <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium border ${
                            plan.tier === 'free'
                              ? 'bg-slate-700/60 text-slate-400 border-slate-600/50'
                              : plan.tier === 'pro'
                              ? 'bg-blue-500/10 text-blue-400 border-blue-500/20'
                              : plan.tier === 'admin'
                              ? 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                              : 'bg-white/[0.06] text-white border-white/[0.12]'
                          }`}>
                            {plan.tier === 'pro'        && <Star      className="w-2.5 h-2.5" />}
                            {plan.tier === 'enterprise' && <Building2 className="w-2.5 h-2.5" />}
                            {plan.tier === 'admin'      && <Shield    className="w-2.5 h-2.5" />}
                            {plan.tier === 'free'  ? 'Free'
                              : plan.tier === 'pro'   ? 'Pro'
                              : plan.tier === 'admin' ? 'Admin'
                              : 'Premium'}
                          </span>
                        </div>
                        {/* Was hardcoded to "Unlimited interviews and advanced
                            analytics" for every paid tier, directly above a
                            meter reading the real cap. Derived now. */}
                        <p className="text-slate-400 text-xs mt-1">
                          {plan.tier === 'admin'
                            ? 'Uncapped on every feature, granted by admin status rather than a subscription'
                            : `${plan.limits.interviews} mock interview${plan.limits.interviews === 1 ? '' : 's'} · ${plan.limits.resumes} resume analys${plan.limits.resumes === 1 ? 'is' : 'es'} per month`}
                        </p>
                      </>
                    )}
                  </div>
                  <span className="flex-shrink-0 inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.06] text-slate-300 text-[11px] font-medium px-3 py-1.5 rounded-full ml-3">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> Active
                  </span>
                </div>

                <div className="space-y-3">
                  <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Monthly Usage</p>
                  {statsLoading ? (
                    <div className="space-y-3">
                      {[1, 2, 3, 4].map(n => (
                        <div key={n}>
                          <div className="flex justify-between mb-1.5">
                            <div className="h-3 w-24 bg-[var(--bg-raised)] rounded animate-pulse" />
                            <div className="h-3 w-10 bg-[var(--bg-raised)] rounded animate-pulse" />
                          </div>
                          <div className="h-1.5 bg-[var(--bg-raised)] rounded-full animate-pulse" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="divide-y divide-white/[0.05]">
                      {USAGE_ROWS.map(({ key, usageKey }) => {
                        const limit = plan.limits[key] ?? 0;
                        const used  = plan.usage[usageKey] ?? 0;
                        const pct   = usagePct(used, limit);
                        const near  = pct !== null && pct >= 80;
                        return (
                          <div key={key} className="py-2.5 first:pt-0 last:pb-0">
                            <div className="flex items-center justify-between gap-4 text-xs mb-1.5">
                              <span className="text-slate-400">{FEATURE_NAMES[key]}</span>
                              {/* -1 is the uncapped sentinel and must never reach
                                  the screen. It used to render as "0 / -1". */}
                              {isUnlimited(limit) ? (
                                <span className="text-slate-400">Unlimited</span>
                              ) : (
                                <span className={near ? 'text-amber-400 font-medium tabular-nums' : 'text-slate-400 tabular-nums'}>
                                  {used} <span className="text-slate-500">/</span> {limit}
                                </span>
                              )}
                            </div>
                            <div className="h-1 bg-white/[0.04] rounded-full overflow-hidden">
                              {pct === null ? (
                                /* Uncapped: a full bar would read as "you are at
                                   your limit", an empty one as "nothing used". */
                                <div className="h-full w-full bg-[repeating-linear-gradient(45deg,rgba(148,163,184,0.18)_0_4px,transparent_4px_8px)]" />
                              ) : (
                                <div className={`h-full rounded-full transition-all duration-500 ${near ? 'bg-amber-500/70' : 'bg-white/70'}`}
                                  style={{ width: `${pct}%` }} />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </SectionCard>

            {plan.tier === 'free' && (
              <SectionCard>
                <div className="p-5 text-center">
                  <div className="w-11 h-11 rounded-xl bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] flex items-center justify-center mx-auto mb-4">
                    <Zap className="w-5 h-5 text-[var(--text-2)]" />
                  </div>
                  <h3 className="text-white font-semibold text-sm mb-1">Need more than the Free plan?</h3>
                  <p className="text-slate-400 text-xs max-w-sm mx-auto leading-relaxed mb-4">
                    Pro and Premium raise every monthly limit. Cancel any time, and unused credits can be refunded on request.
                  </p>
                  <Link href="/pricing"
                    className="btn-primary !h-9 !text-[13px]">
                    See plans
                  </Link>
                </div>
              </SectionCard>
            )}

            <SectionCard>
              <SectionHeader icon={CreditCard} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Payment and invoices" subtitle="Your card, your plan's renewal, and every invoice" />
              <div className="p-5">
                <BillingPanel />
              </div>
            </SectionCard>

            <SectionCard>
              <SectionHeader icon={CreditCard} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Auto pay" subtitle="Charge your card each month, or get an invoice to pay yourself" />
              <div className="p-5">
                <AutoPayPanel />
              </div>
            </SectionCard>

            {/* Refunds live under Plan & Billing because that is where someone
                goes when they want their money back. Both refund APIs were
                complete and tested with nothing calling them, so the 30-day
                guarantee advertised on the pricing page was real in code and
                unreachable in the product. */}
            <InviteFriendsPanel />
            <GroupPacksPanel />
            <SendCreditsPanel />

            <SectionCard>
              <SectionHeader icon={RotateCcw} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Refunds" subtitle="Get money back on a subscription or an unused credit pack" />
              <div className="p-5">
                <RefundPanel />
              </div>
            </SectionCard>
          </div>
        )}

        {/* ════ CHROME EXTENSION ════ */}
        {activeSection === 'extension' && (
          <div className="space-y-4">
            <ExtensionConnection />
            <SectionCard>
              <SectionHeader icon={AlertCircle} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Setup Guide" subtitle="Get started in 4 steps" />
              <div className="p-5">
                <ol className="space-y-3">
                  {[
                    { step: 1, text: <span>Install the <a href={extensionStoreUrl('app-settings')} target="_blank" rel="noopener noreferrer" className="text-white font-semibold underline decoration-indigo-400/50 underline-offset-2 hover:decoration-indigo-300">Preciprocal Chrome Extension</a> from the Chrome Web Store</span> },
                    { step: 2, text: <span>Come back here and click <strong className="text-white">&quot;Connect Extension&quot;</strong> above. It unlocks once the extension is detected</span> },
                    { step: 3, text: <span>Your account syncs to the extension. If it does not, paste the manual token in the extension popup</span> },
                    { step: 4, text: <span>Open any <strong className="text-white">LinkedIn job posting</strong> and click the <strong className="text-white">Preciprocal icon</strong> in your toolbar</span> },
                                    ].map(({ step, text }) => (
                    <li key={step} className="flex items-start gap-3 text-xs text-slate-400">
                      <span className="flex-shrink-0 w-5 h-5 rounded-full bg-indigo-500/15 border border-indigo-500/20 text-indigo-400 flex items-center justify-center text-[11px] font-bold mt-0.5">{step}</span>
                      <span className="leading-relaxed pt-0.5">{text}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </SectionCard>
            <SectionCard>
              <SectionHeader icon={Chrome} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Extension Features" subtitle="What the extension can do for you" />
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {([
                  { icon: ExtTarget,  title: 'Job Match Score',    desc: 'See your fit for any LinkedIn job instantly' },
                  { icon: ExtShield,  title: 'ATS Check',          desc: 'Check your resume passes tracking systems' },
                  { icon: ExtBulb,    title: 'Skills Gap',         desc: 'See what to learn before applying' },
                  { icon: ExtZap,     title: 'One-click Analysis', desc: 'Results without leaving LinkedIn' },
                ] as const).map(f => (
                  <div key={f.title} className="flex items-start gap-3 p-3 bg-[var(--bg-subtle)] border border-white/[0.06] rounded-[10px]">
                    <f.icon className="w-4 h-4 text-indigo-300 flex-shrink-0 mt-0.5" strokeWidth={1.75} />
                    <div>
                      <p className="text-white text-xs font-semibold">{f.title}</p>
                      <p className="text-slate-400 text-xs mt-0.5">{f.desc}</p>
                    </div>
                  </div>
                ))}
                <Link href="/extension" className="sm:col-span-2 btn-secondary w-full">See your extension activity</Link>
              </div>
            </SectionCard>
          </div>
        )}

        {/* ════ INTEGRATIONS ════ */}
        {activeSection === 'integrations' && (
          <div className="space-y-4">
            {calendar.status.configured
              ? <GoogleCalendarSettings status={calendar.status} onChanged={calendar.reload} />
              : calendar.loaded && <SectionCard><p className="p-5 text-sm text-slate-400">No integrations are available yet.</p></SectionCard>}
          </div>
        )}

        {/* ════ DANGER ZONE ════ */}
        {activeSection === 'danger' && (
          <div className="space-y-4">
            <SectionCard>
              <SectionHeader icon={RefreshCw} iconColor="text-[var(--text-2)]" iconBg="bg-white/[0.04] border-white/[0.08]"
                title="Export Your Data" subtitle="Download everything Preciprocal stores about you" />
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-slate-300 text-sm leading-relaxed">
                      Request a full data export including your interview history, resume analyses, session transcripts, and account metadata. We&apos;ll email it to you as a JSON file, usually within a minute.
                    </p>
                    <p className="text-slate-400 text-xs mt-2">Your right under GDPR / CCPA.</p>
                  </div>
                  <button
                    onClick={async () => {
                      if (!user) return;
                      try {
                        const res  = await fetch('/api/settings/export-data', { method: 'POST' });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) throw new Error(data.error);
                        toast.success('Export sent - check your email.', { duration: 5000 });
                      } catch (err) {
                        // Surface the server's message: it distinguishes a
                        // too-large export (which needs support) from a
                        // transient failure (which is worth retrying).
                        toast.error(
                          err instanceof Error && err.message
                            ? err.message
                            : 'Failed to request export. Please try again.',
                          { duration: 6000 },
                        );
                      }
                    }}
                    className="flex-shrink-0 inline-flex items-center gap-1.5 bg-white/[0.042] hover:bg-white/[0.09] border border-white/[0.06] hover:border-white/10 text-slate-300 text-xs px-3 py-2 rounded-xl transition-all cursor-pointer">
                    <ExternalLink className="w-3.5 h-3.5" /> Request
                  </button>
                </div>
              </div>
            </SectionCard>

            <SectionCard>
              <SectionHeader icon={Trash2} iconColor="text-red-400" iconBg="bg-red-500/10 border-red-500/20"
                title="Close Account" subtitle="Request account closure and data removal" />
              <div className="p-5 space-y-4">
                <div className="flex items-start gap-3 p-3.5 bg-orange-500/[0.05] border border-orange-500/20 rounded-xl">
                  <AlertTriangle className="w-4 h-4 text-orange-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-orange-300 text-sm font-medium">Manual review required</p>
                    <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                      We handle closures by hand so that any paid plan is cancelled and all your data is fully removed, as GDPR and CCPA require. We confirm each step by email.
                    </p>
                  </div>
                </div>

                <FieldRow label="Reason for closing (optional)">
                  <textarea
                    value={deletionReason}
                    onChange={e => setDeletionReason(e.target.value)}
                    placeholder="e.g. No longer job searching, switching to a different tool, missing a feature…"
                    rows={3}
                    className="w-full px-3.5 py-2.5 bg-white/[0.042] border border-white/[0.08] rounded-xl text-sm text-white
                               placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-red-500/30 focus:border-red-500/20
                               transition-all resize-none"
                  />
                  <p className="text-slate-500 text-xs mt-1">Your feedback helps us improve Preciprocal.</p>
                </FieldRow>

                <div className="flex items-center justify-between gap-4 pt-1">
                  <p className="text-slate-400 text-xs">
                    {closureSent
                      ? 'Request received. It is in Help & Support > Tickets, and we will email you to confirm each step.'
                      : 'Sends a closure request to our team. You will get an email confirming we received it.'}
                  </p>
                  <button onClick={handleRequestDeletion} disabled={closureSending || closureSent}
                    className="flex-shrink-0 inline-flex items-center gap-2 bg-white/[0.042] hover:bg-red-600/15
                               border border-white/[0.06] hover:border-red-500/30 disabled:opacity-50 disabled:cursor-not-allowed
                               text-slate-300 hover:text-red-400 text-xs font-medium px-4 py-2 rounded-xl transition-all cursor-pointer">
                    <Mail className="w-3.5 h-3.5" /> {closureSent ? 'Request sent' : closureSending ? 'Sending…' : 'Request Account Closure'}
                  </button>
                </div>
              </div>
            </SectionCard>
          </div>
        )}

      </div>
      </div>
    </div>
  );
}