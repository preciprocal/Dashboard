"use server";

import { recordAccountEvent } from "@/lib/account-events";
import { createServerSupabaseClient } from "@/supabase/server";
import { supabaseAdmin } from "@/supabase/admin";
import { resolveDataUserId, toSupabaseUserId } from "@/lib/auth/verify-request";
import { tryMigrateLegacyPassword } from "@/lib/auth/legacy-password";
import { redis, RedisKeys } from "@/lib/redis/redis-client";
import { USAGE_LIMITS, normalisePlan } from "@/lib/config/usage-limits";
import { sendWelcomeEmail } from "@/lib/email/welcome";
import { sendNewSignupAlert } from "@/lib/email/new-signup-admin";
import { checkSignupCluster } from "@/lib/abuse/signup-cluster";
import { findAccountHoldingEduAddress, CLAIMED_EDU_SIGNUP_MESSAGE } from "@/lib/abuse/claimed-edu-address";
import { checkSignupAllowed, recordSignup } from "@/lib/redis/signup-limiter";
import { SIGNUP_BLOCKED_MESSAGE } from "@/lib/config/abuse-guard";
import { computeUsagePeriod, pickAnchor } from "@/lib/usage/period";
import { PHONE_VERIFICATION_ENABLED, REQUIRES_PHONE_CLAIM } from "@/lib/config/phone-verification";
import { headers } from "next/headers";
import { safeRedirect } from "@/lib/auth/destination";
import { creatorForUser } from "@/lib/affiliates/creator";

/**
 * Stamp a brand-new account as needing phone verification.
 *
 * Written into app_metadata (admin-only, so the user cannot clear it) rather
 * than a database column, because the middleware gate reads it straight off the
 * JWT - gating on a Postgres column would mean a database round trip on every
 * page navigation.
 *
 * Applied ONLY at creation, which is what grandfathers every existing account:
 * they carry no such claim and are never gated.
 *
 * Non-fatal. A failure here means one account slips through unverified, which
 * is far better than failing a signup the user has already completed.
 */
async function markPhoneVerificationRequired(userId: string) {
  if (!PHONE_VERIFICATION_ENABLED) return;
  try {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      app_metadata: { [REQUIRES_PHONE_CLAIM]: true },
    });
    if (error) throw error;
  } catch (err) {
    console.error("⚠️ Could not flag account for phone verification (non-fatal):", err);
  }
}


// ─── Constants ────────────────────────────────────────────────────────────────

const USER_CACHE_TTL = 5 * 60; // 5 minutes

// ─── Types ────────────────────────────────────────────────────────────────────

interface SignUpParams {
  name: string;
  email: string;
  password: string;
  /** Device fingerprint from lib/fingerprint.ts. Absent when the browser
   *  blocks the APIs it's built from - treated as "no signal", never as a
   *  reason to reject. */
  fingerprint?: string;
  /** The Terms and Privacy checkbox. Checked here as well as in the form,
   *  because a server action can be called without the form. */
  acceptedTerms: boolean;
  /** Where to land after confirming the email (lib/auth/destination.ts).
   *  Saved on the user and read back by app/auth/confirm. */
  next?: string;
}

interface SignInParams {
  email: string;
  password: string;
}

interface TimestampLike {
  toDate: () => Date;
  _seconds?: number;
  _nanoseconds?: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  provider: string;
  createdAt: string;
  updatedAt: string;
  lastLogin?: string;
  isAdmin?: boolean;
  /** An approved creator affiliate: shows the Creator nav entry. */
  isCreator?: boolean;
  subscription?: {
    plan: string;
    status: string;
    interviewsUsed: number;
    interviewsLimit: number;
    createdAt: string;
    updatedAt: string;
    trialEndsAt: string | null;
    subscriptionEndsAt: string | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    canceledAt: string | null;
    lastPaymentAt: string | null;
    studentVerified?: boolean;
    studentEduEmail?: string | null;
    studentVerifiedAt?: string | null;
  };
  usage?: {
    coverLettersUsed: number;
    resumesUsed: number;
    studyPlansUsed: number;
    interviewsUsed: number;
    interviewDebriefsUsed: number;
    linkedinOptimisationsUsed: number;
    coldOutreachUsed: number;
    findContactsUsed: number;
    jobTrackerUsed: number;
    lastReset: string;
    lastUpdated?: string;
  };
}

