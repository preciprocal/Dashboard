// components/LayoutClient.tsx
"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import NextImage from 'next/image';
import logo from "@/public/logo.png";
import {
  Search, Menu, X, Home, Video, BookOpen, Settings, HelpCircle,
  LogOut, Crown, FileText, Shield, Calendar, Pen, ArrowLeftRight,
  ChevronRight, NotebookPen, Sparkles, Briefcase, Zap, Chrome, Contact, CircleDollarSign, Building2, Megaphone,
} from 'lucide-react';
import { signOut } from "@/lib/actions/auth.action";
import { useSupabaseUser } from '@/lib/hooks/useSupabaseUser';
import SessionHeartbeat from '@/components/SessionHeartbeat';
import ActivityTracker from '@/components/ActivityTracker';
import AttributionReporter from '@/components/AttributionReporter';
import { supabase } from '@/supabase/client';
import { hasUnreadSupportReply } from '@/lib/support/unread';
import { ResumeService } from '@/lib/services/resume-service';
import { useNotifications } from '@/lib/hooks/useNotifications';
import NotificationCenter from '@/components/Notifications';
import type { LucideIcon } from 'lucide-react';
import { Toaster } from 'sonner';
import AnimatedLoader, { LoaderInlineContext } from '@/components/loader/AnimatedLoader';
import DefaultResumeBanner from '@/components/DefaultResumeBanner';

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface LayoutClientProps {
  children: React.ReactNode;
  user: UserData | null;
}

interface UserData {
  id?: string;
  name?: string | null;
  email?: string | null;
  subscription?: {
    plan?: string;
    status?: string;
  };
  isAdmin?: boolean;
  isCreator?: boolean;
}

interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  href: string;
  category?: string;
}

interface FAQItem {
  id: string;
  label: string;
  category: string;
  keywords: string[];
}

interface ResumeData {
  id: string;
  companyName?: string;
  jobTitle?: string;
  createdAt: string | Date;
  feedback?: { overallScore?: number };
}

interface PlanInfo {
  text: string;
  displayName: string;
  icon: LucideIcon;
  style: string;
  badgeClass: string;
  /**
   * One line under the plan name. Lives here rather than as a chain of
   * `planInfo.text === 'Pro' && ...` in the card, which silently produced an
   * EMPTY paragraph for any plan the chain forgot - Admin was missing, so an
   * admin saw a blank line and a stray gap where the description belongs.
   */
  description: string;
  showUpgrade: boolean;
}

// ─── Plan helpers ─────────────────────────────────────────────────────────────

function getPlanInfo(subscription?: UserData['subscription']): PlanInfo {
  const plan   = subscription?.plan ?? 'free';
  const status = subscription?.status ?? 'active';

  if (plan === 'admin') {
    return {
      text: 'Admin', displayName: 'Admin Access', icon: Shield,
      description: 'Unrestricted access. Granted by account role, not billing.',
      style: 'text-rose-400',
      badgeClass: 'bg-rose-500/10 border-rose-500/20 text-rose-400',
      showUpgrade: false,
    };
  }

  if (plan === 'premium' && status === 'active') {
    return {
      text: 'Premium', displayName: 'Premium Plan', icon: Zap,
      description: 'The highest monthly allowances on every feature.',
      style: 'text-white',
      badgeClass: 'bg-white/[0.06] border-white/[0.12] text-white',
      showUpgrade: false,
    };
  }

  if (plan === 'pro' && status === 'active') {
    return {
      text: 'Pro', displayName: 'Pro Plan', icon: Crown,
      description: 'Higher allowances than Free. Upgrade for the highest.',
      style: 'text-indigo-400',
      badgeClass: 'bg-indigo-500/10 border-indigo-500/20 text-indigo-400',
      showUpgrade: true,
    };
  }

  if (plan === 'enterprise') {
    return {
      text: 'Enterprise', displayName: 'Enterprise Plan', icon: Zap,
      description: 'Full enterprise access enabled.',
      style: 'text-amber-400',
      badgeClass: 'bg-amber-500/10 border-amber-500/20 text-amber-400',
      showUpgrade: false,
    };
  }

  // free / starter / canceled / past_due / anything else → Free tier
  return {
    text: 'Free', displayName: 'Free Plan', icon: Shield,
      description: 'Limited monthly usage. Upgrade to unlock more.',
    style: 'text-green-400',
    badgeClass: 'bg-green-500/10 border-green-500/20 text-green-400',
    showUpgrade: true,
  };
}

// ─── Avatar ───────────────────────────────────────────────────────────────────

