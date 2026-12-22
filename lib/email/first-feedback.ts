// lib/email/first-feedback.ts
// The one-time "Your experience with Preciprocal so far" email from Francesca,
// sent by app/api/cron/first-feedback the morning after a new user first tries
// something.
//
// ─── Which version ──────────────────────────────────────────────────────────
//   used the Chrome extension   asks about the extension
//   otherwise                   asks about the FIRST feature they tried,
//                               earliest by timestamp
//   tried nothing               no email from here; the activation series
//                               (lib/email/activation.ts) covers them
//
// ─── Why it is plain ────────────────────────────────────────────────────────
// It is a personal note asking for a reply, so it looks like one: a few
// paragraphs, two questions, a signature. No branded template, no buttons,
// no tracking-heavy layout. The copy was approved word for word; only the
// feature phrase changes between versions. It asks open questions and never
// suggests that something went wrong.
//
// ─── Anti-spam rules (enforced by the cron and migration 0076) ──────────────
// At most one per user, ever, claimed atomically on profiles. Only accounts
// created after the rollout, 16 hours to 7 days old, with a verified address,
// not opted out of next-step emails (which bounces and spam reports also
// switch off), and with no other email from us in the last day. One-click
// unsubscribe in the headers and a quiet link in the footer.
import { Resend } from 'resend';
import { escapeHtml, firstName } from '@/lib/email/layout';
import { SENDER_FROM as FROM, SENDER_REPLY_TO as REPLY_TO, SENDER_NAME, SENDER_ROLE } from '@/lib/email/sender';
import { recordEmailSend } from '@/lib/email/track';
import { unsubscribeHeaders } from '@/lib/email/unsubscribe';

const resend = new Resend(process.env.RESEND_API_KEY);

export const FIRST_FEEDBACK_SUBJECT = 'Your experience with Preciprocal so far';

export type FirstFeedbackVariant =
  | 'extension'
  | 'resume'
  | 'interview'
  | 'coverLetter'
  | 'tracker'
  | 'planner'
  | 'debrief'
  | 'linkedin'
  | 'contacts';

/** What follows "As you get started with". Names match the app's own labels. */
export const VARIANT_PHRASE: Record<FirstFeedbackVariant, string> = {
  extension: 'the Preciprocal Chrome extension',
  resume: 'Resume Analysis',
  interview: 'mock interviews',
  coverLetter: 'the Cover Letter generator',
  tracker: 'the Job Tracker',
  planner: 'the Planner',
  debrief: 'the Interview Journal',
  linkedin: 'the LinkedIn profile review in Career Tools',
  contacts: 'Find Contacts in the Job Tracker',
};

export interface FirstFeedbackData {
  userId: string;
  email: string;
  name: string | null;
  variant: FirstFeedbackVariant;
  unsubscribeUrl: string;
}

const QUESTIONS = [
  'What has been most useful to you?',
  'Is there anything you would like to see added or improved?',
];

export function buildFirstFeedbackEmail(d: Pick<FirstFeedbackData, 'name' | 'variant' | 'unsubscribeUrl'>): {
  subject: string;
  html: string;
  text: string;
} {
  const greeting = `Hi ${firstName(d.name)},`;
  const before = [
    greeting,
    `Thank you for joining Preciprocal. My name is ${SENDER_NAME}, and I'm part of our Customer Success team.`,
    `As you get started with ${VARIANT_PHRASE[d.variant]}, I would welcome your thoughts on your experience so far. In particular:`,
  ];
  const after = [
    'Your feedback directly shapes what we build next. Simply reply to this email; I read every response personally.',
  ];
  const unsubscribeLine = 'If you would rather not receive emails like this, you can unsubscribe';

  const P = (s: string) => `<p style="margin:0 0 14px">${escapeHtml(s)}</p>`;
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;background:#ffffff">
<div style="max-width:560px">
${before.map(P).join('\n')}
<ul style="margin:0 0 14px;padding-left:20px">${QUESTIONS.map(q => `<li style="margin:0 0 6px">${escapeHtml(q)}</li>`).join('')}</ul>
${after.map(P).join('\n')}
<p style="margin:18px 0 0">Best regards,<br>${escapeHtml(SENDER_NAME)}<br><span style="color:#666">${escapeHtml(SENDER_ROLE)}</span></p>
<p style="margin:28px 0 0;font-size:12px;line-height:1.5;color:#999">${unsubscribeLine} <a href="${escapeHtml(d.unsubscribeUrl)}" style="color:#999;text-decoration:underline">here</a>.</p>
</div></body></html>`;

  const text = [
    ...before.map(s => `${s}\n\n`),
    QUESTIONS.map(q => `- ${q}`).join('\n'),
    '\n\n',
    ...after.map(s => `${s}\n\n`),
    `Best regards,\n${SENDER_NAME}\n${SENDER_ROLE}\n\n`,
    `--\n${unsubscribeLine}: ${d.unsubscribeUrl}\n`,
  ].join('');

  return { subject: FIRST_FEEDBACK_SUBJECT, html, text };
}

/** True when Resend accepted it. Logged to email_sends as 'first_feedback'. */
export async function sendFirstFeedbackEmail(d: FirstFeedbackData): Promise<boolean> {
  const built = buildFirstFeedbackEmail(d);
  try {
    const { data: sent, error } = await resend.emails.send({
      from: FROM,
      to: d.email,
      replyTo: REPLY_TO,
      subject: built.subject,
      html: built.html,
      text: built.text,
      headers: unsubscribeHeaders(d.unsubscribeUrl),
    });
    if (error) throw error;
    await recordEmailSend({ resendId: sent?.id, userId: d.userId, emailType: 'first_feedback', subject: built.subject });
    return true;
  } catch (err) {
    console.error('⚠️ First feedback email send failed for user:', d.userId, err);
    return false;
  }
}
