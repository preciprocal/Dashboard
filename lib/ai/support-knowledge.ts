// lib/ai/support-knowledge.ts
// What the support agent (lib/ai/support-agent.ts) is allowed to know about
// the product. Every fact here comes from a real source in this repo, named
// in the comment above it. Anything that quotes a number (limits, prices,
// session lengths, refund windows) is read from the same config the app
// enforces, so the pack cannot drift from the paywall or the refund code.
//
// Rules for editing:
//   - Only add a fact you can point to in the code or in user-facing copy.
//   - Prefer importing a constant over typing a number.
//   - If a policy is not written down anywhere, leave it out. The agent is
//     told that anything missing here goes to a human.
import { SITE } from '@/lib/seo';
import { PLAN_PRICE_CENTS } from '@/lib/config/plan-prices';
import { INTERVIEW_DURATION_SECONDS } from '@/lib/config/interview-limits';
import { planFeatureLines, featureLabel } from '@/lib/config/plan-features';
import { PACKS, isGroupPack, GROUP_SEATS } from '@/lib/config/packs';
import { TRIAL_DAYS } from '@/lib/config/student-perk';
import {
  FIRST_REFUND_WINDOW_DAYS,
  FIRST_REFUND_MAX_PLAN_USED_PCT,
  FIRST_REFUND_MAX_FEATURE_USED_PCT,
  UNUSED_REFUND_EVERY_DAYS,
} from '@/lib/config/refund';
import type { FeatureType } from '@/lib/config/usage-limits';

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const mins = (k: 'free' | 'pro' | 'premium') => Math.round(INTERVIEW_DURATION_SECONDS[k] / 60);

/** Plans and limits. Source: lib/config/usage-limits.ts, plan-prices.ts, plan-features.ts (also shown on /pricing and in the Help FAQ). */
function plansSection(): string {
  const lines = (k: 'free' | 'pro' | 'premium') => planFeatureLines(k).map(l => `    - ${l.text}`).join('\n');
  return `PLANS AND MONTHLY ALLOWANCES
- Free (${usd(PLAN_PRICE_CENTS.free)}), no card needed to start:
${lines('free')}
- Pro (${usd(PLAN_PRICE_CENTS.pro)}/month):
${lines('pro')}
- Premium (${usd(PLAN_PRICE_CENTS.premium)}/month):
${lines('premium')}
    - priority support with a reply within 24 hours
- Every plan is a monthly allowance, not unlimited use. Job tracking is unlimited on every plan.
- Mock interview sessions are capped at ${mins('free')} minutes on Free, ${mins('pro')} on Pro and ${mins('premium')} on Premium; the interviewer wraps up as time runs out.
- Limits reset monthly on the billing date (the signup date for Free accounts). Users can see what they have left in Settings.
- When a limit is reached the app says so and suggests upgrading. An unpaid renewal is held to Free limits until it is paid (lib/billing/renewal-gate.ts).
- Cancelling: from Settings at any time. Paid features stay until the end of the current billing period, then the account moves to Free. Data, analyses and interview history stay.
- Changing email: Settings > Profile, then confirm via the verification email.`;
}

/** Credit packs. Source: lib/config/packs.ts (shown on /pricing). */
function packsSection(): string {
  const singles = Object.values(PACKS).filter(p => !isGroupPack(p.key));
  const rows = singles.map(p => {
    const grants = Object.entries(p.grants)
      .map(([f, n]) => featureLabel(f as FeatureType, n as number))
      .join(', ');
    return `- ${p.name} ($${p.priceUsd.toFixed(2)}): ${grants}. ${p.description}`;
  });
  return `CREDIT PACKS (one-time purchases on the Pricing page)
- Stack on any plan, never expire, and are used only after the monthly allowance runs out.
${rows.join('\n')}
- Group versions exist for ${GROUP_SEATS} people (the buyer included), each getting the full pack.
- Unused credit packs can be returned within 7 days, less the card processing fee.
- Do not promise a pack is purchasable right now; point to the Pricing page.`;
}

