// app/api/webhooks/stripe/route.ts
import { sendOpsAlert } from "@/lib/email/ops-alert";
import Stripe from "stripe";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/supabase/admin";
import { toSupabaseUserId } from "@/lib/auth/verify-request";
import { invalidateUserCache } from "@/lib/actions/auth.action";
import { recordCancellation, recordReactivation } from "@/lib/subscription/reactivation";
import { recordCouponStudentPerk } from "@/lib/subscription/student-coupon";
import { planFromPriceId, warnUnknownPrice } from "@/lib/config/stripe-prices";
import { grantPack } from "@/lib/packs/grant";
import { ensureGroup } from "@/lib/packs/groups";
import { claimEvent, confirmEvent, releaseEvent } from "@/lib/stripe/event-ledger";
import { periodOf, subscriptionIdOfInvoice } from "@/lib/stripe/compat";
import {
  sendInvoiceEmail, sendReceiptEmail, sendPackReceiptEmail, sendRefundEmail,
  sendTrialEndingEmail, sendRenewalReminderEmail, sendPaymentFailedEmail,
  sendActionRequiredEmail, userForCustomer, sendDisputeAlert,
} from "@/lib/email/billing";
import { PACKS, type PackKey } from "@/lib/config/packs";
import { recordInvoiceCommission, adjustCommissionForRefund, voidCommissionForDispute } from "@/lib/affiliates/commissions";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: "2025-07-30.basil",
});

const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET!;

// ─── Student coupon IDs ───────────────────────────────────────────────────────
// Add every student coupon ID you create in Stripe here.
// Find them at: dashboard.stripe.com → Billing → Coupons
//
// This is an allowlist, so the creator coupon (CREATOR10, 10% off the first
// month, see lib/affiliates/referral.ts) is never a student coupon. Never add
// it here: that would mark every creator-code subscriber student_verified and
// run them through recordCouponStudentPerk. isStudentCoupon also refuses any
// coupon whose metadata says kind=creator, in case one is added by mistake.
const STUDENT_COUPON_IDS = new Set([
  "Ll6U1Tw4", // Student - 1 month free
]);
const CREATOR_COUPON_ID = "CREATOR10";

function isStudentCoupon(subscription: SubscriptionWithPeriods): { student: boolean; couponId: string | null } {
  const coupon = getFirstDiscount(subscription)?.coupon;
  const couponId = coupon?.id ?? null;
  if (!couponId || couponId === CREATOR_COUPON_ID || coupon?.metadata?.kind === "creator") return { student: false, couponId };
  return { student: STUDENT_COUPON_IDS.has(couponId), couponId };
}

interface SubscriptionWithPeriods extends Stripe.Subscription {
  current_period_start: number;
  current_period_end: number;
}

interface InvoiceWithSubscription extends Stripe.Invoice {
  subscription: string | Stripe.Subscription;
}

// Stripe >=2022-11-15 uses `discounts` (array) instead of `discount` (object).
// Safely extracts the first applied Stripe.Discount from a subscription.
function getFirstDiscount(subscription: SubscriptionWithPeriods): Stripe.Discount | null {
  const discounts = subscription.discounts;
  if (!Array.isArray(discounts) || discounts.length === 0) return null;
  const first = discounts[0];
  if (typeof first === "string") return null; // not expanded
  if ("deleted" in first) return null;        // DeletedDiscount
  return first as Stripe.Discount;
}

// userId may live on the subscription metadata (normal flow) OR on the coupon
// metadata (student discount applied manually in the Stripe dashboard).
function getUserId(subscription: SubscriptionWithPeriods): string | null {
  if (subscription.metadata?.userId) return subscription.metadata.userId;
  const discount = getFirstDiscount(subscription);
  const couponUserId = discount?.coupon?.metadata?.userId;
  if (couponUserId) {
    console.log("ℹ️ userId resolved from coupon metadata:", couponUserId);
    return couponUserId;
  }
  return null;
}

function safeTimestampToISO(timestamp: number | null | undefined): string | null {
  if (!timestamp || timestamp <= 0) return null;
  try {
    const date = new Date(timestamp * 1000);
    if (isNaN(date.getTime())) {
      console.warn(`⚠️ Invalid timestamp: ${timestamp}`);
      return null;
    }
    return date.toISOString();
  } catch (error) {
    console.warn(`⚠️ Error converting timestamp ${timestamp} to ISO:`, error);
    return null;
  }
}

