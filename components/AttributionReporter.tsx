"use client";
// Once someone is signed in, hands the stored arrival (lib/attribution.ts) to
// /api/attribution, which saves it only on an account created in the last two
// days and only if nothing is saved yet. Existing users who sign in again are
// therefore left alone. The stored copy is removed once the server has
// answered either way, so this runs at most once per browser.
import { useEffect } from "react";
import { takeAttribution, clearAttribution } from "@/lib/attribution";
import { getDeviceFingerprint } from "@/lib/fingerprint";

export default function AttributionReporter() {
  useEffect(() => {
    const a = takeAttribution();
    if (!a) return;
    // A friend invite also sends this device's id, for its same-device check
    // (lib/referrals/friend.ts). Null when it cannot be computed.
    const fp = a.invite ? getDeviceFingerprint() : Promise.resolve(null);
    fp.catch(() => null)
      .then(id => fetch("/api/attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { ...a, fp: id } : a),
      }))
      .then(res => { if (res.ok || res.status === 400) clearAttribution(); })
      .catch(() => { /* try again on the next page load */ });
  }, []);
  return null;
}
