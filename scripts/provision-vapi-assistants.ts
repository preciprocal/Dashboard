// scripts/provision-vapi-assistants.ts
// Create or update the 12 saved Vapi assistants that back mock interviews.
//
//   npx tsx --env-file=.env.local scripts/provision-vapi-assistants.ts --dry-run
//   npx tsx --env-file=.env.local scripts/provision-vapi-assistants.ts
//
// Why these live in Vapi rather than in this repo: every call is dialled
// client-side with the public key, so an inline assistant config travels from
// the browser and any cap in it can be edited by a modified client. Referencing
// a saved assistant by id means the browser picks WHICH assistant runs but
// cannot change what that assistant is allowed to do. See
// lib/config/interview-limits.ts.
//
// Why a script rather than the dashboard: twelve assistants x (duration,
// endCallMessage, voice, prompt) is a lot of hand-typed values, and the two
// that matter most - maxDurationSeconds and endCallMessage - are exactly the
// ones a typo makes silently wrong. Here they are DERIVED from
// interview-limits.ts, so the repo and the dashboard cannot disagree at
// creation time. scripts/export-vapi-assistants.ts --check catches drift after.
//
// Idempotent by name: re-running updates in place rather than creating
// duplicates. Existing assistants not in this set are never touched.

import {
  expectedAssistants,
  expectedPanels,
  END_CALL_MESSAGE,
  type InterviewPhase,
  panelSuffix,
  type VoiceAccent,
} from "../lib/config/interview-limits";

const ACCENTS: VoiceAccent[] = ["in", "us"];
const accentName = (accent: VoiceAccent) => (accent === "us" ? "_us" : "");
import { technicalInterviewer, behavioralInterviewer, panelHrInterviewer, panelLeadInterviewer, VOICE_SETS } from "../constants";

const API = "https://api.vapi.ai";
const NAME_PREFIX = "preciprocal";

/** Stable, greppable name. Also the idempotency key. */
const assistantName = (tier: string, phase: InterviewPhase) =>
  `${NAME_PREFIX}-${tier}-${phase}`;

/**
 * Which repo-side assistant a phase is based on.
 *
 * The prompts, voices and transcriber settings still live in constants/index.ts
 * and are pushed up from here. Only the duration and the closing line are
 * computed. That keeps prompt edits reviewable in git even though the
 * dashboard is the runtime source of truth.
 */
function baseFor(phase: InterviewPhase) {
  return phase === "behavioural" || phase === "mixed_behavioural"
    ? behavioralInterviewer
    : technicalInterviewer;
}

