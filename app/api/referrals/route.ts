// app/api/referrals/route.ts
// GET -> { link, code, invited, pending, rewarded, cap, sharerBonus, friendBonus }
//
// The caller's friend invite link and how it is doing (lib/referrals/friend.ts).
// Creates the code on first ask. The optional x-device-id header (from
// lib/fingerprint.ts) is remembered for the same-device check.
import { NextRequest, NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/auth/verify-request";
import { SITE } from "@/lib/seo";
import { inviteLink } from "@/lib/config/referrals";
import { referralSummary } from "@/lib/referrals/friend";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const user = await getAuthedUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const s = await referralSummary(user.supabaseUserId, req.headers.get("x-device-id"));
    return NextResponse.json({ ...s, link: inviteLink(SITE.app, s.code) });
  } catch (e) {
    // Includes 0078 not applied yet: the UI hides itself on any error.
    console.error("❌ referrals:", e);
    return NextResponse.json({ error: "Could not load your invite link." }, { status: 500 });
  }
}
