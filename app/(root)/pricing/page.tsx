"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import { useSupabaseUser } from "@/lib/hooks/useSupabaseUser";
import { supabase } from "@/supabase/client";
import type { User } from "@supabase/supabase-js";
import { loadStripe } from "@stripe/stripe-js";
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js";
import logo from "@/public/logo.png";
import AnimatedLoader from "@/components/loader/AnimatedLoader";
import { getDeviceFingerprint } from "@/lib/fingerprint";
import { planFeatureLines } from "@/lib/config/plan-features";
import CreditPacks from "@/components/pricing/CreditPacks";
import BillingPromises from "@/components/pricing/BillingPromises";
import { PACKS, type PackKey } from "@/lib/config/packs";
import { featureLabel } from "@/lib/config/plan-features";
import { USAGE_LIMITS, type FeatureType } from "@/lib/config/usage-limits";
import { INTERVIEW_DURATION_SECONDS } from "@/lib/config/interview-limits";
import { FIRST_REFUND_WINDOW_DAYS } from "@/lib/config/refund";
import PageHeader from "@/components/PageHeader";
import { CreditCard, CheckCircle2, XCircle, X, Sparkles, ArrowRight, GraduationCap, ChevronDown } from "lucide-react";

/** The quota rows of the comparison table, in the plan cards' order. */
const COMPARE_FEATURES: FeatureType[] = ["applications", "resumes", "coverLetters", "interviews", "studyPlans", "linkedinOptimisations", "coldOutreach", "findContacts", "jobTracker"];

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!);


type PlanId = "free" | "pro" | "premium" | "enterprise";

interface Feature { text: string; highlight?: boolean }
interface Plan {
  id: PlanId; name: string; badge?: string;
  monthlyPrice: number;
  description: string; features: Feature[]; cta: string;
  gradient: string; border: string; popular?: boolean; enterprise?: boolean;
}

const PLANS: Plan[] = [
  {
    id: "free", name: "Free",
    monthlyPrice: 0,
    description: "Get started and feel the value.",
    cta: "Get started free",
    gradient: "from-slate-700/40 to-slate-800/40",
    border: "border-white/[0.08]",
    features: [
      // Quota lines are GENERATED from USAGE_LIMITS. They used to be hardcoded
      // here and drifted badly - this list advertised 2 resume analyses against
      // an enforced 3, and Pro below promised 5 mock interviews against an
      // enforced 2. Advertising more than the code grants is the bad direction
      // to drift in, so the numbers now come from the same constant the guard
      // reads. See lib/config/plan-features.ts.
      ...planFeatureLines("free"),
      // The extension is deliberately NOT gated by plan (see extension/upsell.js),
      // so advertising it as "limited" on Free promised a restriction that does
      // not exist in the code.
      { text: "Chrome extension" },
      { text: "Basic analytics" },
    ],
  },
  {
    id: "pro", name: "Pro", badge: "Most popular",
    monthlyPrice: 9.99,
    description: "Everything an active job seeker needs.",
    cta: "Start Pro",
    gradient: "from-white/[0.04] to-white/[0.015]",
    border: "border-white/[0.14]",
    popular: true,
    features: [
      ...planFeatureLines("pro"),
      { text: "Resume editor + PDF & Word export",  highlight: true },
      { text: "Recruiter eye simulation",           highlight: true },
      { text: "Full analytics dashboard" },
      { text: "Students: 1 month free with a .edu email, no card", highlight: true },
    ],
  },
  {
    id: "premium", name: "Premium",
    monthlyPrice: 24.99,
    description: "Maximum power for serious candidates.",
    cta: "Start Premium",
    gradient: "from-white/[0.035] to-white/[0.015]",
    border: "border-white/[0.08]",
    features: [
      ...planFeatureLines("premium"),
      { text: "Resume editor + PDF & Word export",  highlight: true },
      { text: "Priority support (24hr SLA)",        highlight: true },
    ],
  },
  {
    id: "enterprise", name: "Enterprise",
    monthlyPrice: 0,
    description: "For teams, hiring pipelines & organisations.",
    cta: "Contact us",
    gradient: "from-slate-600/20 to-slate-700/20",
    border: "border-slate-500/30",
    enterprise: true,
    features: [
      { text: "Everything in Premium",              highlight: true },
      { text: "Unlimited seats across your org",    highlight: true },
      { text: "Custom AI interview tracks per role", highlight: true },
      { text: "Dedicated account manager",          highlight: true },
      { text: "Flexible invoice billing" },
    ],
  },
];

const stripeAppearance = {
  theme: "night" as const,
  variables: {
    colorPrimary: "#6366f1", colorBackground: "#0d1117",
    colorText: "#e2e8f0", colorTextSecondary: "#94a3b8",
    colorDanger: "#f87171",
    fontFamily: "'Inter', system-ui, sans-serif",
    borderRadius: "10px", spacingUnit: "4px",
    spacingTabsGap: "8px",
    tabIconColor: "#94a3b8", tabIconSelectedColor: "#e2e8f0",
  },
  rules: {
    ".Tab": { border: "1px solid rgba(255,255,255,0.08)", backgroundColor: "rgba(255,255,255,0.03)", color: "#94a3b8", padding: "8px 12px", minHeight: "40px", lineHeight: "1" },
    ".Tab--selected": { border: "1px solid rgba(99,102,241,0.5)", backgroundColor: "rgba(99,102,241,0.08)", color: "#e2e8f0" },
    ".Tab:hover": { color: "#e2e8f0", backgroundColor: "rgba(255,255,255,0.05)" },
    ".TabIcon": { margin: "0", display: "flex", alignItems: "center" },
    ".TabLabel": { margin: "0", lineHeight: "1.2", fontSize: "13px", whiteSpace: "nowrap" },
    ".Input": { border: "1px solid rgba(255,255,255,0.08)", backgroundColor: "rgba(255,255,255,0.03)", color: "#e2e8f0", padding: "12px 14px" },
    ".Input:focus": { border: "1px solid rgba(99,102,241,0.5)", boxShadow: "0 0 0 3px rgba(99,102,241,0.08)" },
    ".Label": { color: "#64748b", fontSize: "11px", fontWeight: "500", textTransform: "uppercase", letterSpacing: "0.08em" },
    ".CheckboxInput": { border: "1px solid rgba(255,255,255,0.15)" },
  },
};

// ─── Checkout form inner ──────────────────────────────────────────────────────
interface CheckoutFormInnerProps {
  plan: Plan; user: User;
  billedAmount: number; displayPrice: number;
  onSuccess: () => void; onClose: () => void;
}