async function vapi(key: string, path: string, init?: RequestInit) {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${init?.method ?? "GET"} ${path} -> ${r.status} ${JSON.stringify(body)?.slice(0, 300)}`);
  return body;
}

/**
 * Events we want delivered. Narrow on purpose.
 *
 * Vapi defaults to sending a lot, including every status-update and every
 * transcript fragment. app/api/vapi/webhook ignores anything that is not an
 * end-of-call-report, so subscribing to the rest would be pure noise: real
 * traffic volume, real log volume, and a larger surface for a handler bug to
 * turn into a retry storm.
 */
const SERVER_MESSAGES = ["end-of-call-report"];

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const key = process.env.VAPI_PRIVATE_KEY;
  if (!key) {
    console.error("VAPI_PRIVATE_KEY is not set.");
    process.exit(1);
  }

  // Where Vapi posts the end-of-call report. Defaults to the production app
  // because that is the only deployment Vapi can reach - a localhost URL here
  // would be accepted by the API and then silently fail on every call.
  const webhookBase = process.env.VAPI_WEBHOOK_URL ?? "https://app.preciprocal.com";
  const webhookSecret = process.env.VAPI_WEBHOOK_SECRET;

  // Configured together or not at all. A serverUrl without a secret means Vapi
  // posts reports that the webhook rejects with 401 - cost logging would look
  // configured while recording nothing, which is worse than being obviously
  // unconfigured.
  const server = webhookSecret
    ? { url: `${webhookBase}/api/vapi/webhook`, secret: webhookSecret }
    : null;

  if (!server) {
    console.warn(
      "\n⚠️  VAPI_WEBHOOK_SECRET is not set, so serverUrl is being LEFT OFF these assistants.\n" +
        "   Calls will run and be capped correctly, but no cost will be recorded.\n" +
        "   Set the secret and re-run this script to attach the webhook.\n",
    );
  } else {
    console.log(`\nWebhook: ${server.url}`);
  }

  const existing: Array<{ id: string; name?: string }> = await vapi(key, "/assistant");
  const byName = new Map(existing.filter((a) => a.name).map((a) => [a.name!, a.id]));

  const results: Array<{ envVar: string; id: string; action: string; seconds: number }> = [];

  for (const e of ACCENTS.flatMap((accent) => expectedAssistants(accent).map((x) => ({ ...x, accent })))) {
    const name = assistantName(e.tier, e.phase) + accentName(e.accent);
    const base = baseFor(e.phase);
    const role = base === behavioralInterviewer ? "hr" : "lead";

    const payload = {
      ...base,
      name,
      voice: VOICE_SETS[e.accent][role],
      // The two derived fields. Everything else comes from constants/index.ts.
      maxDurationSeconds: e.expectedMaxDurationSeconds,
      endCallMessage: END_CALL_MESSAGE,
      // Both system prompts instruct the model to "leave 5-10 seconds of
      // silence after they stop", which on a per-minute billed call is paid
      // dead air with nothing ending it. 30s is generous for a candidate
      // thinking through a hard question and still bounds the damage.
      silenceTimeoutSeconds: 30,
      ...(server ? { server, serverMessages: SERVER_MESSAGES } : {}),
    };

    const id = byName.get(name);
    const action = id ? "update" : "create";

    if (dryRun) {
      results.push({ envVar: e.envVar, id: id ?? "(would create)", action, seconds: e.expectedMaxDurationSeconds });
      continue;
    }

    const saved = id
      ? await vapi(key, `/assistant/${id}`, { method: "PATCH", body: JSON.stringify(payload) })
      : await vapi(key, "/assistant", { method: "POST", body: JSON.stringify(payload) });

    results.push({ envVar: e.envVar, id: saved.id, action, seconds: e.expectedMaxDurationSeconds });
  }

  // ── Panel squads (mixed interviews in one call) ──────────────────────────
  // Two members per tier: HR first, who can hand over to the lead and only
  // to the lead; the lead has no way back. Both carry the full interview
  // length (see the duration note in lib/config/interview-limits.ts).
  const existingSquads: Array<{ id: string; name?: string }> = await vapi(key, "/squad");
  const squadByName = new Map(existingSquads.filter((s) => s.name).map((s) => [s.name!, s.id]));
  const panelResults: Array<{ envVar: string; id: string; action: string }> = [];

  // Members: HR and lead in each accent, per tier.
  const memberIds = new Map<string, string>();
  const memberName = (tier: string, who: "hr" | "lead", accent: VoiceAccent) => `${NAME_PREFIX}-${tier}-panel_${who}${accentName(accent)}`;
  for (const p of expectedPanels().filter((x) => x.hr === x.lead)) {
    for (const who of ["hr", "lead"] as const) {
      const name = memberName(p.tier, who, p.hr);
      const payload = {
        ...(who === "hr" ? panelHrInterviewer : panelLeadInterviewer),
        name,
        voice: VOICE_SETS[p.hr][who],
        maxDurationSeconds: p.maxDurationSeconds,
        endCallMessage: END_CALL_MESSAGE,
        silenceTimeoutSeconds: 30,
        ...(server ? { server, serverMessages: SERVER_MESSAGES } : {}),
      };
      const id = byName.get(name);
      if (dryRun) { memberIds.set(name, id ?? "(would create)"); continue; }
      const saved = id
        ? await vapi(key, `/assistant/${id}`, { method: "PATCH", body: JSON.stringify(payload) })
        : await vapi(key, "/assistant", { method: "POST", body: JSON.stringify(payload) });
      memberIds.set(name, saved.id);
    }
  }

  // Squads: one per pair of accents, HR first, one-way handoff to the lead.
  for (const p of expectedPanels()) {
    const leadName = memberName(p.tier, "lead", p.lead);
    const squadName = `${NAME_PREFIX}-${p.tier}-panel${panelSuffix(p.hr, p.lead).toLowerCase()}`;
    const squad = {
      name: squadName,
      members: [
        {
          assistantId: memberIds.get(memberName(p.tier, "hr", p.hr)),
          assistantDestinations: [{
            type: "assistant",
            assistantName: leadName,
            // HR says the handover line herself; nothing extra is spoken.
            message: "",
            description: "Hand the candidate to the technical lead once the behavioural questions are done, or when told it is time to hand over.",
          }],
        },
        { assistantId: memberIds.get(leadName) },
      ],
    };
    const squadId = squadByName.get(squadName);
    const action = squadId ? "update" : "create";
    if (dryRun) { panelResults.push({ envVar: p.envVar, id: squadId ?? "(would create)", action }); continue; }
    const savedSquad = squadId
      ? await vapi(key, `/squad/${squadId}`, { method: "PATCH", body: JSON.stringify(squad) })
      : await vapi(key, "/squad", { method: "POST", body: JSON.stringify(squad) });
    panelResults.push({ envVar: p.envVar, id: savedSquad.id, action });
  }

  console.log(`\nPanel squads: ${panelResults.length}`);
  for (const r of panelResults) console.log(`  ${r.action.padEnd(6)} ${r.envVar}=${r.id}`);

  console.log(`\n${dryRun ? "DRY RUN - nothing written" : "Provisioned"}: ${results.length} assistants\n`);
  for (const r of results) {
    console.log(`  ${r.action.padEnd(6)} ${String(r.seconds / 60).padStart(4)}min  ${r.envVar}`);
  }

  if (!dryRun) {
    console.log("\nAdd these to .env.local and to your hosting environment:\n");
    for (const r of results) console.log(`${r.envVar}=${r.id}`);
    console.log("\nThen run: npx tsx --env-file=.env.local scripts/export-vapi-assistants.ts");
  }
}

main().catch((err) => {
  console.error("\nFailed:", (err as Error).message);
  process.exit(1);
});
