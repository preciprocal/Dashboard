"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
  ArrowLeft,
  Clock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Code2,
} from "lucide-react";

import { toast } from "sonner";
import { vapi } from "@/lib/vapi.sdk";
import { interviewer, technicalInterviewer, behavioralInterviewer } from "@/constants";
import { createFeedback } from "@/lib/actions/general.action";

// Import the shared panel-name generator so the names match the waiting room.
import { panelFor } from "@/lib/config/interview-personas";
import { NotificationService } from '@/lib/services/notification-services';
import {
  setMicMuted, muteRemoteAudio, startCamera, setCameraEnabled, type CameraHandle,
} from "@/lib/interview/media-controls";
import {
  MIC_NUDGE_AFTER_MS, MIC_NUDGE_REPEAT_MS, MIC_NUDGE_MAX,
  CAMERA_NUDGE_AFTER_MS, CAMERA_NUDGE_LINE, micNudgeLine,
} from "@/lib/interview/device-nudges";
import CodePanel, { type ShareStatus } from "@/components/interview/CodePanel";
import {
  CODE_INTERVIEW_INSTRUCTIONS, DEFAULT_LANGUAGE, codeContextMessage,
  sanitizeCodeSubmission, shouldShare, AUTO_SHARE_INTERVAL_MS, type CodeLanguage,
} from "@/lib/interview/code-submission";
import { createAccumulator, addSample, finalizeMetrics } from "@/lib/interview/camera-metrics";
import type { FaceTracker } from "@/lib/interview/face-tracker";

/** ~3 samples a second: enough for posture and gaze, light on the CPU. */
const CAMERA_SAMPLE_MS = 333;

// The SDK's add-message type predates triggerResponseEnabled, which the API
// accepts. false files the message into the conversation without making the
// interviewer speak, which is what a silent code update or a standing
// instruction needs.
type AddMessage = Parameters<typeof vapi.send>[0] & { triggerResponseEnabled?: boolean };
function sendContext(content: string, triggerResponse: boolean): boolean {
  try {
    vapi.send({
      type: "add-message",
      message: { role: "system", content },
      triggerResponseEnabled: triggerResponse,
    } as AddMessage);
    return true;
  } catch (err) {
    console.warn("Could not send context to the interviewer:", err);
    return false;
  }
}

/** Idle time after the last keystroke before an automatic share is considered. */
const AUTO_SHARE_IDLE_MS = 3_000;

// ─── Types ────────────────────────────────────────────────────────────────────

enum CallStatus {
  INACTIVE  = "INACTIVE",
  CONNECTING = "CONNECTING",
  ACTIVE    = "ACTIVE",
  FINISHED  = "FINISHED",
}

interface SavedMessage {
  role: "user" | "system" | "assistant";
  content: string;
}

interface Message {
  type: string;
  transcriptType?: string;
  role: "user" | "system" | "assistant";
  transcript: string;
}

interface FullScreenInterviewPanelProps {
  interviewId: string;
  userName: string;
  userId: string;
  interviewRole: string;
  /** The real employer when practising for a tracked application. */
  companyName?: string;
  interviewType: "technical" | "behavioral" | "mixed" | "system-design";
  questions: string[];
  technicalQuestions?: string[];
  behavioralQuestions?: string[];
  feedbackId?: string;
  // The `type` prop is gone. It was "generate" | "interview", and the
  // "generate" half drove a separate Vapi WORKFLOW (NEXT_PUBLIC_VAPI_WORKFLOW_ID)
  // that built an interview by voice. Nothing has passed "generate" since
  // interview creation moved to a form; the only call site passed "interview".
  //
  // It is removed rather than left behind because it was not inert: one branch
  // dialled a workflow id that is no longer configured, and the other pushed
  // the user to "/" on call end - the same silent redirect that was removed
  // from the real path for losing people's sessions.
  /**
   * Device choices carried over from the waiting room.
   *
   * Optional so the component still works standalone, but the waiting room
   * always passes them. Without these the panel started every call with all
   * three on, silently undoing whatever the candidate set up on the screen
   * whose entire job was letting them set it up.
   */
  initialVideoOn?: boolean;
  initialAudioOn?: boolean;
  initialSpeakerOn?: boolean;
  /**
   * On-camera feedback, opted into in the waiting room. Off unless the
   * candidate switched it on; when on, a face model runs in this tab and
   * only aggregate numbers are sent with the feedback.
   */
  cameraFeedback?: boolean;
  onExit: () => void;
}

// ─── Portrait ─────────────────────────────────────────────────────────────────
//
// A panelist's face. A portrait image when the persona has one
// (lib/config/interview-personas.ts, `portrait`), otherwise initials on the
// persona's gradient. There is no video: the old <video> pointed into a
// /videos/ folder that never existed, so every tile 404'd back to initials.
// Portraits must match the persona (name, and gender to the en-IN voice).
//
// The speaking state is the ring; the stage adds a glow driven by the real
// voice level (see stageGlowRef in the panel).

type PortraitPersona = {
  name: string;
  avatar: { initials: string; gradient: string };
  portrait?: string;
};

const PORTRAIT_SIZE = {
  stage: "w-36 h-36 sm:w-44 sm:h-44 text-4xl sm:text-5xl",
  small: "w-9 h-9 sm:w-14 sm:h-14 text-[13px] sm:text-lg",
  mini:  "w-9 h-9 text-[13px]",
} as const;

const Portrait = ({
  persona,
  size,
  speaking = false,
}: {
  persona: PortraitPersona;
  size: keyof typeof PORTRAIT_SIZE;
  speaking?: boolean;
}) => {
  const [failed, setFailed] = useState(false);
  const showImage = !!persona.portrait && !failed;
  return (
    <div
      className={`relative ${PORTRAIT_SIZE[size]} rounded-full flex-shrink-0 overflow-hidden flex items-center justify-center font-semibold text-white bg-gradient-to-br ${persona.avatar.gradient} ring-2 transition-[box-shadow,ring-color] duration-200 ${
        speaking ? "ring-blue-400/80 shadow-[0_0_0_4px_rgba(96,165,250,0.15)]" : "ring-white/10"
      }`}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={persona.portrait} alt={persona.name} className="w-full h-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <span className="font-display tracking-tight">{persona.avatar.initials}</span>
      )}
    </div>
  );
};

/** Three bars that move while someone is speaking. */
const VoiceBars = () => (
  <span className="inline-flex items-end gap-[2px] h-3" aria-hidden>
    {[0, 150, 300].map(d => (
      <span key={d} className="w-[3px] rounded-full bg-blue-300 animate-[voicebar_0.9s_ease-in-out_infinite]" style={{ animationDelay: `${d}ms`, height: "100%", transformOrigin: "bottom" }} />
    ))}
  </span>
);

// ─── Exit confirmation dialog ─────────────────────────────────────────────────