// ─── Plan helpers ─────────────────────────────────────────────────────────────

// usage_counters rows are created lazily by the increment_usage_counter RPC
// (lib/ai/usage-guard.ts) on first use each month, so signup no longer needs
// to pre-seed a usage row. The old `limits` snapshot map is gone too -
// USAGE_LIMITS[plan] is read fresh at request time instead of being
// denormalized onto the user record, so there's nothing to drift out of
// sync and nothing to self-heal on sign-in.

// ─── Cache helpers ────────────────────────────────────────────────────────────

interface CachedData<T> {
  data: T;
  cachedAt: string;
}

async function getCachedUser(userId: string): Promise<User | null> {
  if (!redis) return null;
  try {
    const key    = `user:${userId}`;
    const cached = await redis.get(key);
    if (cached) {
      console.log(`✅ Cache HIT - User ${userId}`);
      const data = typeof cached === "string" ? JSON.parse(cached) : cached;
      return (data as CachedData<User>).data;
    }
    console.log(`❌ Cache MISS - User ${userId}`);
    return null;
  } catch (error) {
    console.error("Redis get error:", error);
    return null;
  }
}

async function cacheUser(user: User): Promise<void> {
  if (!redis) return;
  try {
    const key  = `user:${user.id}`;
    const data: CachedData<User> = { data: user, cachedAt: new Date().toISOString() };
    await redis.setex(key, USER_CACHE_TTL, JSON.stringify(data));
    console.log(`✅ Cached user ${user.id}`);
  } catch (error) {
    console.error("Redis set error:", error);
  }
}

export async function invalidateUserCache(userId: string): Promise<void> {
  if (!redis) return;
  try {
    const keys = [
      `user:${userId}`,
      RedisKeys.userPrefs(userId),
      `user-stats:${userId}`,
      `interviews:${userId}`,
      `resumes-list:${userId}`,
      `transcripts-list:${userId}`,
      `profile-complete:${userId}`,
    ];
    await Promise.all(keys.map((k) => redis!.del(k)));
    console.log(`✅ Invalidated all caches for user ${userId}`);
  } catch (error) {
    console.error("Redis delete error:", error);
  }
}

// ─── Timestamp helper ─────────────────────────────────────────────────────────

function convertTimestampToISO(
  timestamp: TimestampLike | Date | string | null | undefined
): string {
  if (!timestamp) return new Date().toISOString();
  if (typeof timestamp === "object" && "toDate" in timestamp && typeof timestamp.toDate === "function")
    return timestamp.toDate().toISOString();
  if (typeof timestamp === "object" && "_seconds" in timestamp && timestamp._seconds !== undefined)
    return new Date(timestamp._seconds * 1000 + (timestamp._nanoseconds || 0) / 1_000_000).toISOString();
  if (timestamp instanceof Date) return timestamp.toISOString();
  if (typeof timestamp === "string") return new Date(timestamp).toISOString();
  return new Date().toISOString();
}

// ─── Document validation ──────────────────────────────────────────────────────

