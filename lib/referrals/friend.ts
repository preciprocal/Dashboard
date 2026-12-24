// lib/referrals/friend.ts
// Invite a friend, both get bonus credits.
//
//   1. The sharer opens their invite link (GET /api/referrals). That creates
//      their code and remembers the device they opened it on.
//   2. The friend signs up through app.preciprocal.com/sign-up?invite=<CODE>.
//      lib/attribution.ts keeps the code, /api/attribution calls
//      recordFriendInvite() once the account exists.
//   3. The friend's first metered feature use (lib/ai/usage-guard.ts) calls
//      scheduleReferralCheck(), which runs the abuse checks after the response
//      and, if they pass, reward_friend_referral() credits both sides.
//
// Abuse rules. The reward is withheld when:
//   - either account has an open flag in flagged_accounts. Held, not
//     rejected: if the flag is dismissed, the friend's next use qualifies.
//   - the friend signed up on a device the sharer opened their invite on,
//     shares a resume (content_hash) with the sharer, or has the same email
//     once dots and +tags are ignored. Rejected, and both accounts flagged
//     referral_abuse for a person to look at.
// Shared IP is deliberately NOT a rule: friends share campus wifi.
//
// Limits of this: a friend whose first use is not a resume upload can upload
// the sharer's resume later, after the reward. The duplicate_resume detector
// still flags that for review. A failed AI call whose usage is refunded still
// counts as the qualifying use.
//
// Server only. Nothing here throws to its caller.
import { randomInt } from "crypto";
import { after } from "next/server";
import { supabaseAdmin } from "@/supabase/admin";
import { flagAccount } from "@/lib/abuse/flag-account";
import { FLAG_REASONS } from "@/lib/config/abuse-guard";
import { featureLabel } from "@/lib/config/plan-features";
import type { FeatureType } from "@/lib/config/usage-limits";
import {
  FRIEND_BONUS,
  INVITE_CODE_RE,
  REFERRAL_CAP,
  SHARER_BONUS,
  type Grant,
} from "@/lib/config/referrals";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_FINGERPRINTS = 10;
const FP_RE = /^[0-9a-f]{64}$/;

export const normaliseInviteCode = (raw: string | null | undefined): string | null => {
  const c = (raw ?? "").trim().toUpperCase();
  return INVITE_CODE_RE.test(c) ? c : null;
};

const cleanFingerprint = (fp: string | null | undefined): string | null =>
  fp && FP_RE.test(fp) ? fp : null;

/** "a.b+x@googlemail.com" and "ab@gmail.com" are the same inbox. */
export function canonicalEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return null;
  let local = e.slice(0, at).split("+")[0];
  let domain = e.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

export const describeGrant = (g: Grant): string[] =>
  (Object.entries(g) as [FeatureType, number][]).filter(([, n]) => n > 0).map(([k, n]) => featureLabel(k, n));

function newCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

// ─── The sharer's side ──────────────────────────────────────────────────────

/** This account's invite code, created on first ask. Remembers the device. */
export async function getOrCreateCode(userId: string, fingerprint: string | null): Promise<string> {
  const fp = cleanFingerprint(fingerprint);
  const { data: existing, error: readErr } = await supabaseAdmin
    .from("referral_codes").select("code, fingerprints").eq("user_id", userId).maybeSingle();
  if (readErr) throw readErr;

  if (existing) {
    const fps = (existing.fingerprints as string[] | null) ?? [];
    if (fp && !fps.includes(fp)) {
      await supabaseAdmin.from("referral_codes")
        .update({ fingerprints: [...fps, fp].slice(-MAX_FINGERPRINTS), updated_at: new Date().toISOString() })
        .eq("user_id", userId);
    }
    return existing.code as string;
  }

  // A collision on 31^8 codes is unlikely; retry a few times if it happens.
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const { error } = await supabaseAdmin.from("referral_codes")
      .insert({ user_id: userId, code, fingerprints: fp ? [fp] : [] });
    if (!error) return code;
    if (error.code !== "23505") throw error;
    // 23505 on user_id: a parallel request created it first.
    const { data: raced } = await supabaseAdmin.from("referral_codes").select("code").eq("user_id", userId).maybeSingle();
    if (raced) return raced.code as string;
  }
  throw new Error("could not allocate an invite code");
}