function getPlanFromPriceId(priceId: string): "free" | "pro" | "premium" {
  // Single source of truth: lib/config/stripe-prices.ts. This used to be a
  // local copy that defaulted unknown prices to "free", while
  // subscription/activate kept a different copy defaulting to "pro" - so the
  // same unmapped price produced opposite outcomes depending on which path
  // ran. Both now read the same catalog and state their fallback explicitly.
  const plan = planFromPriceId(priceId);
  if (!plan) {
    // "free" is the right fallback HERE specifically: this runs on webhook
    // events that set a subscriber's plan, and granting a paid tier off an
    // unrecognised price would hand out access nobody paid for. Under-granting
    // is recoverable by support; over-granting is revenue quietly leaking.
    warnUnknownPrice(priceId, "stripe webhook handler", "free");
    return "free";
  }
  console.log(`✅ Mapped price ID ${priceId} to plan: ${plan}`);
  return plan;
}

export async function POST(request: NextRequest) {
  const body = await request.text();
  const sig  = request.headers.get("stripe-signature")!;

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, sig, endpointSecret);
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // Identifiers only. This used to dump the entire event object, which for
  // customer and subscription events means names, emails, addresses and card
  // metadata landing in the platform log on every single webhook.
  const obj = event.data.object as { id?: string; customer?: unknown; status?: string };
  console.log(
    `🎉 Webhook ${event.type} | id=${obj.id ?? "n/a"}` +
    ` customer=${typeof obj.customer === "string" ? obj.customer : "n/a"}` +
    ` status=${obj.status ?? "n/a"}`,
  );

  // ── Exactly-once ────────────────────────────────────────────────────────
  //
  // Claimed BEFORE the switch and confirmed after. Pack grants were already
  // safe, because credit_packs has a unique index on the payment intent, but
  // the five subscription handlers had nothing: they rely on being written
  // idempotently, which holds for a redelivery and not for two deliveries
  // racing each other.
  //
  // "unavailable" means the ledger could not be reached, and the event is
  // processed anyway. See lib/stripe/event-ledger.ts - a bookkeeping table
  // being down must not stop a real subscription change from being applied.
  const claim = await claimEvent(event.id, event.type);
  if (claim === "duplicate") {
    console.log(`↩️ Duplicate webhook ${event.type} (${event.id}) - already handled`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      case "customer.subscription.created":
        await handleSubscriptionCreated(event.data.object as SubscriptionWithPeriods);
        break;
      case "customer.subscription.updated":
        await handleSubscriptionUpdated(event.data.object as SubscriptionWithPeriods);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event.data.object as SubscriptionWithPeriods);
        break;
      case "invoice.payment_succeeded":
        await handlePaymentSucceeded(event.data.object as InvoiceWithSubscription);
        break;
      case "invoice.payment_failed":
        await handlePaymentFailed(event.data.object as InvoiceWithSubscription);
        break;
      // Our own branded invoice email, for subscriptions with auto pay off.
      // Replaces Stripe's "send finalized invoices" email.
      case "invoice.finalized":
        await handleInvoiceFinalized(event.data.object as Stripe.Invoice);
        break;
      // The rest of the customer emails Stripe used to send, now ours.
      case "invoice.payment_action_required":
        await handleActionRequired(event.data.object as Stripe.Invoice);
        break;
      case "invoice.upcoming":
        await handleInvoiceUpcoming(event.data.object as Stripe.Invoice);
        break;
      case "customer.subscription.trial_will_end":
        await handleTrialWillEnd(event.data.object as SubscriptionWithPeriods);
        break;
      case "charge.refunded":
        await handleChargeRefunded(event.data.object as Stripe.Charge);
        break;
      // Not in the default event list: add charge.dispute.updated and
      // charge.dispute.closed to the Stripe webhook to keep statuses current.
      case "charge.dispute.updated":
      case "charge.dispute.closed":
        await handleDisputeChanged(event.data.object as Stripe.Dispute);
        break;
      case "charge.dispute.created":
        await handleDisputeCreated(event.data.object as Stripe.Dispute);
        break;
      // One-time credit packs. Both events carry the same session shape; the
      // async variant fires for payment methods that settle after the redirect
      // rather than during it, where completed arrives unpaid.
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await handleCheckoutSessionCompleted(event.data.object as Stripe.Checkout.Session);
        break;
      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    if (claim === "claimed") await confirmEvent(event.id);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Webhook handler error:", error);

    // Give the claim back so Stripe's retry is not treated as a duplicate and
    // skipped. Without this a transient failure mid-handler would be recorded
    // as accepted and the event lost for good.
    if (claim === "claimed") await releaseEvent(event.id);

    return NextResponse.json({ error: "Webhook handler failed" }, { status: 500 });
  }
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

/**
 * Credit pack purchased. The only path that grants pack credits.
 *
 * Unlike the subscription handlers, this one does NOT call invalidateUserCache.
 * Those keys cover profile, interviews and resume lists; pack balances are read
 * live through pack_credit_balance() every time a quota check runs out of
 * monthly allowance, so there is nothing cached to bust.
 */