function CheckoutFormInner({ plan, user, billedAmount, onSuccess, onClose }: CheckoutFormInnerProps) {
  const stripe   = useStripe();
  const elements = useElements();
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [agreed, setAgreed]           = useState(false);
  const [ready, setReady]             = useState(false);
  const [country, setCountry]         = useState("US");
  const [countryOpen, setCountryOpen] = useState(false);
  // Sent as autoPay to /api/subscription/activate.
  const [autoPay, setAutoPay]         = useAutoPayChoice();
  // A creator code (lib/affiliates/referral.ts): 10% off the first month.
  const [codeInput, setCodeInput]     = useState("");
  const [promo, setPromo]             = useState<{ code: string; discountPercent: number; label: string } | null>(null);
  const [codeError, setCodeError]     = useState<string | null>(null);
  const [checkingCode, setCheckingCode] = useState(false);
  const firstCharge = promo ? Math.round(billedAmount * (100 - promo.discountPercent)) / 100 : billedAmount;

  const applyCode = async () => {
    const code = codeInput.trim();
    if (!code) return;
    setCheckingCode(true); setCodeError(null);
    try {
      const res = await fetch("/api/subscription/validate-promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.valid) throw new Error(data.error || "That code isn't valid.");
      // Only creator codes are applied at this checkout.
      if (data.kind !== "creator") throw new Error("That code can't be used at checkout.");
      setPromo({ code: data.code, discountPercent: data.discountPercent, label: data.label || "Creator code" });
    } catch (err) {
      setPromo(null);
      setCodeError(err instanceof Error ? err.message : "That code isn't valid.");
    } finally { setCheckingCode(false); }
  };

  const COUNTRIES = [
    { code: "US", label: "United States" }, { code: "GB", label: "United Kingdom" },
    { code: "CA", label: "Canada" }, { code: "AU", label: "Australia" },
    { code: "DE", label: "Germany" }, { code: "FR", label: "France" },
    { code: "IN", label: "India" }, { code: "SG", label: "Singapore" },
    { code: "NL", label: "Netherlands" }, { code: "IE", label: "Ireland" },
    { code: "NZ", label: "New Zealand" }, { code: "JP", label: "Japan" },
    { code: "BR", label: "Brazil" }, { code: "MX", label: "Mexico" },
    { code: "ES", label: "Spain" }, { code: "IT", label: "Italy" },
    { code: "SE", label: "Sweden" }, { code: "NO", label: "Norway" },
    { code: "DK", label: "Denmark" }, { code: "CH", label: "Switzerland" },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || !agreed) return;
    setLoading(true); setError(null);
    try {
      const { error: submitErr } = await elements.submit();
      if (submitErr) throw new Error(submitErr.message || "Form validation failed");

      // 1. A SetupIntent for the card. The server picks the price from the
      //    plan name.
      const res = await fetch("/api/subscription/create-subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: plan.id, country, ...(promo ? { promoCode: promo.code } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not start the subscription");

      // 2. Save the card (3D Secure, if the bank asks, happens here).
      const { error: stripeErr, setupIntent } = await stripe.confirmSetup({
        elements,
        clientSecret: data.clientSecret,
        confirmParams: {
          return_url: `${window.location.origin}/pricing`,
          payment_method_data: {
            billing_details: {
              name: (user.user_metadata?.name as string) || (user.user_metadata?.full_name as string) || "",
              email: user.email || "",
              address: { country },
            },
          },
        },
        redirect: "if_required",
      });
      if (stripeErr) throw new Error(stripeErr.message || "Your card could not be saved");
      if (!setupIntent?.id) throw new Error("Your card could not be saved");

      // 3. The subscription is created from the saved card and the first
      //    month charged. The plan is only granted once it is paid.
      const activate = () => fetch("/api/subscription/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupIntentId: setupIntent.id, autoPay }),
      });
      let act = await activate();
      let actData = await act.json();
      if (actData.requiresAction && actData.clientSecret) {
        const { error: actionErr } = await stripe.handleNextAction({ clientSecret: actData.clientSecret });
        if (actionErr) throw new Error(actionErr.message || "Your bank did not approve the payment");
        act = await activate();
        actData = await act.json();
      }
      if (!act.ok) throw new Error(actData.error || "Your card was not charged. Please try again.");

      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally { setLoading(false); }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden" style={{ background: "#080b14" }}>
      <style dangerouslySetInnerHTML={{ __html: `.hide-scroll::-webkit-scrollbar{display:none}.hide-scroll{-ms-overflow-style:none;scrollbar-width:none}` }} />

      {loading && (
        <div className="absolute inset-0 z-50">
          <AnimatedLoader isVisible={true} mode="auto" tone="focused" loadingText="Processing payment..." duration={15000} showNavigation={false}/>
        </div>
      )}

      {/* Top bar */}
      <div className="flex items-center justify-between px-6 py-4 border-b"
        style={{ borderColor: "rgba(255,255,255,0.05)", background: "rgba(8,11,20,0.9)", height: "57px" }}>
        <div className="flex items-center gap-3">
          <Image src={logo} alt="Preciprocal" width={36} height={36} className="rounded-lg" priority />
          <span className="text-white font-bold text-xl" style={{ letterSpacing: "-0.02em" }}>Preciprocal</span>
        </div>
        <div className="flex items-center gap-5">
          <span className="flex items-center gap-1.5 text-xs text-slate-400">
            <svg className="w-3.5 h-3.5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
            </svg>
            Secured by Stripe
          </span>
          <button onClick={onClose}
            className="flex items-center justify-center gap-2 w-auto px-3 h-8 rounded-lg text-slate-400 hover:text-white transition-colors cursor-pointer text-xs font-medium"
            style={{ border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.03)" }}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 19l-7-7 7-7"/>
            </svg>
            Back to plans
          </button>
        </div>
      </div>

      {/* Two-column body */}
      <div className="grid grid-cols-1 lg:grid-cols-2" style={{ height: "calc(100dvh - 113px)" /* header 65 + main padding 48 */ }}>

        {/* LEFT */}
        <div className="relative flex flex-col overflow-hidden border-r"
          style={{ borderColor: "rgba(255,255,255,0.05)" }}>
          <div className="flex flex-col justify-between p-8 lg:p-10 h-full overflow-hidden">
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute -top-40 -left-40 w-[500px] h-[500px] rounded-full"
                style={{ background: "radial-gradient(circle, rgba(99,102,241,0.14) 0%, transparent 65%)", filter: "blur(40px)" }}/>
            </div>
            <div className="relative z-10">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full mb-5 text-xs font-medium"
                style={{ background: "rgba(99,102,241,0.12)", border: "1px solid rgba(99,102,241,0.25)", color: "#a5b4fc" }}>
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse"/>
                Upgrading to {plan.name}
              </div>
              <h2 className="text-2xl font-bold text-white mb-2 leading-snug">
                Everything you need to land your next role
              </h2>
              <p className="text-slate-400 text-sm mb-6 leading-relaxed max-w-sm">
                {plan.description}
              </p>
              <div className="space-y-2.5">
                {plan.features.filter(f => f.highlight).map((f, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0"
                      style={{ background: "rgba(99,102,241,0.15)", border: "1px solid rgba(99,102,241,0.3)" }}>
                      <svg className="w-2 h-2 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7"/>
                      </svg>
                    </div>
                    <span className="text-sm text-slate-300">{f.text}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="relative z-10 flex items-center justify-between pt-6">
              {[{ text: "SSL encrypted" }, { text: "Refunds for unused credits" }, { text: "Cancel anytime" }].map(t => (
                <span key={t.text} className="flex items-center gap-1.5 text-xs text-slate-500">
                  {t.text}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT */}
        <div className="hide-scroll overflow-y-auto flex items-start justify-center p-8 lg:p-10">
          <div className="w-full max-w-lg">
            <div className="flex items-center justify-between mb-8">
              <div>
                <p className="text-white font-semibold text-base">{plan.name} plan</p>
                <p className="text-slate-400 text-xs mt-0.5">Billed monthly</p>
              </div>
              <div className="text-right">
                {promo ? (
                  <>
                    <p className="text-white font-bold text-xl">
                      <span className="text-slate-500 line-through text-sm font-medium mr-2">${billedAmount.toFixed(2)}</span>
                      ${firstCharge.toFixed(2)}
                    </p>
                    <p className="text-slate-400 text-xs mt-0.5">first month, then ${billedAmount.toFixed(2)}/mo</p>
                  </>
                ) : (
                  <>
                    <p className="text-white font-bold text-xl">${billedAmount.toFixed(2)}</p>
                    <p className="text-slate-400 text-xs mt-0.5">per month</p>
                  </>
                )}
              </div>
            </div>
            <div style={{ height: "1px", background: "rgba(255,255,255,0.06)", marginBottom: "28px" }}/>

            <form onSubmit={handleSubmit} className="space-y-5">
              <PaymentElement
                onReady={() => setReady(true)}
                options={{
                  layout: { type: "tabs", defaultCollapsed: false },
                  defaultValues: { billingDetails: { name: (user.user_metadata?.name as string) || (user.user_metadata?.full_name as string) || "", email: user.email || "" } },
                  fields: { billingDetails: { name: "auto", email: "never", address: { country: "never", postalCode: "auto" } } },
                }}
              />

              {/* Country dropdown */}
              <div className="relative">
                <p className="text-xs text-slate-500 uppercase tracking-widest mb-2">Country</p>
                <button type="button" onClick={() => setCountryOpen(o => !o)}
                  className="w-full flex items-center justify-between px-4 py-3 rounded-xl text-sm text-white transition-all cursor-pointer"
                  style={{
                    background: "rgba(255,255,255,0.03)",
                    border: countryOpen ? "1px solid rgba(99,102,241,0.5)" : "1px solid rgba(255,255,255,0.08)",
                    boxShadow: countryOpen ? "0 0 0 3px rgba(99,102,241,0.08)" : "none",
                  }}>
                  <span>{COUNTRIES.find(c => c.code === country)?.label ?? "Select country"}</span>
                  <svg className="w-4 h-4 text-slate-400 transition-transform"
                    style={{ transform: countryOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                    fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/>
                  </svg>
                </button>
                {countryOpen && (
                  <div className="absolute z-50 w-full mt-1.5 rounded-xl overflow-hidden"
                    style={{ background: "#0f172a", border: "1px solid rgba(99,102,241,0.25)", boxShadow: "0 16px 40px rgba(0,0,0,0.5)" }}>
                    <div className="hide-scroll max-h-52 overflow-y-auto">
                      {COUNTRIES.map((c, i) => (
                        <button key={c.code} type="button"
                          onClick={() => { setCountry(c.code); setCountryOpen(false); }}
                          className="w-full text-left px-4 py-2.5 text-sm transition-colors cursor-pointer"
                          style={{
                            background: c.code === country ? "rgba(99,102,241,0.2)" : "transparent",
                            color: c.code === country ? "#e2e8f0" : "#94a3b8",
                            borderBottom: i < COUNTRIES.length - 1 ? "1px solid rgba(255,255,255,0.04)" : "none",
                          }}
                          onMouseEnter={e => { if (c.code !== country) (e.currentTarget as HTMLButtonElement).style.background = "rgba(255,255,255,0.05)"; }}
                          onMouseLeave={e => { if (c.code !== country) (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}>
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Creator code */}
              <div>
                <p className="text-xs text-slate-500 uppercase tracking-widest mb-2">Creator code</p>
                {promo ? (
                  <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-sm"
                    style={{ background: "rgba(16,185,129,0.06)", border: "1px solid rgba(16,185,129,0.25)" }}>
                    <span className="flex items-center gap-2 min-w-0 text-slate-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                      <span className="truncate">{promo.label} <span className="font-semibold text-white">{promo.code}</span>: {promo.discountPercent}% off your first month</span>
                    </span>
                    <button type="button" onClick={() => { setPromo(null); setCodeInput(""); }}
                      className="text-xs text-slate-400 hover:text-white transition-colors cursor-pointer flex-shrink-0">
                      Remove
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input value={codeInput} onChange={e => { setCodeInput(e.target.value.toUpperCase()); setCodeError(null); }}
                      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); applyCode(); } }}
                      placeholder="Optional" aria-label="Creator code" maxLength={64} autoCapitalize="characters" spellCheck={false}
                      className="flex-1 min-w-0 px-4 py-3 rounded-xl text-sm text-white placeholder:text-slate-600 outline-none"
                      style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }} />
                    <button type="button" onClick={applyCode} disabled={checkingCode || !codeInput.trim()}
                      className="px-4 rounded-xl text-sm font-medium text-slate-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer hover:text-white"
                      style={{ border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.03)" }}>
                      {checkingCode ? "Checking" : "Apply"}
                    </button>
                  </div>
                )}
                {codeError && <p className="text-xs text-red-400 mt-2">{codeError}</p>}
              </div>

              {error && (
                <p className="text-xs text-red-400 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
                  </svg>
                  {error}
                </p>
              )}


              <AutoPayCheckbox checked={autoPay} onChange={setAutoPay}
                amount={`$${billedAmount.toFixed(2)}`} firstChargeLabel="from next month"/>

              <div className="flex items-start gap-2.5">
                <button type="button" onClick={() => setAgreed(v => !v)}
                  className="mt-0.5 w-4 h-4 rounded flex-shrink-0 flex items-center justify-center transition-all"
                  style={agreed ? { background: "var(--accent)" } : { background: "transparent", border: "1px solid rgba(255,255,255,0.12)" }}>
                  {agreed && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/>
                  </svg>}
                </button>
                <p className="text-xs text-slate-400 leading-relaxed">
                  I agree to the{" "}
                  <a href="https://preciprocal.com/terms" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-white transition-colors underline underline-offset-2">Terms</a>
                  {" "}&amp;{" "}
                  <a href="https://preciprocal.com/privacy" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-white transition-colors underline underline-offset-2">Privacy Policy</a>.
                  {" "}{autoPay ? "Renews automatically each month." : "Renews monthly by emailed invoice."} Cancel anytime.
                </p>
              </div>

              <button type="submit" disabled={loading || !stripe || !ready || !agreed}
                className="w-full py-3.5 rounded-xl text-sm font-semibold text-white transition-opacity disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                style={{ background: "var(--accent)" }}>
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"/>Processing…
                  </span>
                ) : `Pay $${firstCharge.toFixed(2)} USD`}
              </button>

              <p className="text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                </svg>
                Secured by Stripe
              </p>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Checkout wrapper ─────────────────────────────────────────────────────────
interface CheckoutFormProps {
  plan: Plan; user: User;
  onSuccess: () => void; onClose: () => void;
}

function CheckoutForm({ plan, user, onSuccess, onClose }: CheckoutFormProps) {
  const displayPrice = plan.monthlyPrice;
  const billedAmount = plan.monthlyPrice;
  return (
    <Elements stripe={stripePromise} options={{
      mode: "setup" as const, currency: "usd",
      appearance: stripeAppearance,
      fonts: [{ cssSrc: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" }],
    }}>
      <CheckoutFormInner plan={plan} user={user}
        billedAmount={billedAmount} displayPrice={displayPrice}
        onSuccess={onSuccess} onClose={onClose}/>
    </Elements>
  );
}

// ─── Student modal ────────────────────────────────────────────────────────────
// ─── Student card step ────────────────────────────────────────────────────────
// Only rendered when the server returned `requiresCard` from verify-code, i.e.
// STUDENT_PERK_REQUIRE_CARD=true. Collects a card at $0 against the SetupIntent
// opened server-side; activate-perk then creates the trialing subscription so
// Stripe auto-bills Pro on day 31.
interface StudentCardStepProps { clientSecret: string; onDone: () => void; }

// ─── Auto pay choice ──────────────────────────────────────────────────────────
// Off unless the customer ticks it (lib/stripe/auto-pay.ts). Remembered for the
// tab, because a card needing 3D Secure redirects away and back, and coming
// back silently unticked would change what they agreed to.
const AUTO_PAY_KEY = "prc_auto_pay_choice";

function useAutoPayChoice(): [boolean, (v: boolean) => void] {
  const [autoPay, setAutoPayState] = useState(false);
  useEffect(() => {
    try { setAutoPayState(sessionStorage.getItem(AUTO_PAY_KEY) === "on"); } catch { /* private mode */ }
  }, []);
  const set = (v: boolean) => {
    setAutoPayState(v);
    try { sessionStorage.setItem(AUTO_PAY_KEY, v ? "on" : "off"); } catch { /* private mode */ }
  };
  return [autoPay, set];
}

function AutoPayCheckbox({ checked, onChange, amount, firstChargeLabel }: {
  checked: boolean; onChange: (v: boolean) => void; amount: string; firstChargeLabel: string;
}) {
  return (
    <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl"
      style={{ background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)" }}>
      <button type="button" role="checkbox" aria-checked={checked} onClick={() => onChange(!checked)}
        className="mt-0.5 w-4 h-4 rounded flex-shrink-0 flex items-center justify-center transition-all cursor-pointer"
        style={checked ? { background: "var(--accent)" } : { background: "transparent", border: "1px solid rgba(255,255,255,0.18)" }}>
        {checked && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/>
        </svg>}
      </button>
      <div className="text-xs leading-relaxed">
        <p className="text-slate-200 font-medium cursor-pointer" onClick={() => onChange(!checked)}>
          Pay automatically each month
        </p>
        <p className="text-slate-400 mt-0.5">
          {checked
            ? <>Your card is charged {amount} automatically {firstChargeLabel}, and every month after. Turn it off any time in Settings.</>
            : <>Off: {firstChargeLabel}, we email you an invoice for {amount} each month instead. Pay it within 7 days to keep your plan. You can turn auto pay on any time in Settings.</>}
        </p>
      </div>
    </div>
  );
}

function StudentCardStep({ clientSecret, onDone }: StudentCardStepProps) {
  return (
    <Elements stripe={stripePromise} options={{ clientSecret, appearance: stripeAppearance }}>
      <StudentCardStepInner clientSecret={clientSecret} onDone={onDone}/>
    </Elements>
  );
}

function StudentCardStepInner({ clientSecret, onDone }: StudentCardStepProps) {
  const stripe   = useStripe();
  const elements = useElements();
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);
  const [autoPay, setAutoPay] = useAutoPayChoice();

  const submit = async () => {
    if (!stripe || !elements) return;
    setSaving(true); setError(null);
    try {
      // redirect: "if_required" keeps 3DS-free cards inline; cards that do
      // need a redirect come back to the pricing page and re-enter this step.
      const { error: stripeError, setupIntent } = await stripe.confirmSetup({
        elements,
        confirmParams: { return_url: `${window.location.origin}/pricing` },
        redirect: "if_required",
      });
      if (stripeError) throw new Error(stripeError.message || "Could not save your card.");
      if (!setupIntent?.id) throw new Error("Card setup did not complete. Please try again.");

      const res = await fetch("/api/student/activate-perk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          setupIntentId: setupIntent.id,
          fingerprint: (await getDeviceFingerprint()) ?? undefined,
          autoPay,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not start your free month.");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="px-4 py-3 rounded-xl" style={{ background: "rgba(99,102,241,0.06)", border: "1px solid rgba(99,102,241,0.15)" }}>
        <p className="text-xs text-slate-400">
          $0 today. Pro is <span className="text-white font-medium">$9.99/mo</span> after your free
          30 days. Cancel any time before then and you pay nothing.
        </p>
      </div>

      <PaymentElement key={clientSecret} options={{ layout: "tabs" }}/>

      <AutoPayCheckbox checked={autoPay} onChange={setAutoPay} amount="$9.99" firstChargeLabel="after your free 30 days"/>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <button onClick={submit} disabled={saving || !stripe}
        className="w-full py-3 rounded-xl text-sm font-semibold text-white transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
        style={{ background: "var(--accent)" }}>
        {saving
          ? <span className="flex items-center justify-center gap-2"><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"/>Starting…</span>
          : "Start free month"}
      </button>
    </div>
  );
}

interface StudentModalProps { onVerified: () => void; onClose: () => void; }

function StudentModal({ onVerified, onClose }: StudentModalProps) {
  const [eduEmail, setEduEmail]             = useState("");
  const [loading, setLoading]               = useState(false);
  const [sent, setSent]                     = useState(false);
  const [code, setCode]                     = useState("");
  const [error, setError]                   = useState<string | null>(null);
  const [verifying, setVerifying]           = useState(false);
  const [resending, setResending]           = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  // Set only when the server asks for a card (STUDENT_PERK_REQUIRE_CARD).
  // The flag is server-side, so the client never reads it directly - it just
  // reacts to `requiresCard` on the verify-code response.
  const [cardSecret, setCardSecret]         = useState<string | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setInterval(() => setResendCooldown(c => c - 1), 1000);
    return () => clearInterval(t);
  }, [resendCooldown]);

  const sendCode = async (isResend = false) => {
    if (!eduEmail.toLowerCase().endsWith(".edu")) { setError("Please enter a valid .edu email address."); return; }
    if (isResend) { setResending(true); } else { setLoading(true); }
    setError(null);
    try {
      const res = await fetch("/api/student/send-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eduEmail: eduEmail.trim().toLowerCase(),
          // null when the browser blocks the APIs it is built from; the
          // server treats that as "no signal" rather than a failure.
          fingerprint: (await getDeviceFingerprint()) ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send code");
      setSent(true);
      setResendCooldown(60);
    } catch (err) { setError(err instanceof Error ? err.message : "Something went wrong."); }
    finally { if (isResend) { setResending(false); } else { setLoading(false); } }
  };

  const verifyCode = async () => {
    if (code.trim().length < 6) { setError("Enter the 6-digit code from your email."); return; }
    setVerifying(true); setError(null);
    try {
      const res = await fetch("/api/student/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eduEmail: eduEmail.trim().toLowerCase(),
          code: code.trim(),
          fingerprint: (await getDeviceFingerprint()) ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Invalid code");
      // Card required: the address is verified but the perk is not redeemed
      // until activate-perk confirms a saved card.
      if (data.requiresCard && data.clientSecret) { setCardSecret(data.clientSecret); return; }
      onVerified();
    } catch (err) { setError(err instanceof Error ? err.message : "Verification failed."); }
    finally { setVerifying(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={onClose}/>
      <div className="relative w-full max-w-[360px] rounded-2xl shadow-2xl"
        style={{ background: "#0a0c12", border: "1px solid rgba(255,255,255,0.07)" }}>

        <button onClick={onClose}
          className="absolute top-4 right-4 w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-300 transition-colors cursor-pointer"
          style={{ background: "rgba(255,255,255,0.04)" }}>
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
          </svg>
        </button>

        <div className="px-7 py-7 space-y-6">
          <div>
            <p className="text-xs font-semibold text-indigo-400 uppercase tracking-widest mb-2">Student offer</p>
            <h3 className="text-lg font-bold text-white leading-snug">Get Pro free for 30 days</h3>
            <p className="text-xs text-slate-400 mt-1">
              {cardSecret
                ? "Email verified. Add a card to start your free month. You won't be charged today."
                : "Verify your .edu email and Pro is yours for 30 days. No card needed."}
            </p>
          </div>

          {cardSecret ? (
            <StudentCardStep clientSecret={cardSecret} onDone={onVerified}/>
          ) : !sent ? (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 uppercase tracking-widest mb-2">University email</label>
                <input
                  type="email" value={eduEmail}
                  onChange={e => { setEduEmail(e.target.value); setError(null); }}
                  placeholder="you@university.edu"
                  className="w-full px-4 py-3 rounded-xl text-sm text-white placeholder-slate-700 focus:outline-none transition-all"
                  style={{
                    background: "rgba(255,255,255,0.03)",
                    border: error ? "1px solid rgba(239,68,68,0.35)" : "1px solid rgba(255,255,255,0.07)",
                  }}
                  onFocus={e => { if (!error) e.currentTarget.style.border = "1px solid rgba(99,102,241,0.45)"; }}
                  onBlur={e => { if (!error) e.currentTarget.style.border = "1px solid rgba(255,255,255,0.07)"; }}
                />
              </div>
              {error && <p className="text-xs text-red-400">{error}</p>}
              <button onClick={() => sendCode(false)} disabled={loading || !eduEmail}
                className="w-full py-3 rounded-xl text-sm font-semibold text-white transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                style={{ background: "var(--accent)" }}>
                {loading
                  ? <span className="flex items-center justify-center gap-2"><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"/>Sending…</span>
                  : "Send code"}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="px-4 py-3 rounded-xl" style={{ background: "rgba(99,102,241,0.06)", border: "1px solid rgba(99,102,241,0.15)" }}>
                <p className="text-xs text-slate-400">Code sent to <span className="text-white font-medium">{eduEmail}</span></p>
                <p className="text-xs text-slate-500 mt-0.5">Expires in 15 minutes · Check your inbox</p>
              </div>
              <div>
                <label className="block text-xs text-slate-400 uppercase tracking-widest mb-2">Verification code</label>
                <input
                  type="text" value={code}
                  onChange={e => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setError(null); }}
                  placeholder="000000" maxLength={6}
                  className="w-full px-4 py-3.5 rounded-xl text-white placeholder-slate-700 focus:outline-none transition-all text-center font-mono tracking-[0.4em]"
                  style={{
                    background: "rgba(255,255,255,0.03)",
                    border: error ? "1px solid rgba(239,68,68,0.35)" : "1px solid rgba(255,255,255,0.07)",
                    fontSize: "22px",
                  }}
                  onFocus={e => { if (!error) e.currentTarget.style.border = "1px solid rgba(99,102,241,0.45)"; }}
                  onBlur={e => { if (!error) e.currentTarget.style.border = "1px solid rgba(255,255,255,0.07)"; }}
                />
                <div className="flex justify-center gap-1.5 mt-2.5">
                  {[...Array(6)].map((_, i) => (
                    <div key={i} className="w-1 h-1 rounded-full transition-all duration-200"
                      style={{ background: i < code.length ? "#6366f1" : "rgba(255,255,255,0.08)" }}/>
                  ))}
                </div>
              </div>
              {error && <p className="text-xs text-red-400">{error}</p>}
              <button onClick={verifyCode} disabled={verifying || code.length < 6}
                className="w-full py-3 rounded-xl text-sm font-semibold text-white transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                style={{ background: "var(--accent)" }}>
                {verifying
                  ? <span className="flex items-center justify-center gap-2"><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"/>Verifying…</span>
                  : "Claim free month"}
              </button>
              <div className="flex items-center gap-2 pt-1">
                <button onClick={() => { setSent(false); setCode(""); setError(null); }}
                  className="flex-1 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer"
                  style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.07)", color: "#94a3b8" }}>
                  Change email
                </button>
                <button onClick={() => sendCode(true)} disabled={resending || resendCooldown > 0}
                  className="flex-1 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer disabled:cursor-default"
                  style={{
                    background: resendCooldown > 0 || resending ? "rgba(255,255,255,0.02)" : "rgba(99,102,241,0.1)",
                    border: resendCooldown > 0 || resending ? "1px solid rgba(255,255,255,0.05)" : "1px solid rgba(99,102,241,0.2)",
                    color: resendCooldown > 0 || resending ? "#334155" : "#818cf8",
                  }}>
                  {resending ? "Sending…" : resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend code"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Success overlay ──────────────────────────────────────────────────────────
function SuccessOverlay({ plan, isStudent, onDone }: { plan: Plan; isStudent: boolean; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(() => { window.location.replace("/"); }, 3000);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="bg-[var(--bg-surface)] border border-white/10 rounded-2xl p-8 max-w-sm w-full text-center">
        <div className="w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto mb-4">
          <svg className="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/>
          </svg>
        </div>
        <h3 className="text-xl font-bold text-white mb-2">{isStudent ? "Your free month is active" : `You're on ${plan.name}`}</h3>
        <p className="text-slate-400 text-sm mb-4">{isStudent ? "Enjoy full Pro access for 30 days on us." : "Your subscription is active. All features are unlocked."}</p>
        <button onClick={onDone} className="px-6 py-2.5 rounded-xl text-sm font-semibold text-white cursor-pointer" style={{ background: "var(--accent)" }}>
          Start using Preciprocal
        </button>
      </div>
    </div>
  );
}

function Check({ highlight }: { highlight?: boolean }) {
  return (
    <svg className={`w-4 h-4 flex-shrink-0 mt-0.5 ${highlight ? "text-indigo-400" : "text-slate-400"}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/>
    </svg>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function PricingPage() {
  const [user, authLoading]               = useSupabaseUser();
  const [selectedPlan, setSelectedPlan]   = useState<Plan | null>(null);
  const [currentPlan, setCurrentPlan]     = useState<PlanId>("free");
  const [showStudent, setShowStudent]           = useState(false);
  const [isStudent, setIsStudent]               = useState(false);
  // The claim itself, from the permanent ledger (app/api/student/status):
  // subscriptions.student_verified alone can be reset once the free month ends.
  const [studentClaim, setStudentClaim] = useState<{ eduEmail: string | null; claimedAt: string | null; freeUntil: string | null } | null>(null);
  const [showSuccess, setShowSuccess]           = useState(false);
  const [successPlan, setSuccessPlan]           = useState<Plan | null>(null);
  const [successIsStudent, setSuccessIsStudent] = useState(false);
  const [packResult, setPackResult]             = useState<{ status: "success" | "cancelled"; name: string } | null>(null);

  // Stripe returns the buyer to /pricing?pack=...&status=... after checkout.
  //
  // Read from window.location rather than useSearchParams: the latter forces
  // this component under a Suspense boundary during prerender, and a banner
  // that only matters post-redirect is not worth restructuring the page for.
  useEffect(() => {
    const params  = new URLSearchParams(window.location.search);
    const status  = params.get("status");
    const packKey = params.get("pack") as PackKey | null;

    if ((status === "success" || status === "cancelled") && packKey && PACKS[packKey]) {
      setPackResult({ status, name: PACKS[packKey].name });
      // Drop the query string so a refresh, or a link someone shares, does not
      // replay a purchase confirmation for something that is not happening again.
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!user?.id) return;

    const applyRow = (row: { plan?: string; student_verified?: boolean } | null) => {
      const plan = row?.plan as PlanId | undefined;
      if (plan && ["free","pro","premium","enterprise"].includes(plan)) {
        setCurrentPlan(plan);
      }
      if (row?.student_verified) setIsStudent(true);
    };

    fetch("/api/student/status").then(r => (r.ok ? r.json() : null)).then(j => {
      if (j?.claimed) { setIsStudent(true); setStudentClaim({ eduEmail: j.eduEmail, claimedAt: j.claimedAt, freeUntil: j.freeUntil }); }
    }).catch(() => {});

    supabase
      .from("subscriptions")
      .select("plan, student_verified")
      .eq("user_id", user.id)
      .maybeSingle()
      .then(({ data }) => applyRow(data));

    const channel = supabase
      .channel(`pricing-subscriptions-${user.id}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "subscriptions", filter: `user_id=eq.${user.id}` },
        (payload) => applyRow(payload.new as { plan?: string; student_verified?: boolean })
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [user?.id]);

  const handleSelectPlan = (plan: Plan) => {
    if (plan.id === "free" || plan.enterprise) return;
    if (!user) { window.location.href = `/sign-in?redirect=${encodeURIComponent(`/pricing?plan=${plan.id}`)}`; return; }
    setSelectedPlan(plan);
  };

  // ?plan=pro | premium, from the landing site's "Start Pro" / "Go Premium"
  // (via sign-up) or a sign-in redirect: open that plan's checkout once.
  const [planParamUsed, setPlanParamUsed] = useState(false);
  useEffect(() => {
    if (planParamUsed || authLoading || !user) return;
    const wanted = new URLSearchParams(window.location.search).get("plan");
    const plan = PLANS.find(p => p.id === wanted && p.id !== "free" && !p.enterprise);
    void Promise.resolve().then(() => {
      setPlanParamUsed(true);
      if (plan && currentPlan !== plan.id) setSelectedPlan(plan);
    });
  }, [planParamUsed, authLoading, user, currentPlan]);

  const handleStudentVerified = () => {
    setIsStudent(true); setShowStudent(false);
    setSuccessPlan(PLANS.find(p => p.id === "pro")!);
    setSuccessIsStudent(true);
    setCurrentPlan("pro");
    setShowSuccess(true);
  };

  const handleSuccess = () => {
    if (selectedPlan) { setSuccessPlan(selectedPlan); setCurrentPlan(selectedPlan.id); }
    setSuccessIsStudent(false);
    setSelectedPlan(null);
    setShowSuccess(true);
  };

  if (authLoading) return (
    <AnimatedLoader isVisible={true} mode="auto" tone="focused" loadingText="Loading pricing..." duration={3000} showNavigation={false}/>
  );

  const current = PLANS.find(p => p.id === currentPlan);

  return (
    <>
      {selectedPlan && user && (
        <CheckoutForm plan={selectedPlan} user={user}
          onSuccess={handleSuccess}
          onClose={() => setSelectedPlan(null)}/>
      )}
      {showStudent && user && (
        <StudentModal onVerified={handleStudentVerified} onClose={() => setShowStudent(false)}/>
      )}
      {showSuccess && successPlan && (
        <SuccessOverlay plan={successPlan} isStudent={successIsStudent}
          onDone={() => { setShowSuccess(false); window.location.href = "/"; }}/>
      )}

      <div className="w-full space-y-6 pt-4 pb-12">

        {/* No "Trusted by 10,000+" style badge: the real number is nowhere near
            that. No refund terms in the header either: they live in the Terms,
            the Help page and BillingPromises below, and never promise a "30 day
            money back guarantee", which the policy does not offer. */}
        <PageHeader
          title="Plans and pricing"
          description="Start on Free and upgrade when it is earning its place. Every plan is monthly."
          icon={<CreditCard strokeWidth={1.75} aria-hidden="true" />}
        />

        {/* Pack checkout result */}
        {packResult && (
          <div className={`p-4 rounded-2xl ring-1 ring-inset flex items-start gap-3 ${packResult.status === "success" ? "ring-emerald-500/20 bg-emerald-500/[0.05]" : "ring-white/[0.08] bg-white/[0.02]"}`}>
            {packResult.status === "success"
              ? <CheckCircle2 className="w-5 h-5 flex-shrink-0 mt-0.5 text-emerald-400" />
              : <XCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-[var(--text-4)]" />}
            <div className="min-w-0">
              {packResult.status === "success" ? (
                <>
                  <p className="text-sm font-semibold text-emerald-300">{packResult.name} purchased</p>
                  {/* Credits are granted by the Stripe webhook, which can land a
                      moment after this redirect. */}
                  <p className="text-xs text-[var(--text-3)] mt-0.5">Your credits are being added and will appear within a minute. Nothing else to do.</p>
                </>
              ) : (
                <>
                  <p className="text-sm font-semibold text-white">Checkout cancelled</p>
                  <p className="text-xs text-[var(--text-3)] mt-0.5">No payment was taken and nothing changed on your account.</p>
                </>
              )}
            </div>
            <button onClick={() => setPackResult(null)} className="ml-auto text-[var(--text-4)] hover:text-white transition-colors cursor-pointer flex-shrink-0" aria-label="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Current plan and the student offer, side by side */}
        <div className="grid gap-3 lg:grid-cols-[1fr_1.4fr]">
          <div className="glass-card px-5 py-4 flex items-center gap-4">
            <span className="w-10 h-10 rounded-xl bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] flex items-center justify-center flex-shrink-0">
              <Sparkles className="w-[18px] h-[18px] text-[var(--accent)]" />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] text-[var(--text-3)]">{user ? "Your plan" : "Signed out"}</p>
              <p className="text-[16px] font-semibold text-white">
                {user ? (current?.name ?? "Free") : "Sign in to see your plan"}
                {user && current && !current.enterprise && current.monthlyPrice > 0 && <span className="text-[13px] font-normal text-[var(--text-3)]"> · ${current.monthlyPrice}/mo</span>}
              </p>
            </div>
            {user && currentPlan !== "free" && (
              <a href="/settings?section=billing" className="ml-auto text-[12.5px] font-medium text-[var(--text-3)] hover:text-white inline-flex items-center gap-1 flex-shrink-0">Manage <ArrowRight className="w-3.5 h-3.5" /></a>
            )}
          </div>

          {!isStudent ? (
            <div className="relative overflow-hidden rounded-2xl ring-1 ring-inset ring-[var(--accent-border)] bg-[var(--bg-surface)] px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(120%_140%_at_0%_0%,rgba(94,106,210,0.18),transparent_60%)]" aria-hidden="true" />
              <span className="relative w-10 h-10 rounded-xl bg-[var(--accent-subtle)] ring-1 ring-inset ring-[var(--accent-border)] flex items-center justify-center flex-shrink-0">
                <GraduationCap className="w-5 h-5 text-[#c5cbf5]" />
              </span>
              <div className="relative min-w-0 flex-1">
                <p className="text-[14.5px] font-semibold text-white">University student? Pro is free for your first month</p>
                <p className="text-[12.5px] text-[var(--text-3)] mt-0.5">Verify your .edu email for 30 days of Pro. No card needed.</p>
              </div>
              <button onClick={() => user ? setShowStudent(true) : (window.location.href = "/sign-in?redirect=/pricing")}
                className="relative btn-primary flex-shrink-0 cursor-pointer">
                Claim student offer
              </button>
            </div>
          ) : (
            <div className="rounded-2xl ring-1 ring-inset ring-emerald-500/20 bg-emerald-500/[0.05] px-5 py-4 flex items-center gap-3">
              <span className="w-10 h-10 rounded-xl bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/25 flex items-center justify-center flex-shrink-0">
                <GraduationCap className="w-5 h-5 text-emerald-300" />
              </span>
              <div className="min-w-0">
                <p className="text-[14.5px] font-semibold text-white flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" /> Student offer claimed
                </p>
                <p className="text-[12.5px] text-[var(--text-3)] mt-0.5">
                  {studentClaim?.freeUntil
                    ? `Pro is free until ${new Date(studentClaim.freeUntil).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`
                    : studentClaim?.claimedAt
                      ? `You used your free month of Pro, claimed on ${new Date(studentClaim.claimedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}. It is once per account.`
                      : "Your free month of Pro is on us."}
                  {studentClaim?.eduEmail && <> Verified with <span className="text-[var(--text-2)] break-all">{studentClaim.eduEmail}</span>.</>}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Plan cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 w-full">
          {PLANS.map((plan) => {
            const isCurrent = plan.id === currentPlan;
            return (
              <div key={plan.id}
                className={`relative flex flex-col rounded-2xl p-6 transition-colors duration-200 ${plan.popular
                  ? "ring-1 ring-inset ring-[var(--accent-border)] bg-[var(--bg-surface)] bg-[radial-gradient(120%_70%_at_50%_0%,rgba(94,106,210,0.16),transparent_70%)]"
                  : "ring-1 ring-inset ring-white/[0.07] bg-[var(--bg-surface)]"}`}>

                <div className="flex items-center justify-between gap-2 min-h-[24px]">
                  <h2 className="text-[16px] font-semibold text-white">{plan.name}</h2>
                  {isCurrent
                    ? <span className="px-2 py-0.5 text-[11px] font-semibold text-emerald-300 rounded-full bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/25">Current</span>
                    : plan.badge && <span className="px-2 py-0.5 text-[11px] font-semibold text-[#c5cbf5] rounded-full bg-[var(--accent-subtle)] ring-1 ring-inset ring-[var(--accent-border)]">{plan.badge}</span>}
                </div>
                <p className="text-[13px] text-[var(--text-3)] mt-1 min-h-[40px]">{plan.description}</p>

                <div className="mt-5 mb-5 flex items-end gap-1.5 min-h-[48px]">
                  {plan.enterprise ? (
                    <span className="font-display text-[38px] leading-none font-semibold tracking-[-0.03em] text-white">Custom</span>
                  ) : (
                    <>
                      <span className="font-display text-[42px] leading-none font-semibold tracking-[-0.03em] text-white tabular-nums">{plan.id === "free" ? "$0" : `$${plan.monthlyPrice}`}</span>
                      <span className="text-[var(--text-3)] text-[13px] mb-1">{plan.id === "free" ? "forever" : "per month"}</span>
                    </>
                  )}
                </div>

                {plan.enterprise ? (
                  <a href="mailto:support@preciprocal.com?subject=Enterprise%20Plan%20Enquiry" className="btn-secondary w-full">Contact us</a>
                ) : (
                  <button onClick={() => handleSelectPlan(plan)} disabled={isCurrent || plan.id === "free"}
                    className={`w-full cursor-pointer disabled:cursor-default ${isCurrent ? "btn-secondary opacity-60" : plan.popular ? "btn-primary" : "btn-secondary"} ${plan.id === "free" && !isCurrent ? "opacity-60" : ""}`}>
                    {isCurrent ? "Your current plan" : plan.id === "free" ? "Included" : plan.cta}
                  </button>
                )}

                <div className="h-px bg-white/[0.06] my-6" />
                <ul className="space-y-2.5 flex-1">
                  {plan.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <Check highlight={f.highlight}/>
                      <span className={`text-[13px] leading-snug ${f.highlight ? "text-[var(--text-1)]" : "text-[var(--text-3)]"}`}>{f.text}</span>
                    </li>
                  ))}
                </ul>
                {plan.enterprise && (
                  <ul className="mt-4 space-y-2.5">
                    {["Your data is never sold", "A data processing agreement on request", "Pricing based on team size and needs"].map(t => (
                      <li key={t} className="flex items-start gap-2.5"><Check highlight={false}/><span className="text-[13px] leading-snug text-[var(--text-3)]">{t}</span></li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        {/* Tax-inclusive pricing (lib/stripe/tax.ts): what is shown is what is paid. */}
        <p className="text-center text-[12px] text-[var(--text-4)]">
          Prices are in US dollars and include any applicable sales tax or VAT. What you see is what you pay.
        </p>

        <Compare currentPlan={currentPlan} />

        {/* One-time credit packs */}
        <CreditPacks user={user}/>

        {/* Billing rules. Every claim is one the code enforces; each line in
            BillingPromises names its source. */}
        <BillingPromises/>

        <Faq />
      </div>
    </>
  );
}

// ─── Comparison table ─────────────────────────────────────────────────────────

const TABLE_PLANS = ["free", "pro", "premium"] as const;

// The quota rows come from USAGE_LIMITS (the same numbers the usage guard
// enforces); the other rows restate the plan cards above.
function Compare({ currentPlan }: { currentPlan: PlanId }) {
  const quota = (planKey: (typeof TABLE_PLANS)[number], feature: FeatureType) => {
    const limit = USAGE_LIMITS[planKey][feature];
    if (limit === -1) return "Unlimited";
    if (feature === "jobTracker") return `${limit}`;
    const minutes = feature === "interviews" ? ` · ${Math.round(INTERVIEW_DURATION_SECONDS[planKey] / 60)} min` : "";
    return `${limit} / mo${minutes}`;
  };
  const rows: { label: string; cells: (string | boolean)[] }[] = [
    ...COMPARE_FEATURES.map(f => ({ label: featureLabel(f, 2).replace(/^2 /, ""), cells: TABLE_PLANS.map(p => quota(p, f)) })),
    { label: "Chrome extension", cells: [true, true, true] },
    { label: "Resume editor with PDF and Word export", cells: [false, true, true] },
    { label: "Priority support (24 hour reply)", cells: [false, false, true] },
  ];
  return (
    <section aria-labelledby="compare-h">
      <h2 id="compare-h" className="text-[16px] font-semibold tracking-[-0.01em] text-white mb-3">Compare plans</h2>
      <div className="glass-card overflow-x-auto">
        <table className="w-full min-w-[620px] text-left">
          <thead>
            <tr className="border-b border-[var(--border)]">
              <th className="px-5 py-3.5 text-[12px] font-medium text-[var(--text-4)] w-[40%]">Per month</th>
              {TABLE_PLANS.map(p => (
                <th key={p} className={`px-5 py-3.5 text-[13px] font-semibold ${p === "pro" ? "text-white" : "text-[var(--text-2)]"}`}>
                  {PLANS.find(x => x.id === p)!.name}
                  {p === currentPlan && <span className="ml-2 text-[11px] font-medium text-emerald-300">Current</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.label} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.015]">
                <td className="px-5 py-3 text-[13px] text-[var(--text-2)] capitalize-first">{r.label.charAt(0).toUpperCase() + r.label.slice(1)}</td>
                {r.cells.map((c, i) => (
                  <td key={i} className={`px-5 py-3 text-[13px] tabular-nums ${TABLE_PLANS[i] === "pro" ? "bg-[var(--accent-subtle)]/40" : ""}`}>
                    {c === true ? <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-label="Included" />
                      : c === false ? <span className="text-[var(--text-5)]" aria-label="Not included">-</span>
                      : <span className={c === "Unlimited" ? "text-white font-medium" : "text-[var(--text-2)]"}>{c}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-[var(--text-4)] mt-2">Enterprise includes everything in Premium, with terms agreed per organisation.</p>
    </section>
  );
}

// ─── FAQ ──────────────────────────────────────────────────────────────────────

// Answers restate rules the code and policy already set (BillingPromises,
// lib/config/refund.ts, the student flow and the extension's free access).
const FAQS: { q: string; a: string }[] = [
  { q: "Can I cancel any time?", a: "Yes. Settings, Plan & Billing, Cancel. You keep what you paid for until the period ends." },
  { q: "Can I get a refund?", a: `Your first payment back within ${FIRST_REFUND_WINDOW_DAYS} days if you barely used it. After that, the unused part of the month back at any point, and the plan ends. You can do it yourself in Settings.` },
  { q: "How does the student offer work?", a: "Verify a .edu email and Pro is free for 30 days. No card is needed and nothing is ever charged: after 30 days your account moves to the Free plan, and you can upgrade any time. It is once per student email and device." },
  { q: "What happens if I reach a monthly limit?", a: "That feature pauses until the month resets. You can upgrade, or buy a one-time credit pack above that tops up just what you need." },
  { q: "Is the Chrome extension included on Free?", a: "Yes. The extension is not limited by plan." },
  { q: "Are prices shown with tax?", a: "Yes. Prices include any sales tax or VAT, so the amount at checkout is the amount you pay." },
];

function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section aria-labelledby="faq-h">
      <h2 id="faq-h" className="text-[16px] font-semibold tracking-[-0.01em] text-white mb-3">Questions</h2>
      <div className="glass-card divide-y divide-white/[0.05] overflow-hidden">
        {FAQS.map((f, i) => (
          <div key={f.q}>
            <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}
              className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-white/[0.015] transition-colors cursor-pointer">
              <span className="text-[14px] font-medium text-white">{f.q}</span>
              <ChevronDown className={`w-4 h-4 text-[var(--text-4)] flex-shrink-0 transition-transform duration-200 ${open === i ? "rotate-180" : ""}`} />
            </button>
            {open === i && <p className="px-5 pb-4 -mt-1 text-[13px] text-[var(--text-3)] leading-relaxed max-w-[75ch]">{f.a}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}