export interface ReferralSummary {
  code: string;
  invited: number;
  pending: number;
  rewarded: number;
  cap: number;
  sharerBonus: string[];
  friendBonus: string[];
  /** Total credits in each bonus, for the one-line summary. */
  sharerCredits: number;
  friendCredits: number;
}

const total = (g: Grant) => Object.values(g).reduce((a, n) => a + (n ?? 0), 0);

export async function referralSummary(userId: string, fingerprint: string | null): Promise<ReferralSummary> {
  const code = await getOrCreateCode(userId, fingerprint);
  const { data } = await supabaseAdmin.from("friend_referrals").select("status").eq("sharer_id", userId);
  const rows = (data ?? []) as { status: string }[];
  return {
    code,
    invited: rows.length,
    pending: rows.filter(r => r.status === "pending").length,
    rewarded: rows.filter(r => r.status === "rewarded").length,
    cap: REFERRAL_CAP,
    sharerBonus: describeGrant(SHARER_BONUS),
    friendBonus: describeGrant(FRIEND_BONUS),
    sharerCredits: total(SHARER_BONUS),
    friendCredits: total(FRIEND_BONUS),
  };
}

// ─── The friend's side, at sign-up ──────────────────────────────────────────

/**
 * Record who invited a new account. Only fills an empty slot (friend_id is
 * unique); never throws. The caller has already checked the account is new.
 */
export async function recordFriendInvite(
  friendId: string,
  rawCode: string | null | undefined,
  fingerprint: string | null | undefined,
): Promise<boolean> {
  try {
    const code = normaliseInviteCode(rawCode);
    if (!code) return false;
    const { data: owner } = await supabaseAdmin
      .from("referral_codes").select("user_id").eq("code", code).maybeSingle();
    if (!owner || owner.user_id === friendId) return false;

    const { error } = await supabaseAdmin.from("friend_referrals").insert({
      sharer_id: owner.user_id,
      friend_id: friendId,
      code,
      friend_fingerprint: cleanFingerprint(fingerprint),
    });
    if (error) {
      if (error.code === "23505") return false; // already has an inviter
      throw error;
    }
    console.log(`🤝 Friend invite recorded: ${friendId} invited by ${owner.user_id}`);
    return true;
  } catch (err) {
    console.error("[referrals] recording invite failed:", err);
    return false;
  }
}

// ─── Qualification, on the friend's first metered use ───────────────────────

/**
 * Called from every allowed metered use. Cheap when there is nothing to do
 * (one indexed read), and runs after the response so a resume uploaded in
 * this same request is already stored and hashed when the checks read it.
 */
export function scheduleReferralCheck(friendId: string): void {
  const run = () => qualifyFriend(friendId).catch(err => console.error("[referrals] check failed:", err));
  try {
    after(run);
  } catch {
    // Outside a request scope (a script, a test): just run it.
    void run();
  }
}

interface PendingReferral {
  id: string;
  sharer_id: string;
  friend_id: string;
  friend_fingerprint: string | null;
}

async function qualifyFriend(friendId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("friend_referrals")
    .select("id, sharer_id, friend_id, friend_fingerprint")
    .eq("friend_id", friendId)
    .eq("status", "pending")
    .maybeSingle();
  // Includes the table not existing yet (0078 not applied): nothing to do.
  if (error || !data) return;
  const ref = data as PendingReferral;

  const verdict = await abuseVerdict(ref);
  if (verdict.hold) {
    console.log(`⏸️ Referral ${ref.id} held: ${verdict.hold}`);
    return;
  }
  if (verdict.reject) {
    await supabaseAdmin.from("friend_referrals")
      .update({ status: "rejected", reject_reason: verdict.reject })
      .eq("id", ref.id).eq("status", "pending");
    const details = { referralId: ref.id, sharerId: ref.sharer_id, friendId: ref.friend_id, match: verdict.reject };
    await flagAccount(ref.friend_id, FLAG_REASONS.referralAbuse, details);
    await flagAccount(ref.sharer_id, FLAG_REASONS.referralAbuse, details);
    console.log(`🚫 Referral ${ref.id} rejected: ${verdict.reject}`);
    return;
  }

  const { data: status, error: rpcErr } = await supabaseAdmin.rpc("reward_friend_referral", {
    p_referral_id: ref.id,
    p_sharer_grant: SHARER_BONUS,
    p_friend_grant: FRIEND_BONUS,
    p_cap: REFERRAL_CAP,
  });
  if (rpcErr) throw rpcErr;
  if (status !== "rewarded" && status !== "friend_only") return; // someone else got there first

  console.log(`🎁 Referral ${ref.id} ${status}`);
  await notifyRewarded(ref, status === "rewarded");
}