async function handleCheckoutSessionCompleted(session: Stripe.Checkout.Session) {
  // Subscriptions in this app are created through the PaymentIntent flow, not
  // Checkout, so a subscription-mode session here is something else entirely.
  if (session.mode !== "payment") {
    console.log(`ℹ️ Ignoring ${session.mode} checkout session ${session.id}`);
    return;
  }

  // "completed" fires when the customer finishes the flow, which for delayed
  // payment methods is before the money arrives. Granting on unpaid would hand
  // out credits for a payment that can still fail.
  if (session.payment_status !== "paid") {
    console.log(
      `⏳ Checkout ${session.id} not paid yet (${session.payment_status}) - waiting for async success`,
    );
    return;
  }

  const packKey = session.metadata?.packKey;
  const metadataUserId = session.metadata?.userId;

  if (!packKey || !metadataUserId) {
    console.error(`❌ Checkout ${session.id} has no packKey/userId metadata - cannot grant`);
    return;
  }

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;

  if (!paymentIntentId) {
    // grantPack refuses without this anyway; failing here says why in the log.
    console.error(`❌ Checkout ${session.id} has no payment_intent - cannot dedupe, not granting`);
    return;
  }

  // The purchase route writes the Supabase UUID into metadata, but the
  // subscription flow's metadata can hold a legacy Firebase uid. Converting
  // unconditionally matches every other handler in this file and is a no-op
  // for a value that is already a UUID.
  const supabaseUserId = await toSupabaseUserId(metadataUserId);
  if (!supabaseUserId) {
    console.error(`❌ Could not resolve user ${metadataUserId} for checkout ${session.id}`);
    return;
  }

  // amount_total is what was actually captured, including any discount.
  const amountCents = session.amount_total ?? 0;

  const outcome = await grantPack({
    supabaseUserId,
    packKey,
    stripePaymentIntentId: paymentIntentId,
    amountCents,
  });

  // A group pack's invite link. On a redelivery too, in case the first
  // attempt granted the credits but failed here. Never blocks the grant: the
  // Settings panel makes a missing group on first load.
  if (outcome.packId && (outcome.status === "granted" || outcome.status === "duplicate")) {
    await ensureGroup(supabaseUserId, outcome.packId, packKey).catch(err => console.error(`⚠️ group for pack ${outcome.packId}:`, err));
  }

  switch (outcome.status) {
    case "granted":
      console.log(`🎟️ Granted pack [${packKey}] to ${supabaseUserId} as ${outcome.packId}`);
      // Our own receipt, replacing Stripe's Checkout receipt. Never throws.
      await sendPackReceiptEmail(supabaseUserId, {
        packName: PACKS[packKey as PackKey]?.name ?? "Credit pack",
        amountCents,
        currency: session.currency ?? "usd",
        paidAt: session.created,
        reference: session.id.slice(-10).toUpperCase(),
        taxCents: session.total_details?.amount_tax ?? 0,
      });
      break;
    case "duplicate":
      // Stripe redelivered an event it had already delivered. Expected.
      console.log(`↩️ Pack for ${paymentIntentId} already granted - ignoring redelivery`);
      break;
    case "rejected":
      // Money was taken and no credits exist. Retrying will not change the
      // outcome, so this needs a human rather than a 500.
      console.error(
        `🚨 PAID BUT NOT GRANTED [${packKey}] user=${supabaseUserId} pi=${paymentIntentId}: ${outcome.reason}`,
      );
      break;
  }
}

// A subscription only carries a plan once it is paid for (or on a trial).
// "incomplete" is a checkout whose first payment has not gone through: copying
// its plan onto the account would hand out the plan for a declined card.
const GRANTING_STATUSES = new Set(["active", "trialing", "past_due"]);