async function validateAndFixUserDocument(firebaseUser: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
}): Promise<boolean> {
  try {
    const supabaseUserId = await toSupabaseUserId(firebaseUser.uid);
    console.log("🔍 Validating profile for UID:", supabaseUserId);

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("email, name")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (profileError) throw profileError;

    if (!profile) {
      console.log("⚠️ Profile does not exist, will create");
      return false;
    }

    if (profile.email !== firebaseUser.email) {
      console.error("❌ EMAIL MISMATCH DETECTED!");
      console.error("   Postgres:", profile.email);
      console.error("   Supabase Auth:", firebaseUser.email);
      console.log("🔧 Auto-correcting profile...");

      const { error } = await supabaseAdmin.from("profiles").update({
        email: firebaseUser.email || "",
        name: firebaseUser.displayName || profile.name || "User",
        updated_at: new Date().toISOString(),
      }).eq("user_id", supabaseUserId);
      if (error) throw error;

      console.log("✅ Profile corrected");
      await invalidateUserCache(firebaseUser.uid);
      return true;
    }

    // ── Auto-expire manually-granted student trials + migrate legacy "starter" ──
    // Manually-granted trials (e.g. the student .edu offer) have no Stripe
    // subscription behind them, so nothing else downgrades them when the
    // trial ends - do it here on sign-in. USAGE_LIMITS[plan] is read fresh
    // at request time everywhere else now, so there's no snapshot to sync.
    const { data: sub, error: subError } = await supabaseAdmin
      .from("subscriptions")
      .select("plan, status, trial_ends_at")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (subError) throw subError;

    if (sub?.status === "trialing" && sub.trial_ends_at && new Date(sub.trial_ends_at).getTime() < Date.now()) {
      console.log("🔧 Student trial expired, downgrading to free");
      const { error } = await supabaseAdmin.from("subscriptions").update({
        plan: "free",
        status: "expired",
        updated_at: new Date().toISOString(),
      }).eq("user_id", supabaseUserId);
      if (error) throw error;
      await invalidateUserCache(firebaseUser.uid);
    } else if (sub?.plan === "starter") {
      console.log("🔧 Migrating legacy plan: starter → free");
      const { error } = await supabaseAdmin.from("subscriptions").update({
        plan: "free",
        updated_at: new Date().toISOString(),
      }).eq("user_id", supabaseUserId);
      if (error) throw error;
      await invalidateUserCache(firebaseUser.uid);
    }

    console.log("✅ Profile is valid");
    return true;
  } catch (error) {
    console.error("❌ Error validating profile:", error);
    return false;
  }
}

// ─── Sign Up (email/password) ─────────────────────────────────────────────────

export async function signUp(params: SignUpParams) {
  const { name, email, password, fingerprint, acceptedTerms } = params;
  // Re-checked here: a server action can be called with anything.
  const signupNext = safeRedirect(params.next);

  if (acceptedTerms !== true) {
    return {
      success: false,
      message: "Please agree to the Terms of Service and Privacy Policy to create an account.",
    };
  }

  try {
    // ── Free-account farming guard ──────────────────────────────────────────
    // Checked before Supabase creates anything, so a blocked attempt leaves no
    // orphaned auth user behind. Quota is consumed only after the account
    // actually exists (recordSignup below) - an abandoned or failed attempt
    // must not lock the visitor out for 30 days.
    const headerList = await headers();
    const signupIp =
      headerList.get("x-forwarded-for")?.split(",")[0].trim()
      ?? headerList.get("x-real-ip")
      ?? null;

    const guard = await checkSignupAllowed(signupIp, fingerprint ?? null);
    if (!guard.allowed) {
      console.log(
        `🚫 Signup blocked=${guard.blockedBy} email=${email} ip=${signupIp ?? "unknown"}`,
      );
      return { success: false, message: SIGNUP_BLOCKED_MESSAGE };
    }

    // ── Already a verified student address somewhere else? ──────────────────
    // The perk has always attached to the signed-in account, so nobody could
    // get it without an account first. What was missing was the reverse: a
    // university address could be verified on a personal account and then
    // reused as the LOGIN for a second one, which is two free allowances for
    // one person. Exact-match on a redeemed address, so there is nothing
    // heuristic about it.
    const eduOwner = await findAccountHoldingEduAddress(email);
    if (eduOwner) {
      console.log(`🚫 Signup blocked=claimed_edu email=${email} owner=${eduOwner}`);
      return { success: false, message: CLAIMED_EDU_SIGNUP_MESSAGE };
    }

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: signupNext && signupNext !== "/" ? { name, signup_next: signupNext } : { name } },
    });

    if (error) {
      if (error.message.toLowerCase().includes("already registered") || error.code === "user_already_exists")
        return { success: false, message: "This email is already in use" };
      return { success: false, message: error.message || "Failed to create account. Please try again." };
    }
    if (!data.user) return { success: false, message: "Failed to create account. Please try again." };

    // Brand-new signup: the Supabase uuid is the real, authoritative id -
    // no legacy mapping needed.
    const userId = data.user.id;

    // Atomic: profile + subscription (defaults to plan:'free', status:
    // 'active') in one transaction. usage_counters rows are created lazily
    // on first use.
    const { error: createError } = await supabaseAdmin.rpc("create_user_account", {
      p_user_id: userId,
      p_name: name,
      p_email: email,
      p_provider: "email",
    });
    if (createError) throw createError;

    // Consume the IP/device quota now that the account genuinely exists.
    await recordSignup(signupIp, fingerprint ?? null);

    await markPhoneVerificationRequired(userId);

    // Operator heads-up. Awaited rather than fired and forgotten because
    // serverless freezes the process the moment the response returns, which
    // would drop the send. It never throws, so it cannot fail the signup.
    // Detection, not prevention: flags when this looks like another account
    // for someone who already has one. Runs before the alert so the operator
    // email and the review queue agree.
    await checkSignupCluster(userId, name, email);

    await sendNewSignupAlert({
      userId,
      email,
      name,
      provider: "email",
      signupIp,
      hasFingerprint: Boolean(fingerprint),
    });

    console.log(
      `✅ New user created - UID: ${userId} | Email: ${email} | Plan: free`,
      `| Limits: resumes=${USAGE_LIMITS.free.resumes} coverLetters=${USAGE_LIMITS.free.coverLetters}`,
      `studyPlans=${USAGE_LIMITS.free.studyPlans} interviews=${USAGE_LIMITS.free.interviews}`
    );

    return {
      success: true,
      message: data.session ? "Account created successfully." : "Account created - check your email to confirm.",
    };
  } catch (error) {
    console.error("Error creating user:", error);
    return { success: false, message: "Failed to create account. Please try again." };
  }
}