/** Refund policy. Source: lib/config/refund.ts and the refund answer in app/(root)/help/page.tsx. */
function refundSection(): string {
  return `REFUND POLICY (as published in the Help FAQ)
- At any point in the billing month the user can ask for back the unused part of THAT month's payment, refunded straight away, less card processing fees (the payment provider keeps them, for example about $0.66 on a $9.99 payment). Each feature counts by what it costs to run, so a mock interview counts for more than a cover letter.
- In the first ${FIRST_REFUND_WINDOW_DAYS} days, if the plan is barely used (under ${FIRST_REFUND_MAX_PLAN_USED_PCT}%, and no feature more than ${FIRST_REFUND_MAX_FEATURE_USED_PCT}% used), the first payment is refunded instead, less the same fees.
- Either way the paid plan then ends and the account moves to Free.
- Refunds only happen on request. Once a new billing month starts the previous month can no longer be refunded.
- An unused-credits refund is available once every ${Math.round(UNUSED_REFUND_EVERY_DAYS / 30)} months.
- Requested from Settings > Plan & Billing > Refunds. Banks usually take 5 to 10 business days to show a refund.
- The agent must NOT approve, deny, calculate or promise a refund amount. Point to Settings > Plan & Billing > Refunds and mark needs_human if the user asks us to do it for them or disputes a charge.`;
}

/** Student perk. Source: lib/config/student-perk.ts and the Help FAQ. */
function studentSection(): string {
  return `STUDENT PERK
- Verify a .edu email and Pro is free for ${TRIAL_DAYS} days, with no card needed. Nothing is charged: when the ${TRIAL_DAYS} days end the account moves to Free.
- One redemption per device and per .edu address (shared lab or library computers can only claim once).`;
}

/**
 * Features. Sources: page descriptions in app/(root)/<feature>/page.tsx
 * (PageHeader description props) and the Help FAQ answers that were
 * corrected against the code (app/(root)/help/page.tsx, comment above `faqs`).
 */
function featuresSection(): string {
  return `FEATURES (names as the app labels them)
- What Preciprocal is: helps F-1 and OPT students (and other job seekers) find jobs and apply. Live postings from employers' own job boards with their E-Verify and H-1B records, resume and cover letter tailoring per posting, AI mock interviews, and study plans for an interview date.
- Getting started: sign up, answer setup questions (roles, work status, resume), changeable later in Settings under Job setup. A resume analysis is the recommended first step.
- Jobs: open roles from employers' own job boards, checked before you apply.
- Apply: tailor the resume and cover letter to one job, then prepare for each round. Tailoring only uses what the resume already says; nothing is invented. Counts as one "tailored application" from the allowance.
- Resumes / Resume Analysis: upload a PDF (max 5MB). Gives an ATS score: 80+ very good, 60 to 79 fair to good, under 60 needs work. It is an estimate, not a score any employer uses. Suggestions are accepted, edited or rejected one by one; nothing changes automatically. Multiple resumes can be analysed and compared. Resumes can be downloaded as PDF from their page.
- Recruiter Eye Simulation: an AI read of the resume as a recruiter for the target role might do a first pass. It is a simulation, not feedback from a real recruiter.
- Cover Letters: written from the resume and the job description; saved to the dashboard where they can be edited, downloaded or reused.
- Interview Practice (mock interviews): voice conversation with an AI interviewer for the chosen role, company, level and type (technical, behavioral, system design, or mixed). Follow-up questions; a score and written feedback per answer at the end. Questions are AI-generated, not from a bank of real interview questions. Finished interviews can be retaken. Sessions are saved with transcripts and feedback. A microphone is required; a laptop with a good mic and steady connection works best.
- Preparation Planner: day-by-day study plan from role, company, interview date and level. Tasks can be marked done; the plan can be rebalanced over the days left. When every task is done a quiz on the plan opens.
- Interview Journal: log REAL interviews sat elsewhere (company, role, stage, outcome, how it felt), unlimited on every plan; an AI analysis across the journal finds patterns (counted separately).
- Job Tracker: every application from wishlist to offer, unlimited on every plan. Shows E-Verify and H-1B history for employers. Find Contacts lives in the Job Tracker.
- Career Tools: LinkedIn profile review and outreach messages.
- Salary: what an occupation pays in an area, and where an offer sits.
- Works on phones and tablets; supported browsers are current Chrome, Edge, Firefox, Safari and Brave.
- Data: sent over encrypted connections, not sold. Privacy policy: ${SITE.marketing}/privacy.
- Support: tickets from Help & Support > Contact. We reply by email and the full thread stays in Help & Support > Tickets. Premium includes a reply within 24 hours; on other plans the team replies as soon as they can. Never promise a faster time.`;
}