async function handleSubscriptionCreated(subscription: SubscriptionWithPeriods) {
  console.log("🆕 Subscription created:", subscription.id);

  const userId = getUserId(subscription);
  if (!userId) {
    console.error("❌ No userId in subscription metadata or coupon metadata");
    return;
  }
  if (!GRANTING_STATUSES.has(subscription.status)) {
    // Recorded by customer.subscription.updated once the payment succeeds.
    console.log(`⏳ Subscription ${subscription.id} is ${subscription.status}; nothing granted yet`);
    return;
  }

  const plan = getPlanFromPriceId(subscription.items.data[0].price.id);

  try {
    const supabaseUserId = await toSupabaseUserId(userId);
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("subscriptions")
      .select("user_id")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing) {
      console.error("❌ Subscription row does not exist:", userId);
      return;
    }

    const currentPeriodStart = safeTimestampToISO(periodOf(subscription).start);
    const currentPeriodEnd   = safeTimestampToISO(periodOf(subscription).end);

    // Check if a student coupon was applied at creation time
    const { student: studentVerified, couponId: appliedCouponId } = isStudentCoupon(subscription);
    console.log(`🎓 studentVerified at creation: ${studentVerified} (coupon: ${appliedCouponId})`);

    // subscription_started_at is written HERE and only here (plus the student
    // activate-perk path). It must never be advanced on renewal: it anchors
    // the rolling quota window in lib/usage/period.ts, and re-anchoring is
    // what handed subscribers a bonus zero-usage allowance on the last day of
    // every 31-day billing month. See 0032 for the full account.
    //
    // Stripe's own start_date is preferred over current_period_start: on a
    // plan change Stripe can create a new subscription object whose first
    // period starts today, while start_date still reflects when the customer
    // relationship actually began.
    const subscriptionStartedAt =
      safeTimestampToISO((subscription as unknown as { start_date?: number }).start_date)
      ?? currentPeriodStart;

    const { error: updateError } = await supabaseAdmin.from("subscriptions").update({
      stripe_subscription_id: subscription.id,
      status: subscription.status,
      plan,
      student_verified: studentVerified,
      current_period_start: currentPeriodStart,
      ...(subscriptionStartedAt ? { subscription_started_at: subscriptionStartedAt } : {}),
      current_period_end: currentPeriodEnd,
      subscription_ends_at: currentPeriodEnd,
      updated_at: new Date().toISOString(),
    }).eq("user_id", supabaseUserId);
    if (updateError) throw updateError;

    // A coupon grant bypasses every control on the .edu flow, so put it
    // through the verification ledger and flag it if nothing backs it up.
    // Deliberately after the subscription write: Stripe has already accepted
    // this subscription, and our records must match it either way.
    if (studentVerified && appliedCouponId) {
      await recordCouponStudentPerk({
        supabaseUserId,
        couponId: appliedCouponId,
        stripeSubscriptionId: subscription.id,
      });
    }

    // Catches resubscribes that never touch /api/subscription/activate, e.g.
    // a new subscription started from the Stripe billing portal.
    await recordReactivation(supabaseUserId);

    await invalidateUserCache(userId);

    console.log(`✅ Subscription created | plan: ${plan} | studentVerified: ${studentVerified}`);
  } catch (error) {
    console.error("❌ Failed to update user subscription:", error);
  }
}

async function handleSubscriptionUpdated(subscription: SubscriptionWithPeriods) {
  console.log("🔄 Subscription updated:", subscription.id);

  const userId = getUserId(subscription);
  if (!userId) {
    console.error("❌ No userId in subscription metadata or coupon metadata");
    return;
  }

  const plan = getPlanFromPriceId(subscription.items.data[0].price.id);

  try {
    const supabaseUserId = await toSupabaseUserId(userId);
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("subscriptions")
      .select("student_verified, stripe_subscription_id")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing) {
      console.error("❌ Subscription row does not exist:", userId);
      return;
    }

    // Not paid for: it may only change the account if it is the account's
    // current subscription, and then it takes the plan away rather than
    // granting it. An old subscription, or another checkout, is ignored.
    const grants = GRANTING_STATUSES.has(subscription.status);
    const isCurrent = existing.stripe_subscription_id === subscription.id;
    if (!grants && !isCurrent) {
      console.log(`⏭️ Ignoring ${subscription.status} subscription ${subscription.id}; not the account's current one`);
      return;
    }

    const currentPeriodEnd = safeTimestampToISO(periodOf(subscription).end);

    // Preserve existing studentVerified OR set true if a student coupon is now applied.
    // This means once verified, it's never accidentally wiped on a plan change.
    const alreadyVerified = existing.student_verified === true;
    const { student: isStudent, couponId: appliedCouponId } = isStudentCoupon(subscription);
    const studentVerified = alreadyVerified || isStudent;

    console.log(
      `🎓 studentVerified: ${studentVerified}` +
      ` (existing: ${alreadyVerified}, coupon applied: ${appliedCouponId ?? "none"})`
    );

    // current_period_start was previously written ONLY on subscription.created.
    // It is the anchor for the rolling 30-day quota window (lib/usage/period.ts
    // pickAnchor) and for the refund window (lib/refund/eligibility.ts
    // isWithinRefundWindow), so leaving it frozen at the original signup date
    // meant a long-lived subscriber's quota window never advanced with billing.
    const currentPeriodStart = safeTimestampToISO(periodOf(subscription).start);

    const { error: updateError } = await supabaseAdmin.from("subscriptions").update({
      stripe_subscription_id: subscription.id,
      status: subscription.status,
      plan: grants ? plan : "free",
      student_verified: studentVerified,
      ...(currentPeriodStart ? { current_period_start: currentPeriodStart } : {}),
      current_period_end: currentPeriodEnd,
      subscription_ends_at: currentPeriodEnd,
      updated_at: new Date().toISOString(),
    }).eq("user_id", supabaseUserId);
    if (updateError) throw updateError;

    // Only when the coupon is newly applied on this update - alreadyVerified
    // accounts have a ledger row from whichever path granted them the perk,
    // and re-recording on every subscription.updated would churn it.
    if (isStudent && !alreadyVerified && appliedCouponId) {
      await recordCouponStudentPerk({
        supabaseUserId,
        couponId: appliedCouponId,
        stripeSubscriptionId: subscription.id,
      });
    }

    await invalidateUserCache(userId);

    console.log(`✅ Subscription updated | plan: ${plan} | studentVerified: ${studentVerified}`);
  } catch (error) {
    console.error("❌ Failed to update subscription:", error);
  }
}