async function abuseVerdict(ref: PendingReferral): Promise<{ hold?: string; reject?: string }> {
  const [flags, profiles, codeRow, resumes] = await Promise.all([
    supabaseAdmin.from("flagged_accounts").select("user_id, reason")
      .in("user_id", [ref.sharer_id, ref.friend_id]).in("status", ["open", "reviewing"]),
    supabaseAdmin.from("profiles").select("user_id, email").in("user_id", [ref.sharer_id, ref.friend_id]),
    supabaseAdmin.from("referral_codes").select("fingerprints").eq("user_id", ref.sharer_id).maybeSingle(),
    supabaseAdmin.from("resumes").select("user_id, content_hash")
      .in("user_id", [ref.sharer_id, ref.friend_id]).not("content_hash", "is", null),
  ]);
  // Any read failing: hold. The next use tries again.
  if (flags.error || profiles.error || codeRow.error || resumes.error) return { hold: "lookup failed" };

  // A referral_abuse flag from an earlier rejection is itself a flag, so a
  // sharer caught once is held on every later invite until it is reviewed.
  if ((flags.data ?? []).length) {
    return { hold: `open flag: ${(flags.data ?? []).map(f => `${f.user_id === ref.friend_id ? "friend" : "sharer"}:${f.reason}`).join(", ")}` };
  }

  const fps = ((codeRow.data?.fingerprints as string[] | null) ?? []);
  if (ref.friend_fingerprint && fps.includes(ref.friend_fingerprint)) return { reject: "same_device" };

  const emailOf = (id: string) => canonicalEmail((profiles.data ?? []).find(p => p.user_id === id)?.email as string | undefined);
  const se = emailOf(ref.sharer_id), fe = emailOf(ref.friend_id);
  if (se && fe && se === fe) return { reject: "same_email" };

  const hashes = (id: string) => new Set((resumes.data ?? []).filter(r => r.user_id === id).map(r => r.content_hash as string));
  const sharerHashes = hashes(ref.sharer_id);
  for (const h of hashes(ref.friend_id)) if (sharerHashes.has(h)) return { reject: "same_resume" };

  return {};
}

async function notifyRewarded(ref: PendingReferral, sharerPaid: boolean): Promise<void> {
  const { data: people } = await supabaseAdmin.from("profiles").select("user_id, name").in("user_id", [ref.sharer_id, ref.friend_id]);
  const first = (id: string, fallback: string) =>
    (((people ?? []).find(p => p.user_id === id)?.name as string | null) ?? "").trim().split(/\s+/)[0] || fallback;

  const rows = [{
    user_id: ref.friend_id, type: "achievement",
    title: "Your welcome bonus is here",
    body: `${describeGrant(FRIEND_BONUS).join(", ")}, for joining through ${first(ref.sharer_id, "a friend")}'s invite. They are used once your monthly allowance runs out, and they never expire.`,
    action_url: "/settings?section=billing", action_label: "See credits",
  }];
  if (sharerPaid) rows.push({
    user_id: ref.sharer_id, type: "achievement",
    title: `${first(ref.friend_id, "Your friend")} joined, so you got bonus credits`,
    body: `${describeGrant(SHARER_BONUS).join(", ")}. They are used once your monthly allowance runs out, and they never expire.`,
    action_url: "/settings?section=billing", action_label: "See credits",
  });
  const { error } = await supabaseAdmin.from("notifications").insert(rows);
  if (error) console.error("⚠️ referral notification:", error.message);
}