// ─── OAuth user provisioning (called from app/auth/callback/route.ts) ────────

export async function ensureOAuthUserDocument(
  userId: string,
  email: string,
  name: string | null,
  provider: string
): Promise<{ blocked: boolean }> {
  try {
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("profiles")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (fetchError) throw fetchError;

    if (existing) {
      await validateAndFixUserDocument({ uid: userId, email, displayName: name });
      await invalidateUserCache(userId);
      return { blocked: false };
    }

    // ── Free-account farming guard, OAuth path ──────────────────────────────
    // Without this, the guard in signUp() is trivially bypassed: block on
    // email, sign up with Google instead, repeat. OAuth signups were also
    // invisible to the counters, so they didn't even consume quota.
    //
    // Only the IP signal is available here. The device fingerprint is
    // collected client-side, and this runs in a server-side redirect from the
    // provider with no client JS in the loop.
    const headerList = await headers();
    const signupIp =
      headerList.get("x-forwarded-for")?.split(",")[0].trim()
      ?? headerList.get("x-real-ip")
      ?? null;

    // Same claimed-address rule as the email path. Checked before the guard
    // because it is the more specific reason, and the user should be told
    // "you already have an account" rather than a generic rate-limit message.
    const eduOwner = await findAccountHoldingEduAddress(email, userId);
    if (eduOwner) {
      console.log(`🚫 OAuth signup blocked=claimed_edu email=${email} owner=${eduOwner}`);
      await supabaseAdmin.auth.admin.deleteUser(userId);
      return { blocked: true };
    }

    const guard = await checkSignupAllowed(signupIp, null);
    if (!guard.allowed) {
      // exchangeCodeForSession has already created the auth user, so rejecting
      // means removing it - otherwise the account exists with no profile or
      // subscription row and every authed read fails for them.
      //
      // Only reachable on the create branch: a pre-existing account returned
      // above and is never touched by this.
      console.log(`🚫 OAuth signup blocked=${guard.blockedBy} email=${email} ip=${signupIp ?? "unknown"}`);
      await supabaseAdmin.auth.admin.deleteUser(userId);
      return { blocked: true };
    }

    const { error: createError } = await supabaseAdmin.rpc("create_user_account", {
      p_user_id: userId,
      p_name: name || `${provider.charAt(0).toUpperCase() + provider.slice(1)} User`,
      p_email: email,
      p_provider: provider,
    });
    if (createError) throw createError;

    console.log(`✅ OAuth user created - UID: ${userId} | Provider: ${provider}`);

    // OAuth addresses arrive already verified, so there's no confirmation step
    // to wait for - this is the equivalent moment to app/auth/confirm/route.ts.
    // Only reached on the create branch above, so returning users don't get it.
    await sendWelcomeEmail({ userId, email, name });

    await recordSignup(signupIp, null);

    // OAuth accounts are gated too: a verified Google address proves an email
    // is real, not that the person behind it hasn't already got five accounts.
    await markPhoneVerificationRequired(userId);

    // Only on the create branch, so a returning user signing in with Google
    // does not generate a "new signup" every time.
    await checkSignupCluster(userId, name, email);

    await sendNewSignupAlert({
      userId,
      email,
      name,
      provider,
      signupIp,
      // OAuth is a server-side redirect from the provider, so there is no
      // client to collect a fingerprint from - see the note in the guard above.
      hasFingerprint: false,
    });

    return { blocked: false };
  } catch (error) {
    console.error("Error ensuring OAuth user document:", error);
    // Fail open, matching the guard's stance everywhere else: an error in
    // provisioning must not be reported to the caller as "blocked", which
    // would bounce a legitimate user off a working account.
    return { blocked: false };
  }
}