async function handleSubscriptionDeleted(subscription: SubscriptionWithPeriods) {
  console.log("🗑️ Subscription deleted:", subscription.id);

  const userId = getUserId(subscription);
  if (!userId) {
    console.error("❌ No userId in subscription metadata or coupon metadata");
    return;
  }

  try {
    const supabaseUserId = await toSupabaseUserId(userId);
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("subscriptions")
      .select("user_id, stripe_subscription_id")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing) {
      console.error("❌ Subscription row does not exist:", userId);
      return;
    }
    // Checkout cancels abandoned checkouts and a trial being replaced. Those
    // deletions can arrive after the new plan is written, and must not
    // downgrade the customer who just paid.
    if (existing.stripe_subscription_id && existing.stripe_subscription_id !== subscription.id) {
      console.log(`⏭️ Deleted subscription ${subscription.id} is not the account's current one; plan unchanged`);
      return;
    }

    // Keep studentVerified on cancellation - they earned it.
    // If you want to clear it on cancel, set student_verified: false here instead.
    const { error: updateError } = await supabaseAdmin.from("subscriptions").update({
      status: "canceled",
      plan: "free",
      stripe_subscription_id: null,
      subscription_ends_at: null,
      canceled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("user_id", supabaseUserId);
    if (updateError) throw updateError;

    // Write-only cancellation history. Set here as well as in
    // app/api/billing (cancel at period end) because Stripe can cancel
    // without the app ever seeing the request - dunning failures, or a
    // cancellation made from the billing portal.
    await recordCancellation(supabaseUserId);

    // Cancellations the customer asked for were alerted when they asked
    // (app/api/billing) or when they took a refund. One Stripe made on its own,
    // because a payment could not be collected or was disputed, is news.
    const reason = subscription.cancellation_details?.reason;
    if (reason === "payment_failed" || reason === "payment_disputed") {
      await sendOpsAlert({
        kind: "Plan ended by Stripe", supabaseUserId,
        summary: reason === "payment_failed"
          ? "Stripe cancelled this subscription after its payment could not be collected. The account is now on Free."
          : "Stripe cancelled this subscription because a payment was disputed. The account is now on Free.",
        details: [["Subscription", subscription.id], ["Reason", reason.replace(/_/g, " ")]],
      });
    }

    await invalidateUserCache(userId);

    console.log("✅ Subscription canceled successfully");
  } catch (error) {
    console.error("❌ Failed to cancel subscription:", error);
  }
}

async function handlePaymentSucceeded(invoice: InvoiceWithSubscription) {
  console.log("💰 Payment succeeded for invoice:", invoice.id);

  // invoice.subscription no longer exists under the basil API; reading it
  // returned early here on every single event. See lib/stripe/compat.ts.
  const subscriptionId = subscriptionIdOfInvoice(invoice);
  if (!subscriptionId) return;

  const subscription = (await stripe.subscriptions.retrieve(
    subscriptionId
  )) as unknown as SubscriptionWithPeriods;

  const userId = getUserId(subscription);
  if (!userId) return;

  const plan = getPlanFromPriceId(subscription.items.data[0].price.id);

  try {
    const supabaseUserId = await toSupabaseUserId(userId);
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from("subscriptions")
      .select("student_verified")
      .eq("user_id", supabaseUserId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing) {
      console.error("❌ Subscription row does not exist:", userId);
      return;
    }

    const currentPeriodEnd = safeTimestampToISO(periodOf(subscription).end);

    // Preserve studentVerified on every renewal - never accidentally wipe it
    const studentVerified = existing.student_verified === true;

    // See the note in handleSubscriptionUpdated: this column anchors both the
    // rolling quota window and the refund window, and was never advanced on
    // renewal before.
    const currentPeriodStart = safeTimestampToISO(periodOf(subscription).start);

    const { error: updateError } = await supabaseAdmin.from("subscriptions").update({
      status: "active",
      plan,
      student_verified: studentVerified,
      ...(currentPeriodStart ? { current_period_start: currentPeriodStart } : {}),
      current_period_end: currentPeriodEnd,
      subscription_ends_at: currentPeriodEnd,
      last_payment_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("user_id", supabaseUserId);
    if (updateError) throw updateError;

    await invalidateUserCache(userId);

    // Our own receipt, replacing Stripe's. Never throws.
    await sendReceiptEmail(supabaseUserId, invoice);

    // Creator commission on a paid Pro/Premium invoice. Never throws.
    await recordInvoiceCommission(stripe, invoice, { supabaseUserId, plan, subscriptionId });

    console.log(`✅ Payment succeeded | plan: ${plan} | studentVerified: ${studentVerified}`);
  } catch (error) {
    console.error("❌ Failed to update user subscription after payment:", error);
  }
}

/** Our user for an invoice's subscription, via its metadata. */
async function userForInvoice(invoice: Stripe.Invoice): Promise<{ supabaseUserId: string; subscription: SubscriptionWithPeriods } | null> {
  const subscriptionId = subscriptionIdOfInvoice(invoice);
  if (!subscriptionId) return null;
  const subscription = (await stripe.subscriptions.retrieve(subscriptionId)) as unknown as SubscriptionWithPeriods;
  const userId = getUserId(subscription);
  if (!userId) return null;
  return { supabaseUserId: await toSupabaseUserId(userId), subscription };
}

async function handleActionRequired(invoice: Stripe.Invoice) {
  const who = await userForInvoice(invoice);
  if (who && invoice.id) await sendActionRequiredEmail(who.supabaseUserId, invoice);
}

async function handleInvoiceUpcoming(invoice: Stripe.Invoice) {
  const who = await userForInvoice(invoice);
  if (!who) return;
  // A trial converting is covered by the trial-ending email; one heads-up
  // about the same charge is enough.
  if (who.subscription.status === "trialing" || who.subscription.cancel_at_period_end) return;
  await sendRenewalReminderEmail(who.supabaseUserId, {
    renewsAt: invoice.next_payment_attempt ?? invoice.period_end ?? periodOf(who.subscription).end ?? 0,
    amountCents: invoice.amount_due,
    currency: invoice.currency,
    autoPay: who.subscription.collection_method === "charge_automatically",
  });
}

async function handleTrialWillEnd(subscription: SubscriptionWithPeriods) {
  const userId = getUserId(subscription);
  if (!userId || !subscription.trial_end || subscription.cancel_at_period_end) return;
  const price = subscription.items.data[0]?.price;
  await sendTrialEndingEmail(await toSupabaseUserId(userId), {
    trialEnd: subscription.trial_end,
    amountCents: price?.unit_amount ?? 0,
    currency: price?.currency ?? "usd",
    autoPay: subscription.collection_method === "charge_automatically",
  });
}

/**
 * Any refund, whether issued by the app (pack refunds, approved subscription
 * refunds) or by hand in the Stripe dashboard. Emails the amount of the newest
 * refund on the charge, not the running total.
 *
 * Packs are recognised by their payment intent, not charge metadata: Stripe
 * does not copy PaymentIntent metadata onto the charge. A pack refunded from
 * the dashboard also has its credits voided here; before, only the app's own
 * refund button did that, so a dashboard refund left the buyer both the money
 * and the credits.
 */
async function handleChargeRefunded(charge: Stripe.Charge) {
  // Creator commission on this charge: voided or reduced. Never throws.
  await adjustCommissionForRefund(charge);

  const piId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  const latest = (await stripe.refunds.list({ charge: charge.id, limit: 1 })).data[0];
  if (!latest || latest.status === "failed" || latest.status === "canceled") return;

  const { data: pack } = piId
    ? await supabaseAdmin.from("credit_packs").select("id, user_id, pack_key, refunded_at").eq("stripe_payment_intent_id", piId).maybeSingle()
    : { data: null };

  if (pack) {
    if (!pack.refunded_at) {
      await supabaseAdmin.from("credit_packs")
        .update({ refunded_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", pack.id)
        .is("refunded_at", null);
      console.log(`💸 Pack ${pack.id} refunded outside the app; credits voided`);
    }
    await sendRefundEmail(pack.user_id as string, {
      amountCents: latest.amount,
      currency: latest.currency,
      forWhat: PACKS[pack.pack_key as PackKey]?.name ?? "Credit pack",
      refundedAt: latest.created,
      full: charge.amount_refunded >= charge.amount,
    });
    return;
  }

  const customerId = typeof charge.customer === "string" ? charge.customer : charge.customer?.id;
  const supabaseUserId = latest.metadata?.userId ?? (await userForCustomer(customerId));
  if (!supabaseUserId) return;

  // A subscription refund made in the Stripe dashboard has no refund_requests
  // row, so the ERP never showed it. Refunds made in the app carry their
  // request id in metadata and already have one.
  if (!latest.metadata?.refundRequestId) {
    const { data: known } = await supabaseAdmin.from("refund_requests").select("id").eq("stripe_refund_id", latest.id).maybeSingle();
    if (!known) {
      const { error: insErr } = await supabaseAdmin.from("refund_requests").insert({
        user_id: supabaseUserId, kind: "stripe_dashboard", status: "refunded",
        stripe_customer_id: customerId ?? null, stripe_refund_id: latest.id,
        quoted_refund_cents: latest.amount, amount_paid_cents: charge.amount,
        user_reason: "Refunded in the Stripe dashboard", refunded_at: new Date(latest.created * 1000).toISOString(),
        decided_at: new Date(latest.created * 1000).toISOString(),
      });
      if (insErr) console.error("⚠️ could not record dashboard refund:", insErr.message);
    }
  }

  await sendRefundEmail(supabaseUserId, {
    amountCents: latest.amount,
    currency: latest.currency,
    forWhat: "Your Preciprocal subscription",
    refundedAt: latest.created,
    full: charge.amount_refunded >= charge.amount,
    // Refunds approved through the app end the plan (lib/refund/execute.ts).
    planEnded: latest.metadata?.kind === "subscription",
  });
}

/**
 * A chargeback. The money is already held by the bank, so a disputed pack's
 * credits are voided now rather than left spendable, and the admin inbox is
 * alerted because the dispute has a response deadline. Subscriptions are left
 * to Stripe's dispute setting (leave the subscription past due).
 */
async function handleDisputeCreated(dispute: Stripe.Dispute) {
  // Creator commission on the disputed charge is voided. Never throws.
  await voidCommissionForDispute(dispute);

  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id;
  const piId = typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id;
  const { data: pack } = piId
    ? await supabaseAdmin.from("credit_packs").select("id, user_id, pack_key, refunded_at").eq("stripe_payment_intent_id", piId).maybeSingle()
    : { data: null };
  if (pack && !pack.refunded_at) {
    await supabaseAdmin.from("credit_packs")
      .update({ refunded_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", pack.id)
      .is("refunded_at", null);
    console.log(`⚠️ Pack ${pack.id} disputed; credits voided`);
  }
  const charge = await stripe.charges.retrieve(chargeId);
  // Automatic renewal charges usually carry no billing email, so fall back to
  // the Stripe customer, then to our own profile.
  let customerEmail = charge.billing_details?.email ?? charge.receipt_email ?? null;
  const customerId = typeof charge.customer === "string" ? charge.customer : charge.customer?.id;
  if (!customerEmail && customerId) {
    const cust = await stripe.customers.retrieve(customerId).catch(() => null);
    if (cust && !("deleted" in cust && cust.deleted)) customerEmail = (cust as Stripe.Customer).email ?? null;
  }
  if (!customerEmail) {
    const ownerId = (pack as { user_id?: string } | null)?.user_id ?? (await userForCustomer(customerId));
    if (ownerId) {
      const { data: prof } = await supabaseAdmin.from("profiles").select("email").eq("user_id", ownerId).maybeSingle();
      customerEmail = (prof?.email as string | undefined) ?? null;
    }
  }
  const ownerForRecord = (pack as { user_id?: string } | null)?.user_id ?? (await userForCustomer(customerId)) ?? null;
  const what = pack ? (PACKS[pack.pack_key as PackKey]?.name ?? "Credit pack") : "Subscription payment";
  const { error: dispErr } = await supabaseAdmin.from("payment_disputes").upsert({
    id: dispute.id, user_id: ownerForRecord, charge_id: chargeId, payment_intent_id: piId ?? null,
    amount_cents: dispute.amount, currency: dispute.currency, reason: dispute.reason, status: dispute.status,
    evidence_due_by: dispute.evidence_details?.due_by ? new Date(dispute.evidence_details.due_by * 1000).toISOString() : null,
    what, updated_at: new Date().toISOString(),
  }, { onConflict: "id" });
  if (dispErr) console.error("⚠️ payment_disputes upsert failed:", dispErr.message);

  await sendDisputeAlert({
    amountCents: dispute.amount,
    currency: dispute.currency,
    reason: dispute.reason,
    chargeId,
    dueBy: dispute.evidence_details?.due_by ?? null,
    customerEmail,
    what: pack ? (PACKS[pack.pack_key as PackKey]?.name ?? "Credit pack") : "Subscription payment",
  });
}

async function handleDisputeChanged(dispute: Stripe.Dispute) {
  const { data: row } = await supabaseAdmin.from("payment_disputes").select("id,status,user_id,payment_intent_id").eq("id", dispute.id).maybeSingle();
  if (!row) {
    // Created before payment_disputes existed, or the created event was missed.
    await handleDisputeCreated(dispute);
    return;
  }
  await supabaseAdmin.from("payment_disputes").update({
    status: dispute.status,
    evidence_due_by: dispute.evidence_details?.due_by ? new Date(dispute.evidence_details.due_by * 1000).toISOString() : null,
    updated_at: new Date().toISOString(),
  }).eq("id", dispute.id);
  if (row.status === dispute.status) return;

  // Won: the money stays with us, so a pack voided when the dispute opened
  // gets its credits back (unless it was also refunded).
  if (dispute.status === "won" && row.payment_intent_id) {
    const charge = await stripe.charges.retrieve(typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id).catch(() => null);
    if (charge && !charge.refunded && (charge.amount_refunded ?? 0) === 0) {
      await supabaseAdmin.from("credit_packs").update({ refunded_at: null, updated_at: new Date().toISOString() })
        .eq("stripe_payment_intent_id", row.payment_intent_id);
    }
  }
  if (dispute.status === "won" || dispute.status === "lost") {
    await sendOpsAlert({
      kind: `Dispute ${dispute.status}`, supabaseUserId: row.user_id,
      summary: dispute.status === "won"
        ? `The bank decided a ${(dispute.amount / 100).toFixed(2)} ${dispute.currency.toUpperCase()} dispute in our favour. Any pack credits voided for it are restored.`
        : `The bank decided a ${(dispute.amount / 100).toFixed(2)} ${dispute.currency.toUpperCase()} dispute for the customer. The money and Stripe's dispute fee are gone.`,
      details: [["Dispute", dispute.id], ["Reason", String(dispute.reason).replace(/_/g, " ")]],
    });
  }
}

async function handleInvoiceFinalized(invoice: Stripe.Invoice) {
  // Auto pay on: Stripe charges the card and the receipt follows. Only an
  // invoice the customer pays themselves needs an email asking them to.
  // Only an invoice that is actually open and payable: never a draft, never
  // one already paid by the time this event is processed.
  if (invoice.collection_method !== "send_invoice" || invoice.status !== "open" || invoice.amount_due <= 0) return;

  const subscriptionId = subscriptionIdOfInvoice(invoice);
  if (!subscriptionId) return;
  const subscription = (await stripe.subscriptions.retrieve(subscriptionId)) as unknown as SubscriptionWithPeriods;
  const userId = getUserId(subscription);
  if (!userId) return;

  const supabaseUserId = await toSupabaseUserId(userId);
  await sendInvoiceEmail(supabaseUserId, invoice);
  console.log("🧾 Invoice email sent:", invoice.id);
}

async function handlePaymentFailed(invoice: InvoiceWithSubscription) {
  console.log("❌ Payment failed for invoice:", invoice.id);

  // invoice.subscription no longer exists under the basil API; reading it
  // returned early here on every single event. See lib/stripe/compat.ts.
  const subscriptionId = subscriptionIdOfInvoice(invoice);
  if (!subscriptionId) return;

  const subscription = (await stripe.subscriptions.retrieve(
    subscriptionId
  )) as unknown as SubscriptionWithPeriods;

  const userId = getUserId(subscription);
  if (!userId) return;

  try {
    const supabaseUserId = await toSupabaseUserId(userId);
    const { error: updateError } = await supabaseAdmin.from("subscriptions").update({
      status: "past_due",
      updated_at: new Date().toISOString(),
    }).eq("user_id", supabaseUserId);
    if (updateError) throw updateError;

    await invalidateUserCache(userId);

    // Our own "payment failed" email, replacing Stripe's. Only for automatic
    // charges: an emailed invoice has no charge to fail.
    if (invoice.collection_method === "charge_automatically" && invoice.id) {
      await sendPaymentFailedEmail(supabaseUserId, invoice);
    }
    await sendOpsAlert({
      kind: "Payment failed", supabaseUserId,
      summary: `A renewal payment of ${(invoice.amount_due / 100).toFixed(2)} ${invoice.currency.toUpperCase()} failed. Stripe will retry; the plan ends if it cannot be collected.`,
      details: [["Invoice", invoice.number ?? invoice.id ?? ""], ["Attempt", String(invoice.attempt_count ?? 1)]],
    });

    console.log("✅ Subscription marked as past_due");
  } catch (error) {
    console.error("❌ Failed to update subscription status:", error);
  }
}