const ExitConfirmDialog = ({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) => (
  <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[200] flex items-center justify-center p-4">
    <div className="bg-[var(--bg-surface)] border border-[var(--border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
      <h2 className="text-white font-semibold text-lg mb-2">Leave interview?</h2>
      <p className="text-slate-400 text-sm mb-6 leading-relaxed">
        The interview is still in progress. If you leave now your progress may not be saved.
      </p>
      <div className="flex gap-3">
        <button
          onClick={onCancel}
          className="flex-1 py-2.5 rounded-xl border border-[var(--border)] text-slate-300 text-sm font-medium hover:bg-white/[0.086] transition-colors"
        >
          Stay
        </button>
        <button
          onClick={onConfirm}
          className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-medium transition-colors"
        >
          Leave anyway
        </button>
      </div>
    </div>
  </div>
);

// ─── Main component ───────────────────────────────────────────────────────────

const FullScreenInterviewPanel = ({
  interviewId, userName, userId, interviewRole, companyName, interviewType,
  questions, technicalQuestions, behavioralQuestions, feedbackId,
  initialVideoOn = true, initialAudioOn = true, initialSpeakerOn = true,
  cameraFeedback = false,
  onExit,
}: FullScreenInterviewPanelProps) => {
  const router = useRouter();

  // Seeded from the waiting room. These were hardcoded to true, which threw
  // away the choices made on the screen that exists to make them.
  const [isVideoOn,              setIsVideoOn]              = useState(initialVideoOn);
  const [isAudioOn,              setIsAudioOn]              = useState(initialAudioOn);
  const [isSpeakerOn,            setIsSpeakerOn]            = useState(initialSpeakerOn);
  const [callDuration,           setCallDuration]           = useState(0);
  const [callStatus,             setCallStatus]             = useState<CallStatus>(CallStatus.INACTIVE);
  const [messages,               setMessages]               = useState<SavedMessage[]>([]);
  const [isGeneratingFeedback,   setIsGeneratingFeedback]   = useState(false);
  const [feedbackError,          setFeedbackError]          = useState<string | null>(null);
  const [currentQuestionIndex,   setCurrentQuestionIndex]   = useState(0);
  const [totalQuestions,         setTotalQuestions]         = useState(10);
  const [speakingPersonId,       setSpeakingPersonId]       = useState<string | null>(null);
  const [autoStartAttempted,     setAutoStartAttempted]     = useState(false);
  /** Bumped when getUserMedia resolves, so the attach effect below re-runs. */
  const [cameraReady,            setCameraReady]            = useState(0);
  const [currentInterviewPhase,  setCurrentInterviewPhase]  = useState<"technical" | "behavioral" | null>(null);
  const [showExitConfirm,        setShowExitConfirm]        = useState(false);
  // Set when a session ends with nothing the candidate said. Drives the
  // recovery screen that replaced a silent router.push("/").
  const [wastedReason,           setWastedReason]           = useState<"no_transcript" | "too_short" | null>(null);
  const [refundState,            setRefundState]            = useState<"pending" | "refunded" | "not_needed">("pending");

  // The candidate's own camera, for the self-view tile. Held in a ref rather
  // than state because nothing renders from the handle itself - the <video>
  // element gets the stream imperatively - and putting a MediaStream in state
  // would re-render the whole panel every time a track is toggled.
  const cameraRef        = useRef<CameraHandle | null>(null);
  const selfViewRef      = useRef<HTMLVideoElement>(null);
  const speakerObserver  = useRef<MutationObserver | null>(null);
  // Nudge bookkeeping. Refs, not state: these are read inside a timer and
  // changing them must never trigger a render.
  const micNudgeCount    = useRef(0);
  const micNudgeTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraNudgeDone  = useRef(false);
  const cameraNudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const callStartTime    = useRef<Date | null>(null);
  /** True between call-start and call-end of the current call. */
  const callLive         = useRef(false);
  // Tracks which phase of a mixed interview we are in (1 = behavioral/HR, 2 = technical/Lead)
  const mixedPhase       = useRef<1 | 2>(1);
  // Accumulates messages across both mixed phases so the final transcript is complete
  const allMessagesRef   = useRef<SavedMessage[]>([]);
  // Last transcript we tried to save feedback for, kept so the "Retry" button can resubmit it
  const lastTranscriptRef = useRef<SavedMessage[]>([]);
  // Set when the candidate ends the call themselves. Without it, hanging up
  // during phase 1 of a mixed interview looks identical to phase 1 finishing
  // naturally, and the handoff below immediately dials phase 2 - so pressing
  // "End interview" started another call instead of ending the session.
  const userEndedRef     = useRef(false);
  // createFeedback is not idempotent, and the completion effect below also
  // depends on `messages` - without this, a late transcript event after the
  // call ended would submit the same interview twice.
  const feedbackStartedRef = useRef(false);
  // Held so an unmount during the 1.5s pause between phases cancels the
  // pending phase-2 dial instead of starting a call into a dead component.
  const handoffTimer     = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Graceful wrap-up, scheduled on call-start and cleared on call-end.
  // Deliberately a COURTESY, not the cap: the real limit is
  // maxDurationSeconds on the saved assistant, enforced by Vapi. A user who
  // strips this out gets a call that terminates on endCallMessage instead of
  // winding down, which is worse for them and costs us nothing extra.
  const wrapUpTimer      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWrapUp    = useRef<{ atSeconds: number; instruction: string } | null>(null);
  // ── Panel: a mixed interview as one call, HR then the lead ────────────────
  // True when this call is the saved panel squad rather than the two-call
  // mixed flow. The handoff is Vapi moving the call to the lead; the browser
  // follows it (transfer-update) and asks HR to hand over at her share.
  const panelRef         = useRef(false);
  const pendingPanel     = useRef<{ handOverAtSeconds: number; maxDurationSeconds: number } | null>(null);
  const handOverTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardStopTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Code editor (technical rounds) ────────────────────────────────────────
  // The code lives here, not in CodePanel, so collapsing the panel never
  // loses it and the final buffer reaches createFeedback even if the panel
  // is closed when the call ends.
  const [codeOpen,      setCodeOpen]      = useState(false);
  const [code,          setCode]          = useState("");
  const [codeLanguage,  setCodeLanguage]  = useState<CodeLanguage>(DEFAULT_LANGUAGE);
  const [autoShare,     setAutoShare]     = useState(true);
  const [shareStatus,   setShareStatus]   = useState<ShareStatus>("idle");
  const [lastSharedAt,  setLastSharedAt]  = useState<number | null>(null);
  const lastSentCode    = useRef<string | null>(null);
  const lastSentAt      = useRef<number | null>(null);
  const autoShareTimer  = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read inside Vapi event handlers, whose closures are older than the state.
  const codeRoundRef    = useRef(false);
  const codeSnapshot    = useRef<{ language: CodeLanguage; code: string }>({ language: DEFAULT_LANGUAGE, code: "" });
  useEffect(() => { codeSnapshot.current = { language: codeLanguage, code }; }, [code, codeLanguage]);

  // ── On-camera feedback ────────────────────────────────────────────────────
  // Running counts only (see lib/interview/camera-metrics.ts): no frame and no
  // per-frame sample is kept, so there is nothing to leak even by mistake.
  const [cameraAnalysis, setCameraAnalysis] = useState<"off" | "loading" | "running" | "unavailable">("off");
  const trackerRef      = useRef<FaceTracker | null>(null);
  const trackerLoading  = useRef(false);
  const cameraAcc       = useRef(createAccumulator());
  const isVideoOnRef    = useRef(initialVideoOn);
  useEffect(() => { isVideoOnRef.current = isVideoOn; }, [isVideoOn]);

  // ── Question split, resolved once ─────────────────────────────────────────
  // These arrive populated for mixed interviews now. They used to be undefined
  // in practice: the generator wrote a real technical/behavioural split into
  // interviews.metadata, and toInterview() dropped metadata, so every mixed
  // interview fell through to slicing the flat list down the middle. That is
  // positional rather than semantic - phase one asked whatever happened to sit
  // in the first half, in the HR interviewer's voice.
  //
  // The halving fallback is kept for interviews created before the split was
  // carried through, and for any generator path that does not produce one.
  //
  // Computed here rather than inline in startInterview because the progress
  // counter needs the same numbers. They used to be derived separately, and
  // the counter read `(technicalQuestions?.length || 0) + (behavioralQuestions
  // ?.length || 0)`, which is 0 + 0 - every mixed interview displayed "1 / 0".
  const phaseQuestions = useMemo(() => {
    const all = questions ?? [];
    const behavioral = behavioralQuestions?.length
      ? behavioralQuestions
      : all.slice(0, Math.ceil(all.length / 2));
    const technical = technicalQuestions?.length
      ? technicalQuestions
      : all.slice(Math.ceil(all.length / 2));
    return { all, technical, behavioral };
  }, [questions, technicalQuestions, behavioralQuestions]);


  // The panel for this interview, resolved once.
  //
  // Hoisted out of the memo below because startInterview() needs the same
  // object: the name it sends to Vapi as {{interviewer_name}} has to be the
  // name rendered on the tile. Deriving it separately in each place is exactly
  // how the screen ended up showing one person while the voice introduced
  // itself as another.
  const names = useMemo(() => panelFor(interviewId), [interviewId]);
  const firstName = (userName || "").trim().split(/\s+/)[0] || "there";
  // The titles on the tiles are the titles the interviewers say, so the
  // person introduced on the call is the person on screen.
  const roles = useMemo(() => ({
    hr: "HR Manager", lead: `${interviewRole} Lead`, junior: `Junior ${interviewRole}`,
  }), [interviewRole]);

  // ── Panel - uses the shared generator so names match the waiting room ──────
  const interviewPanel = useMemo(() => {
    const roleNormalized = interviewRole.toLowerCase();
    return [
      {
        id: "hr", name: names.hr.name, role: roles.hr,
        avatar: { initials: names.hr.initials, gradient: "from-pink-500 to-rose-600" }, portrait: names.hr.portrait,
        status: "available", experience: "8+ years", isLead: false, isSpeaking: speakingPersonId === "hr",
      },
      {
        id: "tech_recruiter", name: names.lead.name, role: roles.lead,
        avatar: { initials: names.lead.initials, gradient: "from-blue-500 to-indigo-600" }, portrait: names.lead.portrait,
        status: callStatus === CallStatus.ACTIVE ? "presenting" : "available",
        experience: "12+ years", isLead: true, isSpeaking: speakingPersonId === "tech_recruiter",
      },
      {
        id: "junior", name: names.junior.name, role: roles.junior,
        avatar: {
          initials: names.junior.initials,
          gradient: roleNormalized.includes("developer") ? "from-green-500 to-emerald-600"
            : roleNormalized.includes("designer")  ? "from-purple-500 to-violet-600"
            : roleNormalized.includes("analyst")   ? "from-orange-500 to-amber-600"
            : "from-teal-500 to-cyan-600",
        },
        portrait: names.junior.portrait,
        status: "attentive", experience: "2 years", isLead: false, isSpeaking: speakingPersonId === "junior",
      },
      {
        id: "candidate", name: userName || "Candidate", role: "Interviewee",
        avatar: {
          initials: userName?.charAt(0)?.toUpperCase() || "C",
          gradient: "from-indigo-500 to-purple-600",
        },
        status: callStatus === CallStatus.ACTIVE ? "engaged" : "ready",
        experience: `Applying for: ${interviewRole}`, isCurrentUser: true, isSpeaking: false,
      },
    ];
  }, [names, roles, interviewRole, callStatus, speakingPersonId, userName]);

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handleSpeechStart = useCallback(() => {
    if (currentInterviewPhase === "behavioral")    setSpeakingPersonId("hr");
    else if (currentInterviewPhase === "technical") setSpeakingPersonId("tech_recruiter");
    else {
      const arr = ["tech_recruiter", "hr", "junior"];
      setSpeakingPersonId(arr[Math.floor(Math.random() * arr.length)]);
    }
  }, [currentInterviewPhase]);

  const handleSpeechEnd = useCallback(() => setSpeakingPersonId(null), []);

  const handleMessage = useCallback((message: Message) => {
    if (message.type === "transcript" && message.transcriptType === "final") {
      const newMessage = { role: message.role, content: message.transcript };
      setMessages(prev => [...prev, newMessage]);
      allMessagesRef.current = [...allMessagesRef.current, newMessage];
      if (message.role === "assistant" && message.transcript.includes("?")) {
        setTimeout(() => setCurrentQuestionIndex(prev => Math.min(prev + 1, totalQuestions)), 3000);
      }
    }
  }, [totalQuestions]);

  // ── startInterview: phase is passed explicitly to avoid stale-closure bug ──
  // Previously `currentInterviewPhase` was read from state inside the callback
  // after having just been set - the set is async so the old value was used.
  // Now we resolve the phase synchronously before any setState call and use
  // the local variable everywhere in this invocation.
  const startInterview = useCallback(async (explicitPhase?: "technical" | "behavioral") => {
    setCallStatus(CallStatus.CONNECTING);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());

      if (!interviewId || !userId || !questions || questions.length === 0)
        throw new Error("Missing required interview data");
      if (!vapi)
        throw new Error("VAPI SDK is not initialized");

      // A mixed interview starts as one call with both interviewers when the
      // panel is set up for this plan; otherwise the two-call flow below runs.
      if (interviewType === "mixed" && !explicitPhase) {
        const panelRes = await fetch("/api/interview/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phase: "mixed_panel", hrAccent: names.hr.accent ?? "in", leadAccent: names.lead.accent ?? "in" }),
        });
        const panel = panelRes.ok ? await panelRes.json().catch(() => null) as {
          panel: boolean; squadId?: string; plan?: string; maxDurationSeconds?: number;
          handOverAtSeconds?: number; wrapUpAtSeconds?: number; wrapUpInstruction?: string;
        } | null : null;
        if (panel?.panel && panel.squadId) {
          const behavioural = phaseQuestions.behavioral.map(q => `- ${q}`).join("\n");
          const technical   = phaseQuestions.technical.map(q => `- ${q}`).join("\n");
          if (!behavioural || !technical) throw new Error("No questions available for this session");

          panelRef.current = true;
          mixedPhase.current = 1;
          codeRoundRef.current = false;
          setCurrentInterviewPhase("behavioral");
          pendingWrapUp.current = { atSeconds: panel.wrapUpAtSeconds!, instruction: panel.wrapUpInstruction! };
          // HR's part is her questions, not a fixed share of a long call: about
          // a minute and a half each plus a minute of opening, never later than
          // the server's share.
          const handOverAt = Math.min(panel.handOverAtSeconds!, 60 + 90 * phaseQuestions.behavioral.length);
          pendingPanel.current = { handOverAtSeconds: handOverAt, maxDurationSeconds: panel.maxDurationSeconds! };

          await vapi.start(undefined, {
            metadata: { interviewId, planKey: panel.plan, phase: "mixed_panel" },
            // One set of values for both members, so each has its own names
            // (see panelHrInterviewer in constants/index.ts).
            variableValues: {
              // First name only: what an interviewer would say, and the voice
              // mispronounced full names ("Ash Harle").
              user: firstName,
              company_name: companyName?.trim() || "TechCorp",
              techstack: interviewRole,
              hr_name: names.hr.name,
              hr_first_name: names.hr.name.split(" ")[0],
              hr_role: roles.hr,
              hr_department: "talent acquisition and employee development",
              hr_years: "four years",
              hr_description: "fostering our company culture and ensuring we bring in people who align with our values",
              lead_name: names.lead.name,
              lead_first_name: names.lead.name.split(" ")[0],
              lead_role: roles.lead,
              lead_department: "engineering and infrastructure",
              lead_years: "six years",
              lead_description: "designing scalable systems and mentoring our engineering talent",
              junior_name: names.junior.name,
              junior_role: roles.junior,
              behavioral_questions: behavioural,
              technical_questions: technical,
            },
          }, panel.squadId);
          return;
        }
      }
      panelRef.current = false;

      let resolvedPhase: "technical" | "behavioral" | null = explicitPhase ?? currentInterviewPhase;
      let selectedAgent;
      let questionsToUse: string[] = [];

      if (interviewType === "technical" || interviewType === "system-design") {
        // Lead (tech_recruiter) asks every question
        resolvedPhase  = "technical";
        selectedAgent  = technicalInterviewer;
        questionsToUse = technicalQuestions?.length ? technicalQuestions : phaseQuestions.all;

      } else if (interviewType === "behavioral") {
        // HR asks every question
        resolvedPhase  = "behavioral";
        selectedAgent  = behavioralInterviewer;
        questionsToUse = behavioralQuestions?.length ? behavioralQuestions : phaseQuestions.all;

      } else if (interviewType === "mixed") {
        if (explicitPhase === "technical") {
          // Phase 2: Lead (tech_recruiter) asks the technical half
          resolvedPhase  = "technical";
          selectedAgent  = technicalInterviewer;
          questionsToUse = phaseQuestions.technical;
          mixedPhase.current = 2;
        } else {
          // Phase 1: HR asks the behavioral half first
          resolvedPhase  = "behavioral";
          selectedAgent  = behavioralInterviewer;
          questionsToUse = phaseQuestions.behavioral;
          mixedPhase.current = 1;
        }

      } else {
        selectedAgent  = interviewer || technicalInterviewer;
        questionsToUse = phaseQuestions.all;
      }

      setCurrentInterviewPhase(resolvedPhase);
      // Set synchronously so the call-start handler, which closes over older
      // state, knows whether to brief the interviewer about the editor.
      codeRoundRef.current = resolvedPhase === "technical";

      // ── Resolve the saved assistant server-side ──────────────────────────
      //
      // The duration cap lives on a saved Vapi assistant, not in the payload
      // sent from here. This call trades a phase for an assistant id, and the
      // tier-to-assistant mapping stays on the server: the browser never learns
      // the Premium assistant's id, so it cannot ask for its longer cap.
      //
      // selectedAgent above is now only used to decide WHICH phase we are in.
      // The config that actually runs the call comes from Vapi.
      const sessionPhase =
        interviewType === "mixed"
          ? resolvedPhase === "technical" ? "mixed_technical" : "mixed_behavioural"
          : resolvedPhase === "behavioral" ? "behavioural" : "technical";

      const sessionRes = await fetch("/api/interview/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The speaker's own accent: HR in a behavioural call, the lead otherwise.
        body: JSON.stringify({ phase: sessionPhase, accent: (resolvedPhase === "behavioral" ? names.hr.accent : names.lead.accent) ?? "in" }),
      });
      if (!sessionRes.ok) {
        const { error } = await sessionRes.json().catch(() => ({ error: null }));
        throw new Error(error || "Could not start the interview session");
      }
      const session = (await sessionRes.json()) as {
        assistantId: string;
        plan: string;
        maxDurationSeconds: number;
        wrapUpAtSeconds: number;
        wrapUpInstruction: string;
      };

      pendingWrapUp.current = {
        atSeconds: session.wrapUpAtSeconds,
        instruction: session.wrapUpInstruction,
      };

      if (!selectedAgent) throw new Error("Interviewer configuration not available");
      const formattedQuestions = questionsToUse.map(q => `- ${q}`).join("\n");
      if (!formattedQuestions) throw new Error("No questions available for this session");

      const isBehavioral = resolvedPhase === "behavioral";

      // Phase 2 of a mixed interview is a handoff, not a fresh start. Without
      // this override the second agent opens with the shared greeting
      // ("Hello, how's it going today?"), which reads as the interview
      // restarting from scratch right after the candidate finished a whole
      // behavioral round. Overriding only here leaves single-phase interviews
      // using the agent's normal opener.
      const isMixedHandoff = interviewType === "mixed" && explicitPhase === "technical";

      // Saved assistant by id, not the inline DTO. The DTO's prompts and voice
      // were pushed to these assistants by scripts/provision-vapi-assistants.ts;
      // what cannot travel from here is maxDurationSeconds, which is the point.
      await vapi.start(session.assistantId, {
        // Rides through to the end-of-call-report webhook so each call's cost
        // can be attributed to a tier and phase. Without it a cost row is still
        // written, but it cannot be broken down.
        metadata: {
          interviewId,
          planKey: session.plan,
          phase: sessionPhase,
        },
        ...(isMixedHandoff
          ? {
              firstMessage:
                `Thanks, {{user}}. I'm {{interviewer_name}}, {{interviewer_role}} here at ` +
                `{{company_name}}, and I'll take it from here for the technical part. Ready when you are?`,
            }
          : {}),
        variableValues: {
          questions:              formattedQuestions,
          // THE NAME ON THE TILE. Not a second, parallel name.
          //
          // This used to be a hardcoded pair of strings while the panel tiles
          // were named from a separate hashed list, so the screen showed one
          // person and the voice introduced itself as another. Both now read
          // the same panel, so whoever the candidate is looking at is who is
          // speaking.
          //
          // The voices are Azure en-IN and the prompts say this name aloud
          // during the introduction, so the panel list is Indian names with
          // gender matching the voice. See lib/config/interview-personas.ts.
          interviewer_name:       isBehavioral ? names.hr.name : names.lead.name,
          interviewer_role:       isBehavioral ? roles.hr : roles.lead,
          // Everyone else on screen, introduced by whoever opens the call.
          panel_intro: isBehavioral
            ? `${names.lead.name}, our ${roles.lead}, and ${names.junior.name}, a ${roles.junior}`
            : `${names.hr.name}, our ${roles.hr}, and ${names.junior.name}, a ${roles.junior}`,
          // The real company when practising for a tracked application, so
          // the interviewer says they work where the candidate is interviewing.
          company_name:           companyName?.trim() || "TechCorp",
          department:             isBehavioral ? "talent acquisition and employee development" : "engineering and infrastructure",
          years_at_company:       isBehavioral ? "four years"                     : "six years",
          brief_role_description: isBehavioral
            ? "fostering our company culture and ensuring we bring in people who align with our values"
            : interviewType === "system-design"
              ? "designing large-scale distributed systems and leading our architecture team"
              : "designing scalable systems and mentoring our engineering talent",
          techstack: interviewRole,
          user:      firstName,
        },
      });
    } catch (error) {
      console.error("Interview start error:", error);
      const isMicDenied = error instanceof DOMException && error.name === "NotAllowedError";

      // A failure on the phase-2 dial would otherwise drop the candidate back
      // to the start screen with a completed behavioral round stranded in
      // allMessagesRef and no way to submit it. Score what they did finish
      // rather than throwing the round away.
      const hasCompletedPhase = allMessagesRef.current.length > 0;
      if (hasCompletedPhase) {
        toast.error("Couldn't start the technical round. Scoring the part you completed.");
        setCallStatus(CallStatus.FINISHED);
        return;
      }

      toast.error(
        isMicDenied
          ? "Microphone access is required. Please allow it in your browser and try again."
          : error instanceof Error ? error.message : "Couldn't start the interview. Please try again.",
      );
      setCallStatus(CallStatus.INACTIVE);
    }
  }, [
    interviewId, userId, questions, phaseQuestions, technicalQuestions, behavioralQuestions,
    interviewType, currentInterviewPhase, firstName, interviewRole, companyName, names, roles,
  ]);

  // ── Auto-start ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!autoStartAttempted && questions && questions.length > 0 && userId && interviewId) {
      const timer = setTimeout(() => {
        setAutoStartAttempted(true);
        startInterview();
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [questions, userId, interviewId, autoStartAttempted, startInterview]);

  // ── VAPI events ────────────────────────────────────────────────────────────
  useEffect(() => {
    // Derived from the same split startInterview uses, so the counter and the
    // questions actually asked can no longer disagree.
    if (interviewType === "mixed") {
      setTotalQuestions(phaseQuestions.technical.length + phaseQuestions.behavioral.length);
    } else if ((interviewType === "technical" || interviewType === "system-design") && technicalQuestions?.length) {
      setTotalQuestions(technicalQuestions.length);
    } else if (interviewType === "behavioral" && behavioralQuestions?.length) {
      setTotalQuestions(behavioralQuestions.length);
    } else if (phaseQuestions.all.length) {
      setTotalQuestions(phaseQuestions.all.length);
    }

    const onCallStart = () => {
      setCallStatus(CallStatus.ACTIVE);
      setCurrentQuestionIndex(1);
      callStartTime.current = new Date();
      callLive.current = true;

      // Technical rounds have the editor, so the interviewer is told how to
      // treat shared code. The same text is in the saved assistant's prompt
      // (constants/index.ts); sending it here as well means it applies before
      // the assistants are re-provisioned, and only on rounds with an editor.
      // Silent: it must not make the interviewer speak over its own opener.
      if (codeRoundRef.current) {
        sendContext(CODE_INTERVIEW_INSTRUCTIONS, false);
        // A new call (the second phase, or a restart) has an empty context, so
        // whatever was shared before has to be shareable again.
        lastSentCode.current = null;
        lastSentAt.current = null;
      }

      // Armed from call-start rather than from vapi.start() so the countdown
      // measures CONNECTED time. Mic permission prompts and WebRTC setup can
      // add several seconds, and Vapi bills from connection - counting from the
      // click would fire the wrap-up early and cut the interview short.
      // Panel: ask HR to hand over at her share, and end the call at the
      // full length whatever Vapi does with each member's own cap.
      const panelPlan = panelRef.current ? pendingPanel.current : null;
      if (panelPlan) {
        if (handOverTimer.current) clearTimeout(handOverTimer.current);
        handOverTimer.current = setTimeout(() => {
          if (mixedPhase.current !== 1) return;
          sendContext(
            "Time check, for you only: it is time to hand over. Finish the current exchange, " +
            "then hand the candidate to your colleague for the technical part now. Never mention this message.",
            false,
          );
        }, panelPlan.handOverAtSeconds * 1000);
        if (hardStopTimer.current) clearTimeout(hardStopTimer.current);
        hardStopTimer.current = setTimeout(() => { try { vapi.stop(); } catch { /* already ended */ } },
          (panelPlan.maxDurationSeconds + 20) * 1000);
      }

      const plan = pendingWrapUp.current;
      if (plan) {
        if (wrapUpTimer.current) clearTimeout(wrapUpTimer.current);
        wrapUpTimer.current = setTimeout(() => {
          try {
            // A system message, not a line to read aloud: the model folds the
            // instruction into its own voice. Injecting spoken words would
            // sound like an announcement spliced over the interviewer.
            vapi.send({
              type: "add-message",
              message: { role: "system", content: plan.instruction },
            });
          } catch (err) {
            // Never surfaced. The hard cap on the saved assistant still ends
            // the call on endCallMessage, so a failed wrap-up degrades the
            // ending rather than breaking the session.
            console.warn("Wrap-up prompt failed (hard cap still applies):", err);
          }
        }, plan.atSeconds * 1000);
      }
    };
    const onCallEnd = () => {
      callLive.current = false;
      if (handOverTimer.current) { clearTimeout(handOverTimer.current); handOverTimer.current = null; }
      if (hardStopTimer.current) { clearTimeout(hardStopTimer.current); hardStopTimer.current = null; }
      setCallStatus(CallStatus.FINISHED);
      setSpeakingPersonId(null);
      if (wrapUpTimer.current) {
        clearTimeout(wrapUpTimer.current);
        wrapUpTimer.current = null;
      }
      // Cleared so phase two of a mixed interview cannot inherit phase one's
      // schedule. Its budget is shorter and it re-arms from its own session.
      pendingWrapUp.current = null;
    };

    // Before call-start, an error means the call never connected: say so and
    // go back to the start screen rather than sitting on "Connecting". Once
    // live, the SDK follows an error with call-end, which saves feedback as
    // usual, so only the message is added here.
    const onError = (e: unknown) => {
      console.error("Interview call error:", e);
      if (callLive.current) {
        toast.error("The call connection dropped. Saving what you completed.");
        return;
      }
      toast.error("Couldn't connect the interview call. Check your internet connection and try again.");
      setCallStatus(CallStatus.INACTIVE);
    };

    // The panel handoff: Vapi moved the call from HR to the lead. The screen,
    // the round and the code editor follow it.
    const onPanelMessage = (m: { type?: string }) => {
      if (!panelRef.current || m?.type !== "transfer-update" || mixedPhase.current !== 1) return;
      mixedPhase.current = 2;
      if (handOverTimer.current) { clearTimeout(handOverTimer.current); handOverTimer.current = null; }
      setCurrentInterviewPhase("technical");
      codeRoundRef.current = true;
      lastSentCode.current = null;
      lastSentAt.current = null;
      setTimeout(() => sendContext(CODE_INTERVIEW_INSTRUCTIONS, false), 1500);
    };

    vapi.on("call-start",  onCallStart);
    vapi.on("message",     onPanelMessage);
    vapi.on("call-end",    onCallEnd);
    vapi.on("error",       onError);
    vapi.on("message",     handleMessage);
    vapi.on("speech-start",handleSpeechStart);
    vapi.on("speech-end",  handleSpeechEnd);

    return () => {
      vapi.off("call-start",  onCallStart);
      vapi.off("message",     onPanelMessage);
      vapi.off("call-end",    onCallEnd);
      vapi.off("error",       onError);
      vapi.off("message",     handleMessage);
      vapi.off("speech-start",handleSpeechStart);
      vapi.off("speech-end",  handleSpeechEnd);
    };
  }, [phaseQuestions, technicalQuestions, behavioralQuestions, interviewType, handleMessage, handleSpeechStart, handleSpeechEnd]);

  // ── Duration timer ─────────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setInterval(() => {
      if (callStartTime.current)
        setCallDuration(Math.floor((Date.now() - callStartTime.current.getTime()) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // ── Feedback on completion ─────────────────────────────────────────────────
  // A failure here means the user's completed interview transcript couldn't
  // be saved - never silently redirect away from it. Show a retryable error
  // instead so the user (and their answers) aren't just lost.
  // An on-screen error disappears the moment the tab is closed. A failed
  // interview is exactly the case where the user walks away, so it needs to
  // survive in the feed alongside the successes.
  const notifyInterviewFailed = useCallback(() => {
    if (!userId) return;
    NotificationService.notify(
      userId, 'error', 'Interview feedback could not be saved',
      'Your answers were recorded but the analysis did not complete. Open the interview to try again.',
      { actionUrl: `/interview/${interviewId}/feedback`, actionLabel: 'Retry',
        metadata: { interviewId } },
    );
  }, [userId, interviewId]);

  const generateFeedbackAndRedirect = useCallback(async (msgs: SavedMessage[]) => {
    lastTranscriptRef.current = msgs;
    setIsGeneratingFeedback(true);
    setFeedbackError(null);
    try {
      const { success, feedbackId: id } = await createFeedback({
        interviewId: interviewId!,
        userId: userId!,
        transcript: msgs,
        feedbackId,
        // Null when the editor was never used or left blank, which keeps the
        // feedback for a code-free interview exactly as it was.
        code: sanitizeCodeSubmission(codeSnapshot.current),
        // Aggregate numbers only, and only if the candidate opted in. Null
        // when it was off, unavailable, or too short to say anything.
        cameraMetrics: cameraFeedback ? finalizeMetrics(cameraAcc.current) : null,
      });

      if (success && (id || feedbackId)) {
        // Completing an interview left no trace in the notification feed.
        // Creating one did - "Interview Session Ready" fires from the
        // generator form - so the record showed sessions being set up and
        // never finished. This is the moment there is something to go back to.
        if (userId) {
          NotificationService.notify(
            userId, 'interview', 'Interview complete',
            `Your ${interviewRole} interview has been analysed and your feedback is ready.`,
            { actionUrl: `/interview/${interviewId}/feedback`, actionLabel: 'View feedback',
              metadata: { interviewId } },
          );
        }
        setTimeout(() => {
          setIsGeneratingFeedback(false);
          router.push(`/interview/${interviewId}/feedback`);
        }, 2000);
      } else {
        setIsGeneratingFeedback(false);
        setFeedbackError("We couldn't save your interview feedback. Your answers are safe - please try again.");
        notifyInterviewFailed();
      }
    } catch (error) {
      console.error("Error during feedback generation:", error);
      setIsGeneratingFeedback(false);
      setFeedbackError("We couldn't save your interview feedback. Your answers are safe - please try again.");
      notifyInterviewFailed();
    }
  }, [interviewId, userId, feedbackId, router, interviewRole, notifyInterviewFailed, cameraFeedback]);

  const handleRetryFeedback = () => generateFeedbackAndRedirect(lastTranscriptRef.current);

  useEffect(() => {
    if (callStatus !== CallStatus.FINISHED) return;

    // Phase 1 (behavioral/HR) ended on its own - hand off to Phase 2
    // (technical/Lead). Skipped when the candidate hung up: they asked to stop,
    // so dialling the next agent would override that and start a second call
    // they never agreed to. Also skipped when the technical half is empty,
    // which happens on a mixed interview with a single question - the slice
    // leaves nothing for phase 2, and starting it would throw "No questions
    // available" and strand the phase 1 transcript.
    const canHandOff =
      interviewType === "mixed" &&
      !panelRef.current &&
      mixedPhase.current === 1 &&
      !userEndedRef.current &&
      phaseQuestions.technical.length > 0;

    if (canHandOff) {
      setMessages([]);
      setCurrentQuestionIndex(1);
      setCallStatus(CallStatus.INACTIVE);
      handoffTimer.current = setTimeout(() => startInterview("technical"), 1500);
      return;
    }

    // Guard against re-entry: this effect also depends on `messages`, so a
    // transcript event arriving after the call ended would otherwise fire a
    // second createFeedback for the same interview.
    if (feedbackStartedRef.current) return;
    feedbackStartedRef.current = true;

    // allMessagesRef spans both phases; `messages` is reset at the handoff.
    const transcript = allMessagesRef.current.length > 0 ? allMessagesRef.current : messages;

    // An empty transcript means the candidate was never heard: muted mic,
    // dropped network, or a call that never really connected.
    //
    // This used to be `router.push("/")` - dumped to the dashboard with no
    // explanation and the interview credit already spent. Both halves of that
    // were wrong. They now get told what happened and the credit comes back.
    const candidateSpoke = transcript.some((m) => m.role === "user" && m.content.trim().length > 0);

    if (transcript.length > 0 && candidateSpoke) {
      generateFeedbackAndRedirect(transcript);
    } else {
      setWastedReason(transcript.length === 0 ? "no_transcript" : "too_short");
    }
  }, [callStatus, messages, interviewId, interviewType, phaseQuestions,
      startInterview, generateFeedbackAndRedirect]);

  // Cancel a pending phase-2 dial if the candidate navigates away during the
  // pause between phases, and make sure the call itself is torn down.
  useEffect(() => () => {
    if (handoffTimer.current) clearTimeout(handoffTimer.current);
    if (handOverTimer.current) clearTimeout(handOverTimer.current);
    if (hardStopTimer.current) clearTimeout(hardStopTimer.current);
    try { vapi?.stop(); } catch { /* already stopped */ }
  }, []);

  // Claim the refund as soon as we know the session was wasted, rather than
  // waiting for the candidate to press anything. If they close the tab in
  // frustration - the likely reaction - the credit is already back.
  useEffect(() => {
    if (!wastedReason) return;
    let cancelled = false;

    fetch("/api/interview/abandoned", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ interviewId, reason: wastedReason }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        setRefundState(d?.refunded ? "refunded" : "not_needed");
        if (userId) {
          NotificationService.notify(
            userId, 'error', 'Interview did not record',
            d?.refunded
              ? 'Nothing was captured from that session, so the credit has been returned to your account.'
              : 'Nothing was captured from that session. Contact support if your credit was not returned.',
            { actionUrl: '/interview', actionLabel: 'Try again', metadata: { interviewId } },
          );
        }
      })
      // The screen still tells them it does not count. If the call failed the
      // credit is recoverable by support, and showing an error here would make
      // a bad moment worse for something they cannot act on.
      .catch(() => { if (!cancelled) setRefundState("not_needed"); });

    return () => { cancelled = true; };
  }, [wastedReason, interviewId, userId]);

  // ── Device controls: make the three buttons actually do something ─────────
  //
  // All three used to be decorative. Each of these effects connects one button
  // to the thing it claims to control, and each re-runs on call status too, so
  // a preference set before the call is reapplied once the call exists.

  // Microphone. Vapi owns the published track, so the SDK is the only correct
  // place to mute it.
  useEffect(() => {
    if (callStatus !== CallStatus.ACTIVE) return;
    setMicMuted(vapi, !isAudioOn);
  }, [isAudioOn, callStatus]);

  // Speaker. Muting the rendered audio elements is what actually silences the
  // interviewer; the observer catches elements attached after the button press.
  useEffect(() => {
    speakerObserver.current?.disconnect();
    speakerObserver.current = muteRemoteAudio(!isSpeakerOn);
    return () => { speakerObserver.current?.disconnect(); };
  }, [isSpeakerOn, callStatus]);

  // Camera. Acquired once when the call goes live, then enabled and disabled
  // on the track so toggling is instant and does not re-prompt.
  useEffect(() => {
    let cancelled = false;

    if (callStatus === CallStatus.ACTIVE && !cameraRef.current) {
      startCamera().then((handle) => {
        if (cancelled) { handle?.stop(); return; }
        cameraRef.current = handle;
        setCameraEnabled(handle, isVideoOn);
        setCameraReady(c => c + 1);
      });
    }

    return () => { cancelled = true; };
  }, [callStatus, isVideoOn]);

  // Attach the stream whenever the element and the stream both exist, rather
  // than once inside the acquisition callback above. getUserMedia can resolve
  // before the <video> has mounted - it lives in the candidate's grid cell,
  // which renders on the same transition that acquires the camera - and a
  // one-shot assignment that lands on a null ref fails silently, leaving a
  // black tile with the camera light on. Re-running is cheap and idempotent.
  useEffect(() => {
    const el     = selfViewRef.current;
    const stream = cameraRef.current?.stream;
    if (!el || !stream || el.srcObject === stream) return;
    el.srcObject = stream;
    el.play().catch(() => { /* autoplay blocked; muted, so unlikely */ });
  }, [cameraReady, callStatus, isVideoOn]);

  useEffect(() => {
    setCameraEnabled(cameraRef.current, isVideoOn);
  }, [isVideoOn]);

  // Release the device when the panel goes away. Without this the camera light
  // stays on after the interview ends, which users reasonably read as spying.
  useEffect(() => () => {
    cameraRef.current?.stop();
    cameraRef.current = null;
    trackerRef.current?.close();
    trackerRef.current = null;
  }, []);

  // On-camera feedback: sample the candidate's own camera a few times a
  // second while the call is live. Reads from a detached <video> on the same
  // stream rather than the self-view tile, so hiding the tile (the code
  // editor replaces it on phones) does not pause the measurement.
  //
  // Everything degrades to "unavailable": no camera, permission denied, the
  // model failing to download. The interview itself never depends on this.
  useEffect(() => {
    if (!cameraFeedback || callStatus !== CallStatus.ACTIVE) return;
    const stream = cameraRef.current?.stream;
    if (!stream) {
      // cameraReady bumps when getUserMedia settles; a null handle after
      // that means there is no camera to measure.
      if (cameraReady > 0) setCameraAnalysis("unavailable");
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.play().catch(() => { /* muted; a refusal just means no samples */ });

    const run = () => {
      timer = setInterval(() => {
        const tracker = trackerRef.current;
        // Camera switched off by the candidate: pause rather than count
        // seconds of black frames as "looked away".
        if (!tracker || !isVideoOnRef.current || video.readyState < 2) return;
        addSample(cameraAcc.current, tracker.sample(video, performance.now()));
      }, CAMERA_SAMPLE_MS);
    };

    if (trackerRef.current) {
      setCameraAnalysis("running");
      run();
    } else if (!trackerLoading.current) {
      trackerLoading.current = true;
      setCameraAnalysis("loading");
      import("@/lib/interview/face-tracker")
        .then(({ createFaceTracker }) => createFaceTracker())
        .then((tracker) => {
          trackerLoading.current = false;
          if (!tracker) { setCameraAnalysis("unavailable"); return; }
          trackerRef.current = tracker;
          if (cancelled) return;
          setCameraAnalysis("running");
          run();
        })
        .catch(() => { trackerLoading.current = false; setCameraAnalysis("unavailable"); });
    }

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      video.pause();
      video.srcObject = null;
    };
  }, [cameraFeedback, callStatus, cameraReady]);

  // ── The interviewer notices a muted mic ───────────────────────────────────
  //
  // This is the expensive failure: silence runs the call to its cap, the
  // transcript comes back empty, and the session is spent for nothing. Rather
  // than a toast the candidate is not looking at, the interviewer says it.
  useEffect(() => {
    if (micNudgeTimer.current) { clearTimeout(micNudgeTimer.current); micNudgeTimer.current = null; }

    // Unmuted, or no live call: nothing to say. Leaving the counter alone means
    // someone who mutes repeatedly still gets a decreasing number of reminders
    // rather than a fresh three each time.
    if (isAudioOn || callStatus !== CallStatus.ACTIVE) return;
    if (micNudgeCount.current >= MIC_NUDGE_MAX) return;

    const delay = micNudgeCount.current === 0 ? MIC_NUDGE_AFTER_MS : MIC_NUDGE_REPEAT_MS;

    const schedule = () => {
      micNudgeTimer.current = setTimeout(() => {
        // Re-checked at fire time: the effect's closure was captured when the
        // mute began, and the candidate may have unmuted since.
        if (micNudgeCount.current >= MIC_NUDGE_MAX) return;
        try {
          vapi.say(micNudgeLine(micNudgeCount.current));
          micNudgeCount.current += 1;
        } catch { /* call ended between scheduling and firing */ }
        schedule();
      }, delay);
    };
    schedule();

    return () => {
      if (micNudgeTimer.current) { clearTimeout(micNudgeTimer.current); micNudgeTimer.current = null; }
    };
  }, [isAudioOn, callStatus]);

  // Camera, mentioned once and late. It does not affect scoring, so pressing
  // the point would be nagging about something that does not matter.
  useEffect(() => {
    if (cameraNudgeTimer.current) { clearTimeout(cameraNudgeTimer.current); cameraNudgeTimer.current = null; }
    if (isVideoOn || callStatus !== CallStatus.ACTIVE || cameraNudgeDone.current) return;

    cameraNudgeTimer.current = setTimeout(() => {
      try { vapi.say(CAMERA_NUDGE_LINE); cameraNudgeDone.current = true; } catch { /* call ended */ }
    }, CAMERA_NUDGE_AFTER_MS);

    return () => {
      if (cameraNudgeTimer.current) { clearTimeout(cameraNudgeTimer.current); cameraNudgeTimer.current = null; }
    };
  }, [isVideoOn, callStatus]);

  // ── Sharing code with the interviewer ─────────────────────────────────────
  // Explicit shares make the interviewer respond (that is the point of the
  // button: it should ask about the code). Automatic updates are filed
  // silently and throttled to one per AUTO_SHARE_INTERVAL_MS, so typing never
  // spams the call or makes the interviewer cut in mid-thought.
  const shareCode = useCallback((explicit: boolean) => {
    const snap = codeSnapshot.current;
    const sub = sanitizeCodeSubmission(snap);
    if (!sub || callStatus !== CallStatus.ACTIVE) return;
    const now = Date.now();
    if (!shouldShare({
      code: sub.code, lastSentCode: lastSentCode.current, lastSentAt: lastSentAt.current, now, explicit,
    })) {
      if (explicit) setShareStatus("unchanged");
      return;
    }
    if (sendContext(codeContextMessage(sub, explicit), explicit)) {
      lastSentCode.current = sub.code;
      lastSentAt.current = now;
      setLastSharedAt(now);
      setShareStatus("sent");
    } else if (explicit) {
      setShareStatus("offline");
    }
  }, [callStatus]);

  useEffect(() => {
    if (autoShareTimer.current) { clearTimeout(autoShareTimer.current); autoShareTimer.current = null; }
    if (!autoShare || callStatus !== CallStatus.ACTIVE || !codeRoundRef.current) return;
    if (code.trim().length === 0 || code === lastSentCode.current) return;
    // Wait for a pause in typing, and for the throttle window, whichever is later.
    const sinceLast = lastSentAt.current === null ? Infinity : Date.now() - lastSentAt.current;
    const wait = Math.max(AUTO_SHARE_IDLE_MS, AUTO_SHARE_INTERVAL_MS - sinceLast);
    autoShareTimer.current = setTimeout(() => shareCode(false), wait);
    return () => {
      if (autoShareTimer.current) { clearTimeout(autoShareTimer.current); autoShareTimer.current = null; }
    };
  }, [code, codeLanguage, autoShare, callStatus, shareCode]);

  // Editing after a share makes the "Shared" tick stale.
  useEffect(() => {
    setShareStatus((s) => (s === "idle" || code === lastSentCode.current ? s : "idle"));
  }, [code]);

  // The editor belongs to technical rounds: a technical or system design
  // interview, or the second half of a mixed one.
  const isCodeRound =
    interviewType === "technical" || interviewType === "system-design" ||
    (interviewType === "mixed" && currentInterviewPhase === "technical");

  // ── Controls ───────────────────────────────────────────────────────────────
  // Marked before the status change so the handoff effect above can tell a
  // deliberate hang-up apart from a phase ending naturally. Whatever was said
  // up to this point still goes to feedback via allMessagesRef.
  const handleDisconnect = () => { userEndedRef.current = true; setCallStatus(CallStatus.FINISHED); vapi.stop(); };
  const handleManualStart = () => {
    // Cleared so a restart after hanging up gets the full two-phase flow again,
    // and so the completion effect will submit feedback for the new attempt.
    // allMessagesRef is emptied too: it survives across phases by design, so
    // without this a restart after an aborted attempt would fold the previous
    // transcript into the new interview's feedback.
    userEndedRef.current = false;
    feedbackStartedRef.current = false;
    mixedPhase.current = 1;
    allMessagesRef.current = [];
    // Same for the camera numbers: a fresh attempt is measured fresh.
    cameraAcc.current = createAccumulator();
    setMessages([]);
    setCurrentQuestionIndex(0);
    setAutoStartAttempted(true);
    startInterview();
  };

  // Exit: require confirmation while the interview is live
  const handleExitRequest = () => {
    if (callStatus === CallStatus.ACTIVE) {
      setShowExitConfirm(true);
    } else {
      onExit();
    }
  };
  const handleExitConfirmed = () => {
    vapi.stop();
    setShowExitConfirm(false);
    onExit();
  };

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // ── Layout state ───────────────────────────────────────────────────────────
  // The stage shows one interviewer: whoever spoke last, so it does not go
  // blank between sentences. Before anyone speaks it is the interviewer this
  // phase belongs to.
  const [stageId, setStageId] = useState<string | null>(null);
  useEffect(() => { if (speakingPersonId) setStageId(speakingPersonId); }, [speakingPersonId]);
  const defaultStage = currentInterviewPhase === "behavioral" ? "hr" : "tech_recruiter";
  const panelists    = interviewPanel.filter(p => p.id !== "candidate");
  const self         = interviewPanel.find(p => p.id === "candidate")!;
  const stage        = panelists.find(p => p.id === (stageId ?? defaultStage)) ?? panelists[1];

  // The interviewer's line under the stage, as captions.
  const lastAssistantLine = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant") return messages[i].content;
    return "";
  }, [messages]);

  // Transcript list: newest at the bottom, kept in view.
  const transcriptEnd = useRef<HTMLDivElement>(null);
  useEffect(() => { transcriptEnd.current?.scrollIntoView({ block: "end" }); }, [messages.length]);

  // Voice level drives the stage glow through a CSS variable set directly on
  // the element: volume-level fires many times a second and must not
  // re-render the panel.
  const stageGlowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onVolume = (v: number) => {
      stageGlowRef.current?.style.setProperty("--vl", String(Math.min(1, Math.max(0, v * 1.6))));
    };
    vapi.on("volume-level", onVolume);
    return () => { vapi.off("volume-level", onVolume); };
  }, []);

  const isActive      = callStatus === CallStatus.ACTIVE;
  const questionShown = isActive ? Math.max(1, currentQuestionIndex) : 1;
  const progressPct   = totalQuestions > 0 ? Math.min(100, Math.round((questionShown / totalQuestions) * 100)) : 0;
  const typeLabel     = interviewType === "system-design" ? "System design"
    : interviewType.charAt(0).toUpperCase() + interviewType.slice(1);
  // A two-round interview has two interviewers in one transcript, so their
  // lines are labelled by role there rather than with the current name.
  const nameOf        = (role: SavedMessage["role"]) => role === "user" ? "You"
    : interviewType === "mixed" ? "Interviewer" : stage.name.split(" ")[0];

  const dockButton = (on: boolean) =>
    `w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
      on ? "text-white bg-white/[0.06] hover:bg-white/[0.12]" : "bg-rose-500 text-white hover:bg-rose-400"
    }`;

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="fixed inset-0 bg-[var(--bg)] z-50 flex flex-col overflow-hidden">

      {/* Exit confirmation */}
      {showExitConfirm && (
        <ExitConfirmDialog
          onConfirm={handleExitConfirmed}
          onCancel={() => setShowExitConfirm(false)}
        />
      )}

      {/* Nothing was recorded.
          Replaces a silent router.push("/") that dumped the candidate on the
          dashboard with no explanation and their credit already spent. The
          most common cause by far is a muted microphone, so that is named
          first rather than buried in a list of possibilities. */}
      {wastedReason && (
        <div className="absolute inset-0 z-50 bg-[var(--bg)]/95 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-6 sm:p-8">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-5">
              <MicOff className="w-6 h-6 text-amber-400" />
            </div>

            <h2 className="text-lg sm:text-xl font-bold text-white mb-2">
              We didn&apos;t catch any of your answers
            </h2>
            <p className="text-sm text-slate-400 leading-relaxed mb-5">
              {wastedReason === "no_transcript"
                ? "The session ran, but no audio came through from your side. The usual cause is a muted microphone, or the browser using the wrong input device."
                : "The session ended before you had a chance to answer anything, so there is nothing to give feedback on."}
            </p>

            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 mb-6">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-emerald-300">
                    {refundState === "pending" ? "Returning your credit…" : "This one is on us"}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                    This interview has not been counted against your monthly allowance.
                    Technical problems should not cost you a session.
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <p className="text-xs text-slate-400 leading-relaxed">
                Before trying again: check that your microphone is unmuted here and in your
                operating system, and that the browser has permission to use it.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  onClick={() => { setWastedReason(null); setRefundState("pending"); handleManualStart(); }}
                  className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white transition-opacity hover:opacity-90 cursor-pointer"
                  style={{ background: "var(--accent)" }}
                >
                  Try this interview again
                </button>
                <button
                  onClick={onExit}
                  className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-white/5 text-white border border-white/10 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Back to interviews
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Top bar ───────────────────────────────────────────────────────── */}
      <header className="flex-shrink-0 border-b border-[var(--border)] bg-[var(--bg-surface)]/80 backdrop-blur-xl px-3 sm:px-5 h-14 flex items-center gap-3">
        <button
          onClick={handleExitRequest}
          aria-label="Exit interview"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors flex-shrink-0"
        >
          <ArrowLeft className="w-[18px] h-[18px]" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-white font-medium text-[14px] truncate">
            {interviewRole}{companyName?.trim() ? <span className="text-slate-400 font-normal"> · {companyName}</span> : null}
          </h1>
          <p className="text-slate-500 text-[12px] truncate">{typeLabel} interview</p>
        </div>

        {/* Rounds, for a two-part interview */}
        {interviewType === "mixed" && (
          <div className="hidden md:flex items-center gap-2 text-[12px]">
            {(["behavioral", "technical"] as const).map((ph, i) => {
              const done = ph === "behavioral" && currentInterviewPhase === "technical";
              const now  = currentInterviewPhase === ph || (!currentInterviewPhase && i === 0);
              return (
                <div key={ph} className="flex items-center gap-2">
                  {i > 0 && <span className={`w-6 h-px ${done ? "bg-[var(--accent)]" : "bg-white/15"}`} />}
                  <span className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full ring-1 ring-inset ${
                    now ? "text-white ring-[var(--accent)]/60 bg-[var(--accent)]/15"
                      : done ? "text-slate-300 ring-white/10" : "text-slate-500 ring-white/10"
                  }`}>
                    {done ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <span className={`w-1.5 h-1.5 rounded-full ${now ? "bg-[var(--accent)]" : "bg-white/25"}`} />}
                    {ph === "behavioral" ? "Behavioral" : "Technical"}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-3 sm:gap-4 flex-shrink-0 text-[12.5px] text-slate-400 tabular-nums">
          <div className="hidden sm:flex flex-col items-end gap-1 w-28">
            <span>Question {questionShown} of {totalQuestions}</span>
            <span className="w-full h-1 rounded-full bg-white/[0.08] overflow-hidden">
              <span className="block h-full rounded-full bg-gradient-to-r from-[#6e79d6] to-[#a78bfa] transition-[width] duration-500" style={{ width: `${progressPct}%` }} />
            </span>
          </div>
          {isActive && (
            <>
              <span className="inline-flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" />{formatDuration(callDuration)}</span>
              <span className="inline-flex items-center gap-1.5 text-rose-300">
                <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                <span className="hidden sm:inline">Recording</span>
              </span>
            </>
          )}
        </div>
      </header>

      {/* ── Body: stage (or editor) + side rail ───────────────────────────── */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 p-3 sm:p-4">

        {/* Stage */}
        <section className={`relative flex-1 min-h-0 min-w-0 rounded-2xl overflow-hidden ring-1 ring-inset ring-white/[0.07] bg-[radial-gradient(ellipse_at_50%_35%,rgba(110,121,214,0.14),transparent_65%)] bg-[var(--bg-surface)] ${
          codeOpen && isCodeRound ? "hidden" : "flex"
        } flex-col items-center justify-center px-5 py-8`}>
          <div ref={stageGlowRef} className="relative" style={{ ["--vl" as string]: 0 }}>
            {/* Glow that follows the interviewer's real voice level */}
            <div
              aria-hidden
              className="absolute -inset-6 rounded-full bg-gradient-to-br from-[#6e79d6] to-[#a78bfa] blur-2xl transition-[opacity,transform] duration-150"
              style={{
                opacity: speakingPersonId ? "calc(0.25 + var(--vl) * 0.55)" : 0.12,
                transform: speakingPersonId ? "scale(calc(1 + var(--vl) * 0.18))" : "scale(1)",
              }}
            />
            <Portrait persona={stage} size="stage" speaking={!!speakingPersonId} />
          </div>
          <h2 className="mt-6 text-white text-lg sm:text-xl font-semibold">{stage.name}</h2>
          <p className="text-slate-400 text-[13px] mt-0.5">{stage.role}</p>
          <div className="h-7 mt-2 flex items-center">
            {speakingPersonId ? (
              <span className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[12px] text-blue-200 bg-blue-500/10 ring-1 ring-inset ring-blue-400/25">
                <VoiceBars /> Speaking
              </span>
            ) : isActive ? (
              <span className="text-[12px] text-slate-500">Your turn when they finish</span>
            ) : null}
          </div>

          {/* Captions: the interviewer's latest line */}
          {lastAssistantLine && (
            <p className="mt-6 max-w-2xl text-center text-[15px] sm:text-[17px] leading-relaxed text-slate-200 line-clamp-3">
              &ldquo;{lastAssistantLine}&rdquo;
            </p>
          )}
          {!isActive && !lastAssistantLine && (
            <p className="mt-6 text-[13px] text-slate-500">
              {callStatus === CallStatus.FINISHED ? "Interview complete." : "Connecting you to the panel…"}
            </p>
          )}
        </section>

        {/* Code editor takes the stage in technical rounds */}
        {codeOpen && isCodeRound && (
          <div className="flex-1 min-h-0 min-w-0 flex">
            <CodePanel
              code={code}
              language={codeLanguage}
              onCodeChange={setCode}
              onLanguageChange={setCodeLanguage}
              onShare={() => shareCode(true)}
              onClose={() => setCodeOpen(false)}
              canShare={isActive}
              status={shareStatus}
              lastSharedAt={lastSharedAt}
              autoShare={autoShare}
              onAutoShareChange={setAutoShare}
            />
          </div>
        )}

        {/* Side rail. A strip under the stage on small screens. */}
        <aside className="flex-shrink-0 lg:w-[340px] flex flex-row lg:flex-col gap-3 min-h-0">
          {/* Self view */}
          <div className="relative w-36 sm:w-48 lg:w-full aspect-video flex-shrink-0 rounded-xl overflow-hidden ring-1 ring-inset ring-white/[0.08] bg-[var(--bg-surface)]">
            {isActive && (
              <video
                ref={selfViewRef}
                autoPlay playsInline muted
                className={`absolute inset-0 w-full h-full object-cover scale-x-[-1] transition-opacity duration-300 ${
                  isVideoOn ? "opacity-100" : "opacity-0 pointer-events-none"
                }`}
              />
            )}
            {!(isActive && isVideoOn) && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
                <Portrait persona={self} size="small" />
                {isActive && !isVideoOn && <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-500"><VideoOff className="w-3 h-3" /> Camera off</span>}
              </div>
            )}
            {isActive && cameraAnalysis === "running" && (
              <span className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-black/55 backdrop-blur px-2 py-0.5 text-[10.5px] text-slate-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> On-device feedback
              </span>
            )}
            <div className="absolute bottom-0 inset-x-0 px-2.5 py-1.5 bg-gradient-to-t from-black/75 to-transparent flex items-center gap-1.5">
              <span className="text-[12px] text-white font-medium truncate">You</span>
              {!isAudioOn && <span className="inline-flex items-center px-1 py-0.5 rounded bg-rose-500/90"><MicOff className="w-3 h-3 text-white" /></span>}
            </div>
          </div>

          {/* Panel */}
          <div className="flex-1 lg:flex-none min-w-0 rounded-xl ring-1 ring-inset ring-white/[0.07] bg-[var(--bg-surface)] p-2 sm:p-3">
            <p className="hidden lg:block px-1 pb-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">Panel</p>
            <ul className="flex lg:flex-col gap-1 h-full lg:h-auto items-center lg:items-stretch">
              {panelists.map(p => {
                const talking = speakingPersonId === p.id;
                return (
                  <li key={p.id} className={`flex items-center gap-2.5 rounded-lg px-1.5 lg:px-2 py-1.5 min-w-0 transition-colors ${talking ? "bg-blue-500/10" : ""}`}>
                    <Portrait persona={p} size="mini" speaking={talking} />
                    <div className="hidden sm:block min-w-0 flex-1">
                      <p className={`text-[13px] truncate ${talking ? "text-white" : "text-slate-200"}`}>{p.name}</p>
                      <p className="text-[11.5px] text-slate-500 truncate">{p.role}</p>
                    </div>
                    {talking && <span className="hidden lg:inline-flex"><VoiceBars /></span>}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Transcript (large screens) */}
          <div className="hidden lg:flex flex-col flex-1 min-h-0 rounded-xl ring-1 ring-inset ring-white/[0.07] bg-[var(--bg-surface)]">
            <p className="px-4 pt-3 pb-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">Transcript</p>
            <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3 space-y-2.5">
              {messages.length === 0 ? (
                <p className="text-[12.5px] text-slate-500">What you and the panel say appears here.</p>
              ) : messages.filter(m => m.role !== "system").map((m, i) => (
                <div key={i} className="text-[12.5px] leading-relaxed">
                  <span className={`font-medium ${m.role === "user" ? "text-[#a5adf0]" : "text-slate-300"}`}>{nameOf(m.role)}</span>
                  <span className="text-slate-400"> {m.content}</span>
                </div>
              ))}
              <div ref={transcriptEnd} />
            </div>
          </div>
        </aside>
      </div>

      {/* ── Dock ──────────────────────────────────────────────────────────── */}
      <footer className="flex-shrink-0 px-3 sm:px-4 pb-3 sm:pb-4 flex flex-col items-center gap-2.5">
        {/* States the candidate must act on, stated plainly */}
        {(isActive && (!isAudioOn || !isSpeakerOn || cameraAnalysis === "unavailable")) && (
          <div className="flex flex-wrap items-center justify-center gap-2 text-[12px]">
            {!isAudioOn && (
              <span className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-rose-200 bg-rose-500/15 ring-1 ring-inset ring-rose-400/30">
                <MicOff className="w-3.5 h-3.5" /> You&apos;re muted. Nobody can hear you.
              </span>
            )}
            {!isSpeakerOn && (
              <span className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-amber-200 bg-amber-500/15 ring-1 ring-inset ring-amber-400/30">
                <VolumeX className="w-3.5 h-3.5" /> Speaker off
              </span>
            )}
            {cameraAnalysis === "unavailable" && (
              <span className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-slate-300 bg-white/[0.04] ring-1 ring-inset ring-white/10">
                <VideoOff className="w-3.5 h-3.5" /> Camera feedback unavailable
              </span>
            )}
          </div>
        )}

        {/* Feedback save failed - never silently redirect away from a completed interview */}
        {feedbackError && (
          <div className="w-full max-w-xl bg-red-500/10 rounded-xl p-3 sm:p-4 ring-1 ring-inset ring-red-500/30">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <h4 className="text-red-300 font-medium text-sm">Couldn&apos;t save feedback</h4>
                <p className="text-red-400/70 text-xs">{feedbackError}</p>
                <div className="flex gap-2 mt-3">
                  <button onClick={handleRetryFeedback}
                    className="px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-medium transition-colors">
                    Try again
                  </button>
                  <button onClick={() => router.push("/")}
                    className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-xs font-medium transition-colors">
                    Go home
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 sm:gap-2 p-1.5 rounded-full bg-[var(--bg-surface)]/90 backdrop-blur-xl ring-1 ring-inset ring-white/[0.08] shadow-[0_12px_40px_-12px_rgba(0,0,0,0.6)]">
          {callStatus === CallStatus.INACTIVE && autoStartAttempted ? (
            <button
              onClick={handleManualStart}
              className="h-11 px-6 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-sm transition-colors"
            >
              Start interview
            </button>
          ) : (callStatus === CallStatus.INACTIVE && !autoStartAttempted) || callStatus === CallStatus.CONNECTING ? (
            <span className="h-11 px-6 rounded-full text-white font-medium text-sm inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Connecting
            </span>
          ) : isActive && !isGeneratingFeedback ? (
            <>
              <button onClick={() => setIsAudioOn(!isAudioOn)} aria-label={isAudioOn ? "Mute microphone" : "Unmute microphone"} title={isAudioOn ? "Mute" : "Unmute"} className={dockButton(isAudioOn)}>
                {isAudioOn ? <Mic className="w-[18px] h-[18px]" /> : <MicOff className="w-[18px] h-[18px]" />}
              </button>
              <button onClick={() => setIsVideoOn(!isVideoOn)} aria-label={isVideoOn ? "Turn off camera" : "Turn on camera"} title={isVideoOn ? "Camera off" : "Camera on"} className={dockButton(isVideoOn)}>
                {isVideoOn ? <Video className="w-[18px] h-[18px]" /> : <VideoOff className="w-[18px] h-[18px]" />}
              </button>
              <button onClick={() => setIsSpeakerOn(!isSpeakerOn)} aria-label={isSpeakerOn ? "Mute speaker" : "Unmute speaker"} title={isSpeakerOn ? "Mute speaker" : "Unmute speaker"} className={dockButton(isSpeakerOn)}>
                {isSpeakerOn ? <Volume2 className="w-[18px] h-[18px]" /> : <VolumeX className="w-[18px] h-[18px]" />}
              </button>
              {isCodeRound && (
                <button
                  onClick={() => setCodeOpen(!codeOpen)}
                  aria-label={codeOpen ? "Hide code editor" : "Open code editor"}
                  aria-pressed={codeOpen}
                  className={`h-11 px-4 rounded-full inline-flex items-center gap-2 text-sm font-medium transition-colors ${
                    codeOpen ? "bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white" : "text-white bg-white/[0.06] hover:bg-white/[0.12]"
                  }`}
                >
                  <Code2 className="w-[18px] h-[18px]" /><span className="hidden sm:inline">Code</span>
                </button>
              )}
              <span className="w-px h-6 bg-white/10 mx-0.5" aria-hidden />
              <button
                onClick={handleDisconnect}
                aria-label="End interview"
                className="h-11 px-4 sm:px-5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors"
              >
                <PhoneOff className="w-[18px] h-[18px]" /><span className="hidden sm:inline">End interview</span>
              </button>
            </>
          ) : isGeneratingFeedback ? (
            <span className="h-11 px-6 rounded-full text-white font-medium text-sm inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Preparing your feedback
            </span>
          ) : (
            <span className="h-11 px-6 rounded-full text-slate-300 text-sm inline-flex items-center">Interview complete</span>
          )}
        </div>
      </footer>
    </div>
  );
};

export default FullScreenInterviewPanel;