/**
 * Chrome extension. Sources: extension/manifest.json (description, sites),
 * app/(root)/extension/page.tsx (what it does, what it will not do),
 * extension/sensitive-answers.js, extension/everify-badge.js,
 * extension/upsell.js and lib/config/extension-upsell.ts.
 */
function extensionSection(): string {
  return `CHROME EXTENSION
- Works in Chrome or another Chromium browser. Install from the Chrome Web Store, then sign in; the app's Extension page notices it.
- Saves LinkedIn jobs in one click: role, company and posting go into the Job Tracker.
- Fills application forms on employers' sites from the profile: name, contact, education, links, resume, and the answers saved in Auto-apply (Profile > auto-apply settings).
- Clicks through Apply buttons and "how would you like to apply" choices, and asks the user to sign in when the site needs it.
- Supported sites: LinkedIn, plus Greenhouse, Lever, Workday, Ashby, iCIMS, SmartRecruiters, Jobvite, Taleo, SuccessFactors, BambooHR, Workable, Indeed, Wellfound, Rippling, Teamtailor, Recruitee, Breezy, ADP.
- Shows an E-Verify chip while applying, from the public E-Verify Employer Search copied daily. "Not found" means it could not match the name, not that the employer does not use E-Verify.
- What it will NOT do: submit an application (the user always presses Submit); answer demographic, work authorization, sponsorship or legal questions the user has not answered in their profile (those are left blank, outlined and listed for the user); type or choose passwords (on a sign-in screen it fills the email and waits).
- Submitted applications are logged in the Job Tracker.
- Every extension feature works the same on Free and paid plans. After sustained auto-apply use it may show a dismissible Pro suggestion at most once every 30 days; dismissing it changes nothing.
- If the extension is not filling a site that is on the list, or behaves oddly, that is a bug for a teammate (needs_human), after suggesting the basics only if clearly relevant: make sure it is signed in and updated to the latest version.`;
}

/** Account closure. Source: app/(root)/settings/page.tsx (handleRequestDeletion) and the Help FAQ. */
function accountSection(): string {
  return `ACCOUNT
- Profile details: Settings > Profile.
- Account closure is requested from Settings (Danger zone). It opens a support ticket and the team deletes the account and its data; an active subscription is cancelled. It cannot be undone. Always needs_human: the agent only acknowledges and says the team is handling it.`;
}

/** The full pack, built once per process. */
let cached: string | null = null;
export function supportKnowledgePack(): string {
  if (cached) return cached;
  cached = [
    `PRODUCT KNOWLEDGE PACK for ${SITE.name} (${SITE.app}). This is everything you may state as fact. If an answer is not here or in the account facts, do not guess.`,
    featuresSection(),
    extensionSection(),
    plansSection(),
    packsSection(),
    refundSection(),
    studentSection(),
    accountSection(),
  ].join('\n\n');
  return cached;
}