// ─── Sign In (email/password) ─────────────────────────────────────────────────

export async function signIn(params: SignInParams) {
  const { email, password } = params;

  // No address in the logs: a log line is not where personal data belongs.
  console.log("🔐 Sign in attempt");

  try {
    const supabase = await createServerSupabaseClient();
    let result = await supabase.auth.signInWithPassword({ email, password });

    if (result.error) {
      // Bridge for Firebase-migrated users: they have no usable Supabase
      // password yet. Verify against their legacy scrypt hash and, on
      // success, a real Supabase password gets set - then retry once.
      const { data: mapRow } = await supabaseAdmin
        .from("legacy_user_id_map")
        .select("user_id")
        .eq("email", email)
        .maybeSingle();

      if (mapRow?.user_id) {
        const migrated = await tryMigrateLegacyPassword(mapRow.user_id as string, password);
        if (migrated) result = await supabase.auth.signInWithPassword({ email, password });
      }
    }

    const { data, error } = result;
    if (error || !data.user) {
      console.error("❌ Sign in failed:", error?.message);
      // Recorded with a hash of the address (account_events), so repeated
      // failures against one account can be spotted without storing who.
      const { data: known } = await supabaseAdmin.from("profiles").select("user_id").eq("email", email.trim().toLowerCase()).maybeSingle();
      await recordAccountEvent({ type: "login_failed", userId: (known?.user_id as string | undefined) ?? null, email, detail: { reason: error?.message?.slice(0, 120) ?? "no user" } });
      return { success: false, message: "Invalid email or password." };
    }

    const userId = await resolveDataUserId(data.user.id);
    console.log("✅ Signed in as:", userId);

    await invalidateUserCache(userId);

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("user_id")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile) {
      console.error("❌ No profile row for:", userId);
      return { success: false, message: "Account setup incomplete. Please contact support." };
    }

    // Validate existing profile (email match, trial expiry, legacy plan migration)
    await validateAndFixUserDocument({ uid: userId, email: data.user.email ?? email, displayName: null });

    await invalidateUserCache(userId);
    console.log("✅ Sign in successful for:", email);
    return { success: true, message: "Successfully signed in." };
  } catch (error) {
    console.error("❌ Error during sign in:", error);
    return { success: false, message: "Failed to log into account. Please try again." };
  }
}

// ─── Sign Out ─────────────────────────────────────────────────────────────────

export async function signOut() {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const userId = await resolveDataUserId(user.id);
      await invalidateUserCache(userId);
    }
    await supabase.auth.signOut();
  } catch (error) {
    console.error("Error during sign out:", error);
  }
}

// ─── Get Current User ─────────────────────────────────────────────────────────

