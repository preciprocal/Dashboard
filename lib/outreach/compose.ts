// lib/outreach/compose.ts
//
// Browser-safe helpers for sending an outreach note from Find Contacts: the
// compose URL for each way to send, the resume link line put into the note,
// and how a tracked link's status reads. The links themselves are made and
// counted on the server (lib/outreach/links.ts).

export type SendChannel = 'gmail' | 'outlook' | 'mailto';

/** A tracked resume link as the app routes return it. */
export interface OutreachLink {
  id: string;
  token: string;
  url: string;
  applicationId: string | null;
  recipientName: string | null;
  recipientEmail: string | null;
  recipientCompany: string | null;
  channel: SendChannel | null;
  createdAt: string;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  viewCount: number;
  disabledAt: string | null;
}

interface Draft { to: string; subject: string; body: string }

// encodeURIComponent, not URLSearchParams: URLSearchParams writes a space as
// "+", and Outlook on the web keeps a literal "+" in some redirects.
const enc = (s: string) => encodeURIComponent(s);
const lf = (s: string) => s.replace(/\r\n?/g, '\n');

/** Gmail on the web, in the signed-in account's compose window. */
export function gmailComposeUrl({ to, subject, body }: Draft): string {
  return `https://mail.google.com/mail/?view=cm&to=${enc(to)}&su=${enc(subject)}&body=${enc(lf(body))}`;
}

/**
 * Outlook on the web. outlook.office.com is the work and school address;
 * personal Outlook.com accounts use outlook.live.com, offered beside it.
 */
export function outlookComposeUrl({ to, subject, body }: Draft, personal = false): string {
  const base = personal ? 'https://outlook.live.com/mail/0/deeplink/compose' : 'https://outlook.office.com/mail/deeplink/compose';
  return `${base}?to=${enc(to)}&subject=${enc(subject)}&body=${enc(lf(body))}`;
}

/** The device's mail app. RFC 6068 wants CRLF line breaks in a mailto body. */
export function mailtoUrl({ to, subject, body }: Draft): string {
  return `mailto:${enc(to)}?subject=${enc(subject)}&body=${enc(lf(body).replace(/\n/g, '\r\n'))}`;
}

const SIGN_OFF = /^(best|best regards|best wishes|all the best|thanks|thanks again|thanks so much|thank you|thank you so much|many thanks|regards|kind regards|warm regards|warmly|warm wishes|cheers|sincerely|respectfully|appreciatively|with gratitude|gratefully|talk soon|looking forward)\b[^\n]{0,20}[,.!]?\s*$/i;

export const resumeLine = (url: string) => `You can see my resume here: ${url}`;

/**
 * The note with the resume link line added just before the sign-off ("Best,"),
 * or at the end when no sign-off line is found.
 */
export function withResumeLink(body: string, url: string): string {
  const text = lf(body).replace(/\s+$/, '');
  if (!url || text.includes(url)) return text;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i > 0; i--) {
    if (!SIGN_OFF.test(lines[i].trim())) continue;
    const before = lines.slice(0, i).join('\n').replace(/\s+$/, '');
    return `${before}\n\n${resumeLine(url)}\n\n${lines.slice(i).join('\n')}`;
  }
  return `${text}\n\n${resumeLine(url)}`;
}

/** "2 hours ago", from an ISO time. */
export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** How a link's status reads beside the contact. */
export function linkStatus(link: OutreachLink): { label: string; tone: 'opened' | 'waiting' | 'off' } {
  if (link.disabledAt) return { label: 'Resume link turned off', tone: 'off' };
  if (link.lastViewedAt) {
    const times = link.viewCount > 1 ? ` (${link.viewCount} views)` : '';
    return { label: `Resume opened ${timeAgo(link.lastViewedAt)}${times}`, tone: 'opened' };
  }
  return { label: 'Resume not opened yet', tone: 'waiting' };
}
