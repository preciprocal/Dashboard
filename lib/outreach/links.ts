// lib/outreach/links.ts
//
// Server side of tracked resume links (supabase/migrations/0075_outreach_links.sql).
// A link points at the student's current resume, read when it is opened, so a
// resume updated after the email went out is the one the reader sees.
//
// Every caller treats a failure here as "no link": before 0075 is applied the
// tables do not exist, and the note must still open without one.

import { randomBytes } from 'crypto';
import { supabaseAdmin } from '@/supabase/admin';
import { emailAppUrl } from '@/lib/email/app-url';
import { pdfName } from '@/lib/applications/resume-source';
import type { OutreachLink, SendChannel } from '@/lib/outreach/compose';

export const LINK_COLUMNS = 'id, token, user_id, application_id, recipient_name, recipient_email, recipient_company, channel, disabled_at, created_at, first_viewed_at, last_viewed_at, view_count';

export interface LinkRow {
  id: string; token: string; user_id: string; application_id: string | null;
  recipient_name: string | null; recipient_email: string | null; recipient_company: string | null;
  channel: SendChannel | null; disabled_at: string | null; created_at: string;
  first_viewed_at: string | null; last_viewed_at: string | null; view_count: number;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const TOKEN_LENGTH = 12;
export const TOKEN_RE = /^[A-Za-z0-9]{10,32}$/;

/** 12 base62 characters from the system CSPRNG, about 71 bits. */
export function makeToken(length = TOKEN_LENGTH): string {
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      // 248 = 4 * 62: rejecting bytes above it keeps every character equally likely.
      if (b < 248 && out.length < length) out += ALPHABET[b % 62];
    }
  }
  return out;
}

export const linkUrl = (token: string) => `${emailAppUrl()}/r/${token}`;

export function toLink(row: LinkRow): OutreachLink {
  return {
    id: row.id, token: row.token, url: linkUrl(row.token), applicationId: row.application_id,
    recipientName: row.recipient_name, recipientEmail: row.recipient_email, recipientCompany: row.recipient_company,
    channel: row.channel, createdAt: row.created_at, firstViewedAt: row.first_viewed_at,
    lastViewedAt: row.last_viewed_at, viewCount: row.view_count ?? 0, disabledAt: row.disabled_at,
  };
}

/** Where the student's resume file is: a path in the private bucket, or a legacy file URL. */
export interface ResumeSource { path: string | null; url: string | null; fileName: string }

/**
 * The student's current resume: the default one in Profile settings
 * (users/<uid>/resume.pdf, recorded in profiles.resume_path), else the newest
 * resume uploaded to the app that has a file. Null when they have none.
 */
export async function currentResume(supabaseUserId: string): Promise<ResumeSource | null> {
  const { data: profile } = await supabaseAdmin.from('profiles')
    .select('resume_path, resume_file_name').eq('user_id', supabaseUserId).maybeSingle();
  const settingsPath = profile?.resume_path as string | null | undefined;
  if (settingsPath) {
    const fileName = pdfName(profile?.resume_file_name as string | null);
    if (/^https?:\/\//i.test(settingsPath)) return { path: null, url: settingsPath, fileName };
    if (await fileExists(settingsPath)) return { path: settingsPath, url: null, fileName };
  }
  const { data: rows } = await supabaseAdmin.from('resumes')
    .select('file_name, original_file_name, resume_path, file_url, deleted')
    .eq('user_id', supabaseUserId)
    .order('created_at', { ascending: false })
    .limit(5);
  for (const r of rows ?? []) {
    if (r.deleted) continue;
    const fileName = pdfName((r.original_file_name || r.file_name) as string | null);
    const path = r.resume_path as string | null;
    if (path && !/^https?:\/\//i.test(path)) return { path, url: null, fileName };
    const url = (r.file_url as string | null) || (path && /^https?:\/\//i.test(path) ? path : null);
    if (url) return { path: null, url, fileName };
  }
  return null;
}

async function fileExists(path: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.storage.from('user-files').createSignedUrl(path, 30);
  return !error && !!data?.signedUrl;
}

/** A short-lived URL for the resume file; `download` asks the browser to save it. */
export async function resumeFileUrl(src: ResumeSource, download: boolean): Promise<string | null> {
  if (!src.path) return src.url;
  const { data, error } = await supabaseAdmin.storage.from('user-files')
    .createSignedUrl(src.path, 5 * 60, download ? { download: src.fileName } : undefined);
  if (error || !data) return null;
  return data.signedUrl;
}

/** An enabled link by its token, or null (unknown, turned off, or no table yet). */
export async function activeLinkByToken(token: string): Promise<LinkRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  const { data, error } = await supabaseAdmin.from('outreach_links').select(LINK_COLUMNS).eq('token', token).maybeSingle();
  if (error) { console.error('⚠️ outreach link lookup:', error.message); return null; }
  const row = data as LinkRow | null;
  return row && !row.disabled_at ? row : null;
}

// Mail security scanners (Safe Links, Mimecast, Proofpoint, Barracuda) and
// link previewers announce themselves often enough to be worth filtering,
// though the beacon only runs in a real browser anyway.
const BOT_UA = /bot|crawl|spider|slurp|preview|scanner|scan|fetch|monitor|headless|phantom|puppeteer|playwright|selenium|python|curl|wget|httpclient|java\/|okhttp|go-http|axios|node-fetch|libwww|safelinks|mimecast|proofpoint|barracuda|forcepoint|symantec|trendmicro|sophos|fireeye|cisco|zscaler|ironport|facebookexternalhit|slackbot|discordbot|whatsapp|telegrambot|linkedinbot|skypeuripreview|microsoftpreview|google-?read-?aloud|lighthouse/i;

export function isBotUa(ua: string | null): boolean {
  if (!ua || ua.length < 20) return true;
  return BOT_UA.test(ua);
}

/** 'mobile' or 'desktop'. The raw user agent is never stored. */
export function uaClass(ua: string | null): 'mobile' | 'desktop' {
  return ua && /mobi|android|iphone|ipad|ipod/i.test(ua) ? 'mobile' : 'desktop';
}
