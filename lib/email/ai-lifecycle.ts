// lib/email/ai-lifecycle.ts
// Renders and sends a lifecycle email that a person approved in the ERP. The
// text was drafted by lib/ai/lifecycle-agent.ts and possibly edited by the
// reviewer; this only lays it out. Called by
// app/api/admin/ai-drafts/[id]/send.
//
// Same plain, personal look as lib/email/first-feedback.ts: paragraphs, a
// short signature from Francesca, a quiet unsubscribe line (scope
// 'activation', the same opt-out the other next-step emails use) and the
// one-click List-Unsubscribe headers. Logged to email_sends as 'ai_lifecycle'.
import { Resend } from 'resend';
import { escapeHtml } from '@/lib/email/layout';
import { SENDER_FROM as FROM, SENDER_REPLY_TO as REPLY_TO, SENDER_NAME, SENDER_ROLE } from '@/lib/email/sender';
import { recordEmailSend } from '@/lib/email/track';
import { unsubscribeHeaders } from '@/lib/email/unsubscribe';

const resend = new Resend(process.env.RESEND_API_KEY);

const UNSUBSCRIBE_LINE = 'If you would rather not receive emails like this, you can unsubscribe';

/**
 * Paragraphs are separated by blank lines. Inside a paragraph, consecutive
 * lines starting with "- " become a list; other lines keep their line breaks.
 */
function bodyHtml(bodyText: string): string {
  const paragraphs = bodyText.replace(/\r\n/g, '\n').trim().split(/\n\s*\n/);
  const out: string[] = [];
  for (const para of paragraphs) {
    const lines = para.split('\n');
    let text: string[] = [];
    let items: string[] = [];
    const flushText = () => {
      if (text.length) out.push(`<p style="margin:0 0 14px">${text.map(escapeHtml).join('<br>')}</p>`);
      text = [];
    };
    const flushItems = () => {
      if (items.length) {
        out.push(`<ul style="margin:0 0 14px;padding-left:20px">${items.map(i => `<li style="margin:0 0 6px">${escapeHtml(i)}</li>`).join('')}</ul>`);
      }
      items = [];
    };
    for (const line of lines) {
      if (line.startsWith('- ')) {
        flushText();
        items.push(line.slice(2).trim());
      } else {
        flushItems();
        if (line.trim()) text.push(line.trim());
      }
    }
    flushText();
    flushItems();
  }
  return out.join('\n');
}

export function buildAiLifecycleEmail(d: { bodyText: string; unsubscribeUrl: string }): { html: string; text: string } {
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;background:#ffffff">
<div style="max-width:560px">
${bodyHtml(d.bodyText)}
<p style="margin:18px 0 0">Best regards,<br>${escapeHtml(SENDER_NAME)}<br><span style="color:#666">${escapeHtml(SENDER_ROLE)}</span></p>
<p style="margin:28px 0 0;font-size:12px;line-height:1.5;color:#999">${UNSUBSCRIBE_LINE} <a href="${escapeHtml(d.unsubscribeUrl)}" style="color:#999;text-decoration:underline">here</a>.</p>
</div></body></html>`;

  const text = [
    `${d.bodyText.replace(/\r\n/g, '\n').trim()}\n\n`,
    `Best regards,\n${SENDER_NAME}\n${SENDER_ROLE}\n\n`,
    `--\n${UNSUBSCRIBE_LINE}: ${d.unsubscribeUrl}\n`,
  ].join('');

  return { html, text };
}

/** Throws on a Resend error so the caller can mark the draft failed. Returns the Resend id. */
export async function sendAiLifecycleEmail(d: {
  userId: string;
  to: string;
  subject: string;
  bodyText: string;
  unsubscribeUrl: string;
}): Promise<string | null> {
  if (!process.env.RESEND_API_KEY) throw new Error('Email service not configured');
  const built = buildAiLifecycleEmail(d);
  const { data, error } = await resend.emails.send({
    from: FROM,
    to: d.to,
    replyTo: REPLY_TO,
    subject: d.subject,
    html: built.html,
    text: built.text,
    headers: unsubscribeHeaders(d.unsubscribeUrl),
  });
  if (error) throw new Error(error.message || 'Resend rejected the email');
  await recordEmailSend({ resendId: data?.id, userId: d.userId, emailType: 'ai_lifecycle', subject: d.subject });
  return data?.id ?? null;
}