function UserAvatar({
  photoURL, initials, size = 'md', className = '',
}: {
  photoURL?: string | null;
  initials: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sizeMap = { sm: 'w-8 h-8 text-sm', md: 'w-10 h-10 text-sm', lg: 'w-10 h-10 text-base' };
  const base = `${sizeMap[size]} rounded-full flex-shrink-0 ${className}`;
  if (photoURL) {
    return <img src={photoURL} alt="Profile photo" referrerPolicy="no-referrer" className={`${base} object-cover`} />;
  }
  return (
    <div className={`${base} gradient-primary flex items-center justify-center text-white font-semibold`}
      aria-label={`User avatar: ${initials}`}>
      {initials}
    </div>
  );
}

// ─── Constants ────────────────────────────────────────────────────────────────

const PUBLIC_ROUTES = [
  '/sign-in', '/sign-up', '/forgot-password', '/reset-password',
  '/verify-email', '/onboarding', '/auth/action', '/auth',
  '/help', '/terms', '/privacy', '/subscription',
  // Tracked resume links (app/r/[token]). The trailing slash matters: a bare
  // '/r' prefix would also make '/resume' public.
  '/r/',
];

/**
 * Pages a new account may open before finishing onboarding: accepting a group
 * pack invite, finishing a checkout, and the extension's sign-in hand-off.
 */
const ONBOARDING_EXEMPT = ['/join/', '/billing', '/extension-auth-success'];

// ─── Resume count hook ────────────────────────────────────────────────────────

/**
 * Number of support threads where support has replied since the user last
 * opened them. Drives the dot on the Support nav item.
 *
 * Counted in the browser rather than with a filter because PostgREST cannot
 * compare two columns to each other (last_reply_at > user_last_read_at). The
 * `last_reply_by = 'support'` filter and the partial index from migration
 * 0041 keep the fetched set to the handful of threads that could qualify.
 */
const useUnreadTickets = () => {
  const [user] = useSupabaseUser();
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!user) { setUnread(0); return; }

    const fetchUnread = async () => {
      const { data, error } = await supabase
        .from('support_tickets')
        .select('last_reply_at, user_last_read_at, created_at')
        .eq('user_id', user.id)
        .eq('last_reply_by', 'support');
      if (error) { console.error('Unread ticket check failed:', error.message); return; }
      const rows = (data ?? []) as { last_reply_at: string | null; user_last_read_at: string | null; created_at: string }[];
      setUnread(rows.filter(r => hasUnreadSupportReply({
        lastReplyBy:    'support',   // guaranteed by the query filter above
        lastReplyAt:    r.last_reply_at,
        userLastReadAt: r.user_last_read_at,
        createdAt:      r.created_at,
      })).length);
    };

    fetchUnread();

    // support_tickets is already in the supabase_realtime publication
    // (migration 0013), so a staff reply clears/sets the dot without a reload.
    const channel = supabase
      .channel(`nav_unread_tickets:${user.id}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'support_tickets', filter: `user_id=eq.${user.id}` },
        fetchUnread)
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [user]);

  return unread;
};

const useResumeCount = () => {
  const [user] = useSupabaseUser();
  const [resumeCount,  setResumeCount]  = useState(0);
  const [latestResume, setLatestResume] = useState<ResumeData | null>(null);
  const [loading,      setLoading]      = useState(true);

  useEffect(() => {
    const fetchResumeData = async () => {
      if (!user) { setLoading(false); return; }
      try {
        const resumes = await ResumeService.getUserResumes(user.id);
        setResumeCount(resumes.length);
        if (resumes.length > 0) {
          const sorted = [...resumes].sort((a, b) => {
            const da = a.createdAt instanceof Date ? a.createdAt : new Date(a.createdAt);
            const db = b.createdAt instanceof Date ? b.createdAt : new Date(b.createdAt);
            return db.getTime() - da.getTime();
          });
          setLatestResume(sorted[0]);
        }
      } catch (error) {
        console.error('Error fetching resume data:', error);
      } finally {
        setLoading(false);
      }
    };
    fetchResumeData();
  }, [user]);

  return { resumeCount, latestResume, loading };
};

// ─── Search dropdown ──────────────────────────────────────────────────────────

const SearchDropdown = () => {
  const [isOpen,      setIsOpen]      = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const router = useRouter();

  const highlight = (text: string, query: string) => {
    if (!query.trim()) return <span>{text}</span>;
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    if (idx === -1) return <span>{text}</span>;
    return (
      <span>
        {text.slice(0, idx)}
        <span className="text-white font-semibold">{text.slice(idx, idx + query.length)}</span>
        {text.slice(idx + query.length)}
      </span>
    );
  };

  const allItems: NavItem[] = [
    { id: 'dashboard',     label: 'Dashboard',           href: '/',                 icon: Home        },
    { id: 'resume',        label: 'Resume Analysis',     href: '/resume',           icon: FileText    },
    { id: 'cover-letter',  label: 'Cover Letter',        href: '/cover-letter',     icon: Pen         },
    { id: 'interviews',    label: 'Interviews',          href: '/interview',        icon: Video       },
    { id: 'planner',       label: 'Planner',             href: '/planner',          icon: Calendar    },
    { id: 'debrief',       label: 'Interview Journal',   href: '/debrief',          icon: NotebookPen },
    { id: 'career-tools',  label: 'Career Tools',        href: '/career-tools',     icon: Sparkles    },
    { id: 'jobs',          label: 'Job Feed',            href: '/jobs',             icon: Building2   },
    { id: 'job-tracker',   label: 'Job Tracker',         href: '/job-tracker',      icon: Briefcase   },
    { id: 'contacts',      label: 'Contacts',            href: '/contacts',         icon: Contact     },
    { id: 'salary',        label: 'Market Pay',          href: '/salary',           icon: CircleDollarSign },
    { id: 'extension',     label: 'Chrome Extension',    href: '/extension',        icon: Chrome      },
    { id: 'new-interview', label: 'Start New Interview', href: '/interview/create', icon: Video       },
    { id: 'upload-resume', label: 'Upload Resume',       href: '/resume/upload',    icon: FileText    },
  ];

  const faqItems: FAQItem[] = [
    { id: 'faq-g1',  label: 'What is Preciprocal?',                         category: 'general',      keywords: ['about', 'platform', 'overview'] },
    { id: 'faq-g2',  label: 'How do I get started?',                        category: 'general',      keywords: ['start', 'begin', 'onboarding'] },
    { id: 'faq-g3',  label: 'Do I need to upload my resume?',               category: 'general',      keywords: ['resume', 'required', 'optional'] },
    { id: 'faq-g4',  label: 'Is Preciprocal free to use?',                  category: 'general',      keywords: ['free', 'pricing', 'cost'] },
    { id: 'faq-g5',  label: 'What are the subscription plans and limits?',  category: 'subscription', keywords: ['plans', 'pricing', 'limits'] },
    { id: 'faq-g6',  label: 'Is there a student discount?',                 category: 'subscription', keywords: ['student', 'discount', 'education'] },
    { id: 'faq-g7',  label: 'Can I cancel my subscription anytime?',        category: 'subscription', keywords: ['cancel', 'unsubscribe', 'stop'] },
    { id: 'faq-g8',  label: 'When do usage limits reset?',                  category: 'subscription', keywords: ['reset', 'limits', 'renewal'] },
    { id: 'faq-g9',  label: 'Is my data secure and private?',               category: 'technical',    keywords: ['security', 'privacy', 'safe'] },
    { id: 'faq-g10', label: 'What browsers are supported?',                 category: 'technical',    keywords: ['browser', 'Chrome', 'Firefox'] },
    { id: 'faq-g11', label: 'Can I use Preciprocal on mobile?',             category: 'technical',    keywords: ['mobile', 'phone', 'tablet'] },
    { id: 'faq-g12', label: 'Do I need a webcam or microphone?',            category: 'technical',    keywords: ['webcam', 'microphone', 'camera'] },
    { id: 'faq-g13', label: 'How do I update my profile?',                  category: 'account',      keywords: ['profile', 'update', 'edit'] },
    { id: 'faq-g14', label: 'Can I change my email address?',               category: 'account',      keywords: ['email', 'change email'] },
    { id: 'faq-g15', label: 'How do I delete my account?',                  category: 'account',      keywords: ['delete', 'remove', 'close account'] },
    { id: 'faq-g16', label: 'What is your refund policy?',                  category: 'support',      keywords: ['refund', 'money back', 'guarantee'] },
    { id: 'faq-g17', label: 'How do I contact support?',                    category: 'support',      keywords: ['contact', 'support', 'help'] },
    { id: 'faq-g18', label: 'What is your response time for tickets?',      category: 'support',      keywords: ['response time', 'support speed'] },
    { id: 'faq-i1',  label: 'How does the AI interview simulation work?',   category: 'interviews',   keywords: ['interview', 'AI', 'simulation'] },
    { id: 'faq-i2',  label: 'What interview types are supported?',          category: 'interviews',   keywords: ['types', 'technical', 'behavioral'] },
    { id: 'faq-i3',  label: 'Can I practice for specific companies?',       category: 'interviews',   keywords: ['company', 'specific', 'target'] },
    { id: 'faq-i4',  label: 'How long does each interview session last?',   category: 'interviews',   keywords: ['duration', 'time', 'length'] },
    { id: 'faq-i5',  label: 'How accurate is the interview feedback?',      category: 'interviews',   keywords: ['feedback', 'accuracy', 'scoring'] },
    { id: 'faq-i6',  label: 'Can I review my past interview performances?', category: 'interviews',   keywords: ['review', 'history', 'past'] },
    { id: 'faq-i7',  label: 'Does the platform support voice interviews?',  category: 'interviews',   keywords: ['voice', 'audio', 'speaking'] },
    { id: 'faq-i8',  label: 'What happens if I make a mistake?',            category: 'interviews',   keywords: ['mistake', 'error', 'retry'] },
    { id: 'faq-i9',  label: 'What is the Interview Debrief Journal?',       category: 'interviews',   keywords: ['debrief', 'journal', 'log'] },
    { id: 'faq-i10', label: 'How do I log a real interview?',               category: 'interviews',   keywords: ['log', 'real', 'debrief'] },
    { id: 'faq-r1',  label: 'What does the ATS score mean?',                category: 'resume',       keywords: ['ATS', 'score', 'applicant tracking'] },
    { id: 'faq-r2',  label: 'Can I analyze multiple resumes?',              category: 'resume',       keywords: ['multiple', 'versions', 'compare'] },
    { id: 'faq-r3',  label: 'What file formats are supported for resume?',  category: 'resume',       keywords: ['format', 'PDF', 'upload'] },
    { id: 'faq-r4',  label: 'How does the Recruiter Eye Simulation work?',  category: 'resume',       keywords: ['recruiter', 'eye', 'simulation'] },
    { id: 'faq-r5',  label: 'Does the AI improve my resume automatically?', category: 'resume',       keywords: ['automatic', 'AI editing', 'suggestions'] },
    { id: 'faq-r6',  label: 'How often should I update my resume?',         category: 'resume',       keywords: ['update', 'frequency'] },
    { id: 'faq-r7',  label: 'Can I download my analyzed resume?',           category: 'resume',       keywords: ['download', 'export', 'save'] },
    { id: 'faq-c1',  label: 'How does the AI Cover Letter Generator work?', category: 'cover-letter', keywords: ['cover letter', 'generator'] },
    { id: 'faq-c2',  label: 'What information does the AI use?',            category: 'cover-letter', keywords: ['inputs', 'data sources'] },
    { id: 'faq-c3',  label: 'Can I customize the tone of my cover letter?', category: 'cover-letter', keywords: ['tone', 'style', 'customize'] },
    { id: 'faq-c4',  label: 'How long does it take to generate?',           category: 'cover-letter', keywords: ['speed', 'time', 'how long'] },
    { id: 'faq-c5',  label: 'Does the cover letter use my resume?',         category: 'cover-letter', keywords: ['resume integration'] },
    { id: 'faq-c6',  label: 'Can I edit the generated cover letter?',       category: 'cover-letter', keywords: ['edit', 'modify', 'customize'] },
    { id: 'faq-c7',  label: 'How many cover letters can I generate?',       category: 'cover-letter', keywords: ['limit', 'how many', 'quota'] },
    { id: 'faq-p1',  label: 'How do I create an effective study plan?',     category: 'planner',      keywords: ['study plan', 'create plan'] },
    { id: 'faq-p2',  label: 'Can I customize my study plan?',               category: 'planner',      keywords: ['customize', 'modify', 'personalize'] },
    { id: 'faq-p3',  label: 'What happens if I miss a day in my plan?',     category: 'planner',      keywords: ['miss day', 'skip', 'behind'] },
    { id: 'faq-p4',  label: 'What happens when I complete all tasks?',      category: 'planner',      keywords: ['complete', 'finish', 'done'] },
  ];

  const filteredNavigation = searchQuery
    ? allItems.filter(item => item.label.toLowerCase().includes(searchQuery.toLowerCase()))
    : allItems;

  const filteredFAQs: FAQItem[] = searchQuery
    ? (() => {
        const q = searchQuery.toLowerCase().trim();
        if (!q) return [];
        return faqItems
          .map(item => {
            const label = item.label.toLowerCase();
            let score = 0;
            if (label.startsWith(q))                                     score += 100;
            if (label.includes(q))                                       score += 50;
            if (item.keywords.some(k => k.toLowerCase().startsWith(q))) score += 30;
            if (item.keywords.some(k => k.toLowerCase().includes(q)))   score += 10;
            q.split(' ').forEach(word => { if (word.length > 1 && label.includes(word)) score += 5; });
            return { item, score };
          })
          .filter(s => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .map(s => s.item);
      })()
    : [];

  const hasResults = filteredNavigation.length > 0 || filteredFAQs.length > 0;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const el = document.getElementById('search-container');
      if (el && !el.contains(event.target as Node)) setIsOpen(false);
    };
    if (isOpen) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleFAQClick = (item: FAQItem) => {
    const catParam = item.category !== 'general' ? `&category=${item.category}` : '';
    router.push(`/help?q=${encodeURIComponent(item.label)}${catParam}`);
    setIsOpen(false); setSearchQuery('');
  };

  const closeAndNavigate = () => { setIsOpen(false); setSearchQuery(''); };

  return (
    <div id="search-container" className="relative" role="search">
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4 pointer-events-none" aria-hidden="true" />
        <input
          type="search"
          placeholder="Search pages, FAQs…"
          value={searchQuery}
          onChange={e => { setSearchQuery(e.target.value); setActiveIndex(-1); }}
          onFocus={() => setIsOpen(true)}
          aria-label="Search pages and FAQs"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          onKeyDown={e => {
            const total = filteredFAQs.slice(0, 6).length + filteredNavigation.length;
            if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex(i => Math.min(i + 1, total - 1)); }
            if (e.key === 'ArrowUp')   { e.preventDefault(); setActiveIndex(i => Math.max(i - 1, -1)); }
            if (e.key === 'Escape')    { setIsOpen(false); setSearchQuery(''); setActiveIndex(-1); }
            if (e.key === 'Enter' && activeIndex >= 0) {
              e.preventDefault();
              const navCount = filteredNavigation.length;
              if (activeIndex < navCount) router.push(filteredNavigation[activeIndex].href);
              else handleFAQClick(filteredFAQs[activeIndex - navCount]);
              closeAndNavigate(); setActiveIndex(-1);
            }
          }}
          className="w-full pl-11 pr-4 py-2.5 text-sm glass-input rounded-xl
                     bg-slate-800/50 border border-white/10 text-white
                     placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-purple-500/50
                     transition-colors"
        />
      </div>

      {isOpen && (
        <div role="listbox" aria-label="Search results"
          className="absolute top-full left-0 right-0 mt-2
                     bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl
                     max-h-96 overflow-y-auto scrollbar-hide z-[9999] animate-fade-in-up">
          {!searchQuery ? (
            <div className="py-2">
              <div className="px-4 py-2.5 bg-white/[0.042]">
                <div className="flex items-center gap-2">
                  <HelpCircle className="w-3.5 h-3.5 text-[var(--text-3)]" />
                  <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Common Questions</p>
                </div>
              </div>
              <div className="py-1">
                {faqItems
                  .filter(f => ['faq-g1','faq-i1','faq-r1','faq-c1','faq-p1','faq-g5','faq-g9'].includes(f.id))
                  .map(item => (
                    <button key={item.id} onClick={() => handleFAQClick(item)} role="option"
                      className="w-full flex items-center gap-3 px-4 py-3 transition-colors text-left border-b border-[var(--border)] last:border-0 hover:bg-white/[0.086]">
                      <div className="w-7 h-7 rounded-lg bg-white/[0.05] flex items-center justify-center flex-shrink-0">
                        <HelpCircle className="w-3.5 h-3.5 text-[var(--text-3)]" />
                      </div>
                      <span className="text-sm text-slate-300">{item.label}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500 ml-auto flex-shrink-0" />
                    </button>
                  ))}
              </div>
            </div>
          ) : !hasResults ? (
            <div className="p-8 text-center">
              <Search className="w-8 h-8 text-slate-500 mx-auto mb-3" />
              <p className="text-slate-400 text-sm">No results for &ldquo;{searchQuery}&rdquo;</p>
            </div>
          ) : (
            <>
              {filteredNavigation.length > 0 && (
                <div className="py-2">
                  <div className="px-4 py-2.5 bg-white/[0.042]">
                    <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Pages</p>
                  </div>
                  <div className="py-1">
                    {filteredNavigation.map((item, index) => {
                      const Icon = item.icon;
                      return (
                        <Link key={`nav-${index}`} href={item.href} role="option" onClick={closeAndNavigate}
                          className={`flex items-center gap-3 px-4 py-3 transition-colors border-b border-[var(--border)] last:border-0
                                      ${activeIndex === index ? 'bg-slate-700' : 'hover:bg-slate-800/80'}`}>
                          <div className="w-8 h-8 rounded-lg bg-[var(--bg-raised)] flex items-center justify-center flex-shrink-0">
                            <Icon className="w-4 h-4 text-[var(--text-3)]" />
                          </div>
                          <span className="text-sm font-medium text-slate-200">{highlight(item.label, searchQuery)}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              )}
              {filteredFAQs.length > 0 && (
                <div className={`py-2 ${filteredNavigation.length > 0 ? 'border-t border-[var(--border)]' : ''}`}>
                  <div className="px-4 py-2.5 bg-white/[0.042]">
                    <div className="flex items-center gap-2">
                      <HelpCircle className="w-3.5 h-3.5 text-[var(--text-3)]" />
                      <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">FAQ Articles</p>
                    </div>
                  </div>
                  <div className="py-1">
                    {filteredFAQs.slice(0, 6).map((item, faqIdx) => (
                      <button key={item.id} onClick={() => handleFAQClick(item)} role="option"
                        className={`w-full flex items-start gap-3 px-4 py-3 transition-colors text-left border-b border-[var(--border)] last:border-0
                                    ${activeIndex === filteredNavigation.length + faqIdx ? 'bg-slate-700' : 'hover:bg-slate-800/80'}`}>
                        <div className="w-8 h-8 rounded-lg bg-white/[0.05] flex items-center justify-center flex-shrink-0 mt-0.5">
                          <HelpCircle className="w-4 h-4 text-[var(--text-3)]" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium line-clamp-2 mb-1 text-slate-300">{highlight(item.label, searchQuery)}</p>
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-[var(--bg-raised)] text-slate-400 capitalize">
                            {item.category.replace('-', ' ')}
                          </span>
                        </div>
                      </button>
                    ))}
                    {filteredFAQs.length > 6 && (
                      <Link href={`/help?q=${encodeURIComponent(searchQuery)}`} onClick={closeAndNavigate}
                        className="flex items-center justify-center gap-2 px-4 py-3.5
                                   bg-slate-800/60 text-[var(--text-2)] hover:text-white
                                   text-sm font-semibold transition-colors border-t border-slate-700">
                        View all {filteredFAQs.length} FAQ results
                        <ChevronRight className="w-4 h-4" />
                      </Link>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

// ─── Main layout ──────────────────────────────────────────────────────────────

function LayoutContent({ children, user }: LayoutClientProps) {
  const [sidebarOpen,    setSidebarOpen]    = useState(false);
  const [isLoggingOut,   setIsLoggingOut]   = useState(false);
  const [scrolled,       setScrolled]       = useState(false);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const pathname = usePathname();
  const [recentPages, setRecentPages] = React.useState<NavItem[]>([]);
  const router = useRouter();
  const [currentUser, loading] = useSupabaseUser();
  const [authResolved, setAuthResolved] = useState(false);

  // ── Live subscription via Supabase Realtime (bypasses Redis cache) ────────
  const [liveSubscription, setLiveSubscription] = useState(user?.subscription);

  useEffect(() => {
    if (!currentUser?.id) return;
    const channel = supabase
      .channel(`subscriptions-${currentUser.id}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'subscriptions', filter: `user_id=eq.${currentUser.id}` },
        (payload) => {
          const row = payload.new as { plan?: string; status?: string };
          if (row?.plan || row?.status) {
            setLiveSubscription({ plan: row.plan, status: row.status });
          }
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [currentUser?.id]);

  const { latestResume } = useResumeCount();
  const unreadTickets    = useUnreadTickets();

  const {
    notifications, unreadCount,
    loading: notificationsLoading,
    markAsRead, markAllAsRead, deleteNotification,
  } = useNotifications(currentUser?.id);

  const photoURL = (currentUser?.user_metadata?.avatar_url as string | undefined) ?? null;

  // ── Derive plan info from live Firestore subscription ─────────────────────
  const planInfo = getPlanInfo(liveSubscription);
  const PlanIcon = planInfo.icon;

  useEffect(() => { if (!loading) setAuthResolved(true); }, [loading]);

  // ── Sync Supabase auth state to the Preciprocal Chrome extension ─────────────
  // The extension is a "dumb bearer token holder" agnostic to which backend
  // minted the token (see the migration plan's Phase 2b) - it never reads
  // Supabase's session storage directly, it only relays whatever this
  // postMessage broadcasts. Fires on every login, logout, account switch, and
  // silent token refresh (onAuthStateChange fires on TOKEN_REFRESHED too, so
  // the extension's copy stays fresh for as long as this tab stays open) -
  // plus once on demand whenever a freshly-injected content script asks via
  // PRECIPROCAL_REQUEST_AUTH, so a new tab doesn't have to wait for a change.
  useEffect(() => {
    if (loading) return;

    const broadcastAuth = async () => {
      try {
        if (currentUser) {
          const { data: { session } } = await supabase.auth.getSession();
          window.postMessage({
            type: 'PRECIPROCAL_AUTH_CHANGE',
            user: {
              uid:         currentUser.id,
              email:       currentUser.email || '',
              displayName: (currentUser.user_metadata?.name as string) || (currentUser.user_metadata?.full_name as string) || '',
              photoURL:    (currentUser.user_metadata?.avatar_url as string) || '',
              token:       session?.access_token ?? null,
            },
          }, window.location.origin);
        } else {
          window.postMessage({ type: 'PRECIPROCAL_AUTH_CHANGE', user: null }, window.location.origin);
        }
      } catch { /* extension may not be installed - silent */ }
    };

    broadcastAuth();

    const handleAuthRequest = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'PRECIPROCAL_REQUEST_AUTH') broadcastAuth();
    };
    window.addEventListener('message', handleAuthRequest);
    return () => window.removeEventListener('message', handleAuthRequest);
  }, [currentUser, loading]);

  // ── Auth guard: redirect to sign-in when the server says signed out ───────
  // The server's answer (from the session cookie) is the one that counts:
  // /sign-in redirects back to / whenever the server sees a session, so
  // redirecting on the browser's own check as well looped a signed-in person
  // between the two whenever that check was slow or failed. A counter stops
  // the bounce for good if the two still disagree.
  const [authLoop, setAuthLoop] = useState(false);
  useEffect(() => {
    const isPublicRoute = PUBLIC_ROUTES.some(route => pathname.startsWith(route));
    if (!authResolved) return;
    if (isPublicRoute) return;
    if (!user || (!user.id && !user.email && !user.name)) {
      try {
        const now = Date.now();
        const hops = (JSON.parse(sessionStorage.getItem('prc_auth_hops') || '[]') as number[]).filter(t => now - t < 20_000);
        if (hops.length >= 2) { setAuthLoop(true); return; }
        sessionStorage.setItem('prc_auth_hops', JSON.stringify([...hops, now]));
      } catch { /* storage blocked: redirect anyway */ }
      // With the query string: a link like /jobs?q=&jobUrl= or
      // /apply?company=&title= must land back on the same view after sign-in.
      router.push(`/sign-in?redirect=${encodeURIComponent(pathname + window.location.search)}`);
    }
  }, [user, authResolved, pathname, router]);

  // ── Onboarding gate ───────────────────────────────────────────────────────
  // Accounts made since onboarding launched finish it before using the app;
  // older accounts are never sent there and fill it in under Settings > Job
  // setup. Checked once per tab session: after a pass it is remembered, so
  // moving between pages does not ask again. If the check itself fails the
  // app opens rather than locking anyone out.
  const [onboardingOk, setOnboardingOk] = useState(false);
  useEffect(() => {
    if (onboardingOk || !authResolved || !currentUser?.id) return;
    if (PUBLIC_ROUTES.some(r => pathname.startsWith(r)) || ONBOARDING_EXEMPT.some(r => pathname.startsWith(r))) return;
    const key = `prc_onb_ok:${currentUser.id}`;
    try { if (sessionStorage.getItem(key)) { setOnboardingOk(true); return; } } catch { /* storage blocked */ }
    let live = true;
    fetch('/api/onboarding', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then((o: { completed?: boolean; isNew?: boolean } | null) => {
        if (!live) return;
        if (o && o.isNew && !o.completed) { router.replace('/onboarding'); return; }
        try { sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
        setOnboardingOk(true);
      })
      .catch(() => { if (live) setOnboardingOk(true); });
    return () => { live = false; };
  }, [onboardingOk, authResolved, currentUser?.id, pathname, router]);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 10);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const menu = document.getElementById('header-account-menu');
      if (menu && !menu.contains(event.target as Node)) setShowHeaderMenu(false);
    };
    if (showHeaderMenu) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showHeaderMenu]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setSidebarOpen(false); setShowHeaderMenu(false); }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  const mainNavItems: NavItem[] = [
    { id: 'overview',     label: 'Overview',         icon: Home,        href: '/'             },
    { id: 'jobs',         label: 'Jobs',              icon: Building2,   href: '/jobs'         },
    { id: 'resume',       label: 'Resume',            icon: FileText,    href: '/resume'       },
    { id: 'cover-letter', label: 'Cover Letter',      icon: Pen,         href: '/cover-letter' },
    { id: 'interviews',   label: 'Interviews',        icon: Video,       href: '/interview'    },
    { id: 'planner',      label: 'Planner',           icon: Calendar,    href: '/planner'      },
    { id: 'debrief',      label: 'Interview Journal', icon: NotebookPen, href: '/debrief'      },
    { id: 'career-tools', label: 'Career Tools',      icon: Sparkles,    href: '/career-tools' },
    { id: 'job-tracker',  label: 'Job Tracker',       icon: Briefcase,   href: '/job-tracker'  },
    { id: 'contacts',     label: 'Contacts',          icon: Contact,     href: '/contacts'     },
    { id: 'salary',       label: 'Market Pay',        icon: CircleDollarSign, href: '/salary' },
    { id: 'extension',    label: 'Extension',         icon: Chrome,      href: '/extension'    },
  ];

  // Jobs (2026-11-14), Contacts and Market Pay (2026-11-12).
  const NEW_NAV = new Set(['jobs', 'contacts', 'salary']);
  const teamSpaces: NavItem[] = [{ id: 'templates', label: 'Templates', icon: BookOpen, href: '/templates' }];

  const otherItems: NavItem[] = [
    // Approved creator affiliates only (lib/affiliates/creator.ts).
    ...(user?.isCreator ? [{ id: 'creator', label: 'Creator', icon: Megaphone, href: '/creator' }] : []),
    { id: 'settings', label: 'Settings', icon: Settings,   href: '/settings' },
    { id: 'help',     label: 'Support',  icon: HelpCircle, href: '/help'     },
    // Admin pages 404 for everyone else anyway; this only saves an admin
    // from typing the URL.
    ...(user?.isAdmin ? [{ id: 'admin', label: 'Admin', icon: Shield, href: 'https://erp.preciprocal.com' }] : []),
  ];
  // Only the Support row carries a count today, so it is matched by id rather
  // than widening NavItem with a badge field nothing else sets.
  const navBadge = (id: string) => (id === 'help' ? unreadTickets : 0);

  const authPages   = ['/sign-in', '/sign-up', '/forgot-password', '/reset-password', '/verify-email', '/onboarding', '/auth/action', '/auth'];
  const publicPages = ['/help', '/terms', '/privacy', '/subscription', '/r/'];

  const isAuthPage    = authPages.some(page   => pathname.startsWith(page));
  const isPublicPage  = publicPages.some(page => pathname.startsWith(page));
  const isPublicRoute = PUBLIC_ROUTES.some(route => pathname.startsWith(route));

  const TRACKED: NavItem[] = [
    { id: 'resume',       label: 'Resume',            icon: FileText,    href: '/resume'       },
    { id: 'cover-letter', label: 'Cover Letter',      icon: Pen,         href: '/cover-letter' },
    { id: 'interviews',   label: 'Interviews',        icon: Video,       href: '/interview'    },
    { id: 'planner',      label: 'Planner',           icon: Calendar,    href: '/planner'      },
    { id: 'debrief',      label: 'Interview Journal', icon: NotebookPen, href: '/debrief'      },
    { id: 'career-tools', label: 'Career Tools',      icon: Sparkles,    href: '/career-tools' },
    { id: 'jobs',         label: 'Jobs',              icon: Building2,   href: '/jobs'         },
    { id: 'job-tracker',  label: 'Job Tracker',       icon: Briefcase,   href: '/job-tracker'  },
    { id: 'contacts',     label: 'Contacts',          icon: Contact,     href: '/contacts'     },
    { id: 'salary',       label: 'Market Pay',        icon: CircleDollarSign, href: '/salary' },
    { id: 'templates',    label: 'Templates',         icon: BookOpen,    href: '/templates'    },
    { id: 'extension',    label: 'Extension',         icon: Chrome,      href: '/extension'    },
  ];

  React.useEffect(() => {
    const match = TRACKED.find(p => pathname === p.href || pathname.startsWith(p.href + '/'));
    if (!match) return;
    try {
      const stored: string[] = JSON.parse(localStorage.getItem('prc_recent') || '[]');
      const updated = [match.id, ...stored.filter(id => id !== match.id)].slice(0, 3);
      localStorage.setItem('prc_recent', JSON.stringify(updated));
      setRecentPages(updated.map(id => TRACKED.find(p => p.id === id)!).filter(Boolean));
    } catch {}
  }, [pathname]);

  React.useEffect(() => {
    try {
      const stored: string[] = JSON.parse(localStorage.getItem('prc_recent') || '[]');
      setRecentPages(stored.map(id => TRACKED.find(p => p.id === id)!).filter(Boolean));
    } catch {}
  }, []);

  if (isAuthPage || isPublicPage) return <div className="min-h-screen">{children}</div>;

  if (!authResolved) {
    return <AnimatedLoader isVisible={true} loadingText="Loading" showNavigation={false} tone="focused" />;
  }

  // Show loader while the redirect to /sign-in fires
  const userIsEmpty = !user || (!user.id && !user.email && !user.name);
  if (userIsEmpty && !isPublicRoute && authLoop) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="glass-card p-8 max-w-sm w-full text-center">
          <p className="text-slate-200 font-semibold mb-1">We couldn&apos;t restore your session</p>
          <p className="text-slate-400 text-sm mb-6">Sign in again to continue.</p>
          <button
            onClick={async () => {
              try { sessionStorage.removeItem('prc_auth_hops'); } catch {}
              await supabase.auth.signOut().catch(() => {});
              await signOut().catch(() => {});
              window.location.replace('/sign-in');
            }}
            className="glass-button-primary px-5 py-2.5 rounded-xl text-white text-sm w-full">
            Sign in again
          </button>
        </div>
      </div>
    );
  }
  if (userIsEmpty && !isPublicRoute) {
    return <AnimatedLoader isVisible={true} loadingText="Redirecting" showNavigation={false} tone="focused" />;
  }
  if (!onboardingOk && !isPublicRoute && !ONBOARDING_EXEMPT.some(r => pathname.startsWith(r))) {
    return <AnimatedLoader isVisible={true} loadingText="Loading" showNavigation={false} tone="focused" />;
  }

  const safeUser     = user || {};
  const getInitials  = (name?: string | null) => {
    if (!name || typeof name !== 'string' || !name.trim()) return 'U';
    try { return name.trim().split(' ').map(w => w.charAt(0)).join('').toUpperCase().substring(0, 2); }
    catch { return 'U'; }
  };
  const userInitials = getInitials(safeUser.name);

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      await signOut();
      router.push('/sign-in');
    } catch (error) {
      console.error('Logout failed:', error);
      setIsLoggingOut(false);
    }
  };

  const handleLinkClick = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setSidebarOpen(false);
  };

  const isActive = (href: string) => pathname === href;

  return (
    <div className="min-h-screen relative overflow-clip">
      {/* Solid base, so scrolling past the last section never shows a
          different colour (the old purple gradient did, on mobile). */}
      <div className="fixed inset-0 -z-10 bg-[var(--bg)] pointer-events-none" aria-hidden="true" />

      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)} role="button" tabIndex={-1} />
      )}

      {/* ── Sidebar ──────────────────────────────── */}
      <aside
        className={`fixed left-0 top-0 h-full w-64 flex flex-col
                    bg-[var(--bg-sidebar)] border-r border-white/[0.06]
                    z-50 transition-transform duration-300 overflow-y-auto scrollbar-hide
                    ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
        aria-label="Main navigation"
      >
        {/* Logo + user card */}
        <div className="px-4 pt-4 pb-3">
          <div className="flex items-center justify-between h-[41px]">
            <Link href="/" className="flex items-center gap-2.5 group" onClick={handleLinkClick}>
              <NextImage src={logo} alt="Preciprocal logo" width={30} height={30} className="rounded-[9px] transition-transform group-hover:scale-105" priority />
              <span className="text-[17px] font-bold text-white tracking-tight">
                Preciprocal
              </span>
            </Link>
            <button onClick={() => setSidebarOpen(false)}
              className="lg:hidden text-slate-400 hover:text-white p-1 rounded-lg transition-colors">
              <X className="w-5 h-5" />
            </button>
          </div>

          <Link href="/profile" onClick={handleLinkClick}
            className="app-glass w-full flex items-center gap-2.5 mt-3
                       bg-[var(--bg-surface)] border border-[var(--border)] px-2.5 py-2 rounded-[10px] shadow-[var(--shadow-md)]
                       hover:border-[var(--border-hover)] transition-colors">
            <div className="relative flex-shrink-0">
              <UserAvatar photoURL={photoURL} initials={userInitials} size="md" />
              <div className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-500 rounded-full border-2 border-[var(--bg-sidebar)]" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-white font-semibold text-[13px] truncate">{safeUser?.name || 'User'}</p>
              <p className="text-slate-400 text-xs truncate mt-0.5" title={safeUser?.email || ''}>{safeUser?.email || ''}</p>
            </div>
          </Link>
        </div>

        {/* Navigation */}
        <nav className="px-3 pb-3 pt-1 space-y-px flex-1" aria-label="App sections">
          <div className="px-2.5 pt-2 pb-1">
            <p className="text-[11px] font-medium text-[var(--text-4)] uppercase tracking-[0.08em]">Menu</p>
          </div>
          {mainNavItems.map(item => {
            const Icon   = item.icon;
            const active = isActive(item.href);
            // "New" on what shipped in the last few weeks. Take an id out
            // once it has been live a month, so the tag keeps meaning something.
            const isNew  = NEW_NAV.has(item.id);
            return (
              <Link key={item.id} href={item.href} onClick={handleLinkClick}
                aria-current={active ? 'page' : undefined}
                className={`group relative flex items-center justify-between h-8 px-2.5 rounded-md text-[13px] transition
                             ${active ? 'bg-white/[0.06] font-medium text-[var(--text-1)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]' : 'text-[var(--text-3)] hover:bg-white/[0.04] hover:text-[var(--text-1)]'}`}>
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon className={`w-4 h-4 transition-colors ${active ? 'text-[var(--accent)]' : 'text-[var(--text-4)] group-hover:text-[var(--text-3)]'}`} strokeWidth={1.75} />
                  <span className="truncate">{item.label}</span>
                </div>
                {isNew && !active && (
                  <span className="text-[10px] px-1.5 py-[3px] rounded-full bg-[var(--accent-subtle)] text-[#a9b0f7] ring-1 ring-inset ring-[var(--accent-border)] font-semibold uppercase tracking-wider leading-none">
                    New
                  </span>
                )}
              </Link>
            );
          })}

          {/* Resources */}
          <div className="pt-5">
            <div className="px-2.5 pt-2 pb-1">
              <p className="text-[11px] font-medium text-[var(--text-4)] uppercase tracking-[0.08em]">Resources</p>
            </div>
            {teamSpaces.map(item => {
              const Icon = item.icon;
              const active = isActive(item.href);
              return (
                <Link key={item.id} href={item.href} onClick={handleLinkClick}
                  aria-current={active ? 'page' : undefined}
                  className={`group flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px] transition
                              ${active ? 'bg-white/[0.06] font-medium text-[var(--text-1)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]' : 'text-[var(--text-3)] hover:bg-white/[0.04] hover:text-[var(--text-1)]'}`}>
                  <Icon className={`w-4 h-4 transition-colors ${active ? 'text-[var(--accent)]' : 'text-[var(--text-4)] group-hover:text-[var(--text-3)]'}`} strokeWidth={1.75} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>

          {/* Recent */}
          {recentPages.length > 0 && (() => {
            const item     = recentPages[0];
            const Icon     = item.icon;
            const isResume = item.id === 'resume';
            return (
              <div className="pt-5">
                <div className="px-2.5 pt-2 pb-1">
                  <p className="text-[11px] font-medium text-[var(--text-4)] uppercase tracking-[0.08em]">Recent</p>
                </div>
                <Link href={isResume && latestResume ? `/resume/${latestResume.id}` : item.href}
                  onClick={handleLinkClick}
                  className="app-glass bg-[var(--bg-surface)] border border-[var(--border)] p-2.5 rounded-[10px] shadow-[var(--shadow-md)] hover:border-[var(--border-hover)] transition-colors block">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 bg-[var(--accent-subtle)] rounded-md flex items-center justify-center flex-shrink-0">
                      <Icon className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-white truncate">
                        {isResume && latestResume ? (latestResume.companyName || latestResume.jobTitle || 'Resume') : item.label}
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {isResume && latestResume ? `Score: ${latestResume.feedback?.overallScore ?? '…'}%` : 'Recently visited'}
                      </p>
                    </div>
                  </div>
                </Link>
              </div>
            );
          })()}

          {/* Other */}
          <div className="pt-5">
            <div className="px-2.5 pt-2 pb-1">
              <p className="text-[11px] font-medium text-[var(--text-4)] uppercase tracking-[0.08em]">Other</p>
            </div>
            {otherItems.map(item => {
              const Icon  = item.icon;
              const badge = navBadge(item.id);
              const active = isActive(item.href);
              return (
                <Link key={item.id} href={item.href} onClick={handleLinkClick}
                  aria-current={active ? 'page' : undefined}
                  className={`group flex items-center justify-between h-8 px-2.5 rounded-md text-[13px] transition
                              ${active ? 'bg-white/[0.06] font-medium text-[var(--text-1)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]' : 'text-[var(--text-3)] hover:bg-white/[0.04] hover:text-[var(--text-1)]'}`}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 transition-colors ${active ? 'text-[var(--accent)]' : 'text-[var(--text-4)] group-hover:text-[var(--text-3)]'}`} strokeWidth={1.75} />
                    <span className="truncate">{item.label}</span>
                  </div>
                  {badge > 0 && (
                    <span
                      aria-label={`${badge} ticket${badge === 1 ? '' : 's'} with a new reply`}
                      className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[var(--primary)] border border-transparent
                                 text-[var(--on-primary)] text-[11px] font-semibold leading-none
                                 flex items-center justify-center"
                    >
                      {badge > 9 ? '9+' : badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </nav>

        {/* ── Plan card ─────────────────────────────── */}
        <div className="px-3 pt-3 pb-2 mt-4">
          <div className="app-glass bg-[var(--bg-surface)] border border-[var(--border)] rounded-xl p-3 space-y-2.5 shadow-[var(--shadow-md)]">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-white">Your plan</span>
              <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${planInfo.badgeClass} text-xs font-semibold`}>
                <PlanIcon className="w-3.5 h-3.5" />
                <span>{planInfo.text}</span>
              </div>
            </div>

            <p className="text-xs text-slate-400 leading-snug">{planInfo.description}</p>

            {planInfo.showUpgrade && (
              <Link href="/pricing" onClick={handleLinkClick}
                className="w-full h-8 rounded-md flex items-center justify-center
                           text-[var(--on-primary)] text-[12.5px] font-semibold
                           bg-[var(--primary)] hover:bg-[var(--primary-hover)] shadow-[var(--shadow-btn)] active:scale-[0.98]
                           transition">
                <Crown className="w-3.5 h-3.5 mr-2" />
                {planInfo.text === 'Pro' ? 'Upgrade to Premium' : 'Upgrade Plan'}
              </Link>
            )}
          </div>
        </div>

        {/* Logout */}
        <div className="px-3 pb-3">
          <button onClick={handleLogout} disabled={isLoggingOut}
            className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md
                       text-[var(--text-3)] hover:bg-red-500/[0.08] hover:text-red-300
                       transition text-[13px] disabled:opacity-50">
            <LogOut className="w-4 h-4" strokeWidth={1.75} />
            <span className="font-medium">{isLoggingOut ? 'Signing out…' : 'Sign out'}</span>
          </button>
        </div>
      </aside>

      {/* ── Main content ─────────────────────────── */}
      {/* The content area is one sheet: cards inside it are outlined, not filled (globals.css .app-main), so a page reads as a single surface. */}
      <div className="lg:pl-64 min-h-screen flex flex-col bg-[var(--sheet)]">
        <header
          className={`fixed top-0 right-0 left-0 lg:left-64 z-40
                      border-b border-white/[0.06] backdrop-blur-xl transition-colors duration-200
                      ${scrolled ? 'bg-[var(--sheet)]/95' : 'bg-[var(--sheet)]/80'}`}
          role="banner"
        >
          <div className="flex items-center justify-between px-4 sm:px-6 py-3.5">
            <div className="flex items-center gap-4 flex-1 min-w-0">
              <button onClick={() => setSidebarOpen(!sidebarOpen)}
                className="lg:hidden bg-white/[0.04] border border-white/[0.08] p-2 rounded-lg hover:bg-white/[0.08] transition-colors"
                aria-label={sidebarOpen ? 'Close menu' : 'Open menu'}>
                <Menu className="w-5 h-5 text-white" />
              </button>
              <div className="hidden lg:block flex-1 max-w-xl">
                <SearchDropdown />
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3">
              <NotificationCenter
                notifications={notifications} unreadCount={unreadCount}
                loading={notificationsLoading}
                onMarkAsRead={markAsRead} onMarkAllAsRead={markAllAsRead} onDelete={deleteNotification}
              />

              <div id="header-account-menu" className="relative">
                <button onClick={() => setShowHeaderMenu(prev => !prev)}
                  className="bg-white/[0.04] border border-white/[0.08] p-1 rounded-lg hover:bg-white/[0.08] hover:border-white/[0.14] transition-colors"
                  aria-label="Open account menu" aria-expanded={showHeaderMenu} aria-haspopup="menu">
                  <UserAvatar photoURL={photoURL} initials={userInitials} size="sm" className="rounded-lg" />
                </button>

                {showHeaderMenu && (
                  <div role="menu" aria-label="Account options"
                    className="absolute top-full right-0 mt-2 w-64
                               bg-[var(--bg-raised)] border border-white/[0.1]
                               rounded-xl shadow-[0_16px_40px_rgba(0,0,0,0.45)] z-50 overflow-hidden animate-fade-in-up">
                    <div className="px-4 pt-4 pb-3 border-b border-white/10">
                      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Current Account</p>
                      <div className="flex items-center gap-3">
                        <UserAvatar photoURL={photoURL} initials={userInitials} size="md" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-white truncate">{safeUser?.name || 'User'}</p>
                          <p className="text-xs text-slate-400 break-all leading-snug mt-0.5">{safeUser?.email || ''}</p>
                        </div>
                      </div>
                      {/* Plan badge in header menu */}
                      <div className={`mt-3 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border ${planInfo.badgeClass} w-fit text-xs font-semibold`}>
                        <PlanIcon className="w-3 h-3" />
                        <span>{planInfo.displayName}</span>
                      </div>
                    </div>

                    <div className="p-2" role="group">
                      <Link href="/sign-in" role="menuitem"
                        onClick={() => { setShowHeaderMenu(false); handleLinkClick(); }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 transition-colors text-slate-300">
                        <ArrowLeftRight className="w-4 h-4 text-slate-400" />
                        <span className="text-sm">Switch Account</span>
                      </Link>

                      <div className="h-px bg-white/10 my-1" />

                      <Link href="/profile" role="menuitem"
                        onClick={() => { setShowHeaderMenu(false); handleLinkClick(); }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 transition-colors text-slate-300">
                        <Settings className="w-4 h-4 text-slate-400" />
                        <span className="text-sm">Account Settings</span>
                      </Link>

                      <Link href="/pricing" role="menuitem"
                        onClick={() => { setShowHeaderMenu(false); handleLinkClick(); }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 transition-colors text-slate-300">
                        <Crown className="w-4 h-4 text-slate-400" />
                        <span className="text-sm">
                          {planInfo.showUpgrade ? 'Upgrade Plan' : 'Manage Subscription'}
                        </span>
                      </Link>

                      <div className="h-px bg-white/10 my-1" />

                      <button role="menuitem"
                        onClick={() => { setShowHeaderMenu(false); handleLogout(); }}
                        disabled={isLoggingOut}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg
                                   hover:bg-red-500/10 transition-colors text-red-400 text-sm disabled:opacity-50">
                        <LogOut className="w-4 h-4" />
                        <span>{isLoggingOut ? 'Logging out…' : 'Sign Out'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Fills the window below the header; see .app-main in globals.css. */}
        <main className="app-main p-4 sm:p-6 mt-[65px] flex-1 flex flex-col min-h-0" id="main-content">
          {/* Page loaders render inside this area, not over the whole app. */}
          <DefaultResumeBanner />
          <LoaderInlineContext.Provider value={true}>
            {children}
          </LoaderInlineContext.Provider>
        </main>
      </div>
    </div>
  );
}

// ─── Root export ──────────────────────────────────────────────────────────────

export default function LayoutClient({ children, user }: LayoutClientProps) {
  return (
    <>
      <Toaster
        position="top-right"
        expand={false}
        gap={8}
        toastOptions={{
          duration: 3000,
          // The Sectira panel, as on tooltips, menus and the calendar: raised,
          // a hairline edge drawn as a shadow, no coloured border. The icon
          // carries the tone.
          style: {
            background: '#151618', border: 'none', borderRadius: '10px',
            color: '#f7f8f8', fontSize: '13px', fontWeight: '500', padding: '11px 14px', gap: '10px',
            boxShadow: '0 0 0 1px rgba(255,255,255,0.08), 0 16px 40px -12px rgba(0,0,0,0.75), 0 4px 12px -4px rgba(0,0,0,0.4)',
          },
          classNames: {
            toast:        'font-sans',
            title:        'text-[13px] font-medium text-[var(--text-1)]',
            description:  'text-[12px] text-[var(--text-3)] mt-0.5',
            success:      '[&>[data-icon]]:text-emerald-400',
            error:        '[&>[data-icon]]:text-rose-400',
            warning:      '[&>[data-icon]]:text-amber-300',
            info:         '[&>[data-icon]]:text-[var(--accent)]',
            actionButton: '!bg-[var(--primary)] hover:!bg-[var(--primary-hover)] !text-[var(--on-primary)] !text-[12px] !font-semibold !rounded-md !px-2.5 !h-7',
            cancelButton: '!bg-white/[0.06] hover:!bg-white/[0.1] !text-[var(--text-2)] !text-[12px] !font-medium !rounded-md !px-2.5 !h-7',
            closeButton:  '!bg-[#151618] !border-white/[0.1] !text-[var(--text-4)] hover:!text-white',
          },
        }}
      />
      <SessionHeartbeat />
      {user && <ActivityTracker />}
      {user && <AttributionReporter />}
      <LayoutContent user={user}>
        {children}
      </LayoutContent>
    </>
  );
}