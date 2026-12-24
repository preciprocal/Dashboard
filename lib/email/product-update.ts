// lib/email/product-update.ts
//
// The occasional "what's new" email, sent once per campaign by
// app/api/cron/product-update. Gated by the productUpdates preference
// (lib/notifications/preferences.ts): on unless the user switched it off in
// Settings or through the link in one of these emails.
//
// One campaign at a time lives here. To send the next one, replace CAMPAIGN's
// id and copy; the id is the email_sends.email_type that stops a rerun from
// emailing anyone twice, so never reuse one.

import { Resend } from 'resend';
import { renderEmail, renderText } from '@/lib/email/layout';
import { SENDER_FROM, SENDER_REPLY_TO, senderSignature } from '@/lib/email/sender';
import { emailAppUrl } from '@/lib/email/app-url';
import { unsubscribeFooterHtml, unsubscribeFooterText, unsubscribeHeaders } from '@/lib/email/unsubscribe';
import { recordEmailSend } from '@/lib/email/track';

export const CAMPAIGN: {
  id: `product_update_${string}`;
  subject: string;
  preheader: string;
  heading: string;
  paragraphs: string[];
  rows: { label: string; value: string }[];
  /** Optional last row, for something the reader has to act on. */
  check?: { label: string; value: string };
  closing: string;
  cta: { label: string; path: string };
} = {
  id: 'product_update_2026_12',
  subject: 'Free credits for you and a friend, plus mock interviews that push back',
  preheader: 'Real interviewers do not nod along, and now ours do not either. Plus: know when someone opens your resume, and get 15 free credits for inviting a friend.',
  heading: 'More practice, more replies, more free credits',
  paragraphs: [
    'Hi there,',
    'Job hunting wears you down in familiar ways: practice that goes easy on you, messages that vanish without a reply, and a free plan that runs out just when you are on a roll. This update goes after all three.',
  ],
  rows: [
    { label: 'Ran out of free credits mid-search?', value: 'Invite a friend who is job hunting too. When they sign up with your link and try any feature, you get 15 bonus credits, a full extra Free plan plus an extra resume analysis and cover letter, and they get 2 to start. You can do this for up to 3 friends, and bonus credits never expire. Your link is in Settings, under Plan & Billing.' },
    { label: 'Practice that does not go easy on you', value: 'An interviewer who says "great answer" to everything leaves you unprepared for the real thing. Ours now respond to what you actually said, ask the follow-up a real interviewer would, and press on vague answers until you tighten them.' },
    { label: 'Meet the panel before the real one', value: 'Mixed interviews are now one continuous call: HR takes the behavioural questions, then hands you to the technical lead, the way many real interview loops run. Whoever is speaking fills the screen with live captions and a running transcript, so you never lose the thread.' },
    { label: 'Wondering if anyone opened your resume?', value: 'Notes you draft in Find Contacts can now carry a short link to your resume. The first time someone opens it, you get a notification, so you know exactly who to follow up with. Notes open straight in Gmail, Outlook or your mail app, ready to send.' },
  ],
  closing: 'Good luck out there. As always, AI suggestions only reword what is already on your resume, and you review everything before it is sent.',
  cta: { label: 'Get your invite link', path: '/settings?section=billing' },
};

export type ProductUpdateEmail = { subject: string; html: string; text: string };

export function buildProductUpdateEmail(unsubscribeUrl: string): ProductUpdateEmail {
  const url = `${emailAppUrl()}${CAMPAIGN.cta.path}`;
  const c = CAMPAIGN;
  const rows = c.check ? [...c.rows, c.check] : c.rows;
  const paragraphs = [...c.paragraphs];
  const signature = senderSignature('Questions or feedback? Just reply to this email. We read every message.');
  const footerNote = 'You are receiving this because you have a Preciprocal account. We send these only when something new ships.';
  const html = renderEmail({
    preheader: c.preheader,
    eyebrow: 'What is new',
    heading: c.heading,
    paragraphs,
    panel: { title: 'New this month', rows },
    closing: c.closing,
    cta: { label: c.cta.label, url },
    signature,
    footerNote,
    footerExtraHtml: unsubscribeFooterHtml(unsubscribeUrl, 'productUpdates'),
    campaign: c.id,
  });
  const text = renderText({
    heading: c.heading,
    paragraphs,
    panel: { title: 'New this month', lines: rows.map(r => `${r.label}: ${r.value}`) },
    closing: c.closing,
    cta: { label: c.cta.label, url },
    signature,
    footerNote: `${footerNote}\n${unsubscribeFooterText(unsubscribeUrl, 'productUpdates')}`,
    campaign: c.id,
  });
  return { subject: c.subject, html, text };
}

const resend = new Resend(process.env.RESEND_API_KEY);

/** True when Resend accepted it. Logs to email_sends so a rerun skips this user. */
export async function sendProductUpdateEmail(
  to: string,
  userId: string | null,
  email: ProductUpdateEmail,
  unsubscribeUrl: string,
  opts: { test?: boolean } = {},
): Promise<boolean> {
  const subject = opts.test ? `[Test] ${email.subject}` : email.subject;
  const { data, error } = await resend.emails.send({
    from: SENDER_FROM,
    to,
    replyTo: SENDER_REPLY_TO,
    subject,
    html: email.html,
    text: email.text,
    headers: unsubscribeHeaders(unsubscribeUrl),
  });
  if (error) {
    console.error('❌ product update not sent:', error.message);
    return false;
  }
  // A test is logged under its own type, so it never counts as the real send.
  await recordEmailSend({ resendId: data?.id, userId, emailType: opts.test ? `${CAMPAIGN.id}_test` : CAMPAIGN.id, subject });
  return true;
}