export async function getCurrentUser(): Promise<User | null> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user: supabaseUser } } = await supabase.auth.getUser();
    if (!supabaseUser) return null;

    const userId = await resolveDataUserId(supabaseUser.id);

    // Check cache first
    const cached = await getCachedUser(userId);
    if (cached) return cached;

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("*")
      .eq("user_id", supabaseUser.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile) return null;

    // ⭐ CRITICAL: verify email matches the Supabase Auth account
    if (profile.email !== supabaseUser.email) {
      console.error("❌ EMAIL MISMATCH in getCurrentUser!");
      console.error("   Postgres:", profile.email);
      console.error("   Supabase Auth:", supabaseUser.email);
      await validateAndFixUserDocument({ uid: userId, email: supabaseUser.email ?? null, displayName: null });
      return getCurrentUser();
    }

    const { data: sub } = await supabaseAdmin
      .from("subscriptions")
      .select("*")
      .eq("user_id", supabaseUser.id)
      .maybeSingle();

    // Both rows are select("*"), so the anchor fields are already present.
    const { periodStart } = computeUsagePeriod(
      pickAnchor(sub?.subscription_started_at, sub?.current_period_start, profile.created_at),
    );
    const { data: usageRow } = await supabaseAdmin
      .from("usage_counters")
      .select("*")
      .eq("user_id", supabaseUser.id)
      .eq("period_start", periodStart)
      .maybeSingle();

    // Resolve plan and limits dynamically from usage-limits.ts. Admin
    // accounts always resolve to unlimited, regardless of subscriptions.plan
    // - mirrors the override in lib/ai/usage-guard.ts.
    const rawPlan  = sub?.plan || "free";
    const planKey  = profile.is_admin === true ? "admin" : normalisePlan(rawPlan);
    const limits   = USAGE_LIMITS[planKey];
    const ivLimit  = limits.interviews === -1 ? 999999 : limits.interviews;

    // Never throws; false while the affiliate tables do not exist.
    const isCreator = !!(await creatorForUser(supabaseUser.id, supabaseUser.email ?? null));

    const serializedUser: User = {
      id:        userId,
      name:      profile.name  || "",
      email:     profile.email || "",
      provider:  profile.provider || "email",
      isAdmin:   profile.is_admin === true,
      isCreator,
      createdAt: convertTimestampToISO(profile.created_at),
      updatedAt: convertTimestampToISO(profile.updated_at),
      lastLogin: profile.last_login ? convertTimestampToISO(profile.last_login) : undefined,
      subscription: sub
        ? {
            plan:   planKey,
            status: sub.status || "active",
            interviewsUsed:       usageRow?.interviews_used || 0,
            interviewsLimit:      ivLimit,
            createdAt:            convertTimestampToISO(sub.created_at),
            updatedAt:            convertTimestampToISO(sub.updated_at),
            trialEndsAt:          sub.trial_ends_at        ? convertTimestampToISO(sub.trial_ends_at)        : null,
            subscriptionEndsAt:   sub.subscription_ends_at ? convertTimestampToISO(sub.subscription_ends_at) : null,
            stripeCustomerId:     sub.stripe_customer_id     || null,
            stripeSubscriptionId: sub.stripe_subscription_id || null,
            currentPeriodStart:   sub.current_period_start ? convertTimestampToISO(sub.current_period_start) : null,
            currentPeriodEnd:     sub.current_period_end   ? convertTimestampToISO(sub.current_period_end)   : null,
            canceledAt:           sub.canceled_at    ? convertTimestampToISO(sub.canceled_at)    : null,
            lastPaymentAt:        sub.last_payment_at ? convertTimestampToISO(sub.last_payment_at) : null,
            studentVerified:      sub.student_verified  || false,
            studentEduEmail:      sub.student_edu_email || null,
            studentVerifiedAt:    sub.student_verified_at || null,
          }
        : undefined,
      usage: {
        coverLettersUsed:          usageRow?.cover_letters_used          || 0,
        resumesUsed:               usageRow?.resumes_used                || 0,
        studyPlansUsed:            usageRow?.study_plans_used            || 0,
        interviewsUsed:            usageRow?.interviews_used             || 0,
        interviewDebriefsUsed:     usageRow?.interview_debriefs_used     || 0,
        linkedinOptimisationsUsed: usageRow?.linkedin_optimisations_used || 0,
        coldOutreachUsed:          usageRow?.cold_outreach_used          || 0,
        findContactsUsed:          usageRow?.find_contacts_used          || 0,
        jobTrackerUsed:            usageRow?.job_tracker_used            || 0,
        lastReset:                 periodStart,
        lastUpdated:               usageRow?.updated_at ? convertTimestampToISO(usageRow.updated_at) : undefined,
      },
    };

    await cacheUser(serializedUser);
    return serializedUser;
  } catch (error) {
    console.log("Error verifying session:", error);
    return null;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export async function isAuthenticated() {
  const user = await getCurrentUser();
  return !!user;
}

