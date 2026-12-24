// lib/config/referrals.ts
// Invite a friend: what each side gets, and how many times.
// The mechanics are in lib/referrals/friend.ts and
// supabase/migrations/0078_friend_referrals.sql.

import { USAGE_LIMITS, type FeatureType } from "@/lib/config/usage-limits";
import { UNENFORCED_GRANT_CATEGORIES } from "@/lib/config/packs";

export type Grant = Partial<Record<FeatureType, number>>;

/**
 * The sharer's bonus per rewarded friend: one more Free plan's worth of every
 * metered feature, plus one resume analysis and one cover letter.
 *
 * Derived from USAGE_LIMITS.free so it stays "a little more than the free
 * plan" when the free plan changes. Unlimited (-1) and unmetered categories
 * are left out: credits in them could never be spent.
 */
export const SHARER_BONUS: Grant = (() => {
  const g: Grant = {};
  for (const [k, n] of Object.entries(USAGE_LIMITS.free) as [FeatureType, number][]) {
    if (n > 0 && !UNENFORCED_GRANT_CATEGORIES.includes(k)) g[k] = n;
  }
  g.resumes = (g.resumes ?? 0) + 1;
  g.coverLetters = (g.coverLetters ?? 0) + 1;
  return g;
})();

/** The friend's welcome bonus, on top of their own Free plan. */
export const FRIEND_BONUS: Grant = { resumes: 1, coverLetters: 1 };

/** Rewarded friends per sharer, ever. Friends past the cap still get theirs. */
export const REFERRAL_CAP = 3;

/** The invite link a friend opens. */
export const inviteLink = (appUrl: string, code: string) => `${appUrl}/sign-up?invite=${code}`;

/** Upper-case, no 0/O/1/I/L, so a code read aloud or retyped survives. */
export const INVITE_CODE_RE = /^[A-HJKMNP-Z2-9]{8}$/;
