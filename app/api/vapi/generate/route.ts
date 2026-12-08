// app/api/vapi/generate/route.ts
import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { supabaseAdmin } from "@/supabase/admin";
import { getAuthedUser } from "@/lib/auth/verify-request";
import { checkUsage, checkAndIncrementUsage } from "@/lib/ai/usage-guard";
import { getRandomInterviewCover } from "@/lib/utils";
import { getUserAIContext, buildUserContextPrompt } from "@/lib/ai/user-context";
import { loadPracticeApplication, loadOwnDebriefQuestions, practicePrompt, type PracticeApplication } from "@/lib/interview/practice-context";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

interface FunctionCall { name: string; parameters: GenerateInterviewParams; }
interface Message { function_call?: FunctionCall; }
interface VapiRequest { message: Message; }
interface GenerateInterviewParams { role: string; level: string; type: 'technical' | 'behavioural' | 'mixed' | 'system-design'; techstack: string | string[]; amount: number; jobDescription?: string; skipUsageIncrement?: boolean;
  /** Practise for this tracked application: its company, stage and posting. Loaded server-side, owner only. */
  applicationId?: string; }

function parseQuestionsFromResponse(response: string): string[] {
  try {
    const cleaned = response.replace(/```json\s*/g, "").replace(/```\s*/g, "").replace(/^\s*\[/, "[").replace(/\]\s*$/, "]").trim();
    return JSON.parse(cleaned) as string[];
  } catch {
    return response.split("\n").map(l => l.trim()).filter(l => l.length > 0 && !l.includes("```") && !l.includes("[") && !l.includes("]"))
      .map(l => l.replace(/^["']|["']$/g, "").replace(/^-\s*/, "").replace(/^\d+\.\s*/, "").trim()).filter(l => l.length > 10);
  }
}

function buildEnhancedPrompt(type: string, amount: number, role: string, level: string, techstackString: string, userContext: string): string {
  const base = `CRITICAL REQUIREMENTS:
- Generate exactly ${amount} high-quality questions
- Adapt difficulty to ${level} level
- Use conversational, non-mechanical language
- Return as a clean JSON array: ["Question 1", "Question 2", ...]
- Do not use "/" or "*" or special characters

${userContext ? `${userContext}\nIMPORTANT: Use the candidate's resume, transcript, and background above to personalise questions. Reference their specific experience, projects, and skills where possible.\n` : ''}`;

  if (type === "technical") {
    return `${base}
Generate ${amount} technical interview questions for a ${level} ${role} position.
FOCUS: Core concepts of ${techstackString}, problem-solving, system design (mid/senior), debugging, real-world challenges.
${userContext ? 'Tailor questions to the specific technologies and projects mentioned in their resume/transcript.' : ''}`;
  }
  if (type === "behavioural") {
    return `${base}
Generate ${amount} behavioral interview questions for a ${level} ${role} position.
FOCUS: Communication, teamwork, leadership, conflict resolution, motivation, adaptability.
Start with warm greeting questions. Use STAR-compatible questions.
${userContext ? 'Reference specific roles, companies, or experiences from their resume when forming questions.' : ''}
IMPORTANT: No technical content - behavioral only.`;
  }
  if (type === "system-design") {
    return `${base}
Generate ${amount} system design interview questions for a ${level} ${role} position.
FOCUS: Distributed systems, scalability trade-offs, database design, API design, microservices, load balancing, caching, CDN, message queues, CAP theorem, consistency vs availability.
Include real-world design scenarios such as: design a URL shortener, design a real-time chat system, design a distributed cache, design a notification service, design a rate limiter.
Tech context: ${techstackString}.
${userContext ? 'Reference specific technologies and experience from their resume when forming system design questions.' : ''}
Questions should require the candidate to discuss trade-offs, failure modes, capacity estimation, and architectural decisions.`;
  }
  return `${base}
Generate ${amount} mixed interview questions for a ${level} ${role} position.
Start with 2-3 warm-up questions, then mix technical (${techstackString}) and behavioral.
${userContext ? 'Personalise questions based on their actual experience and academic background.' : ''}`;
}

async function generateQuestions(prompt: string, temperature = 0.7): Promise<string[]> {
  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    max_tokens: 2048,
    temperature,
    messages: [
      { role: 'system', content: 'You are an expert interview question generator. Return ONLY a valid JSON array of strings. No markdown, no preamble.' },
      { role: 'user', content: prompt },
    ],
  });
  const text = completion.choices[0]?.message?.content?.trim() ?? '[]';
  return parseQuestionsFromResponse(text);
}

export async function POST(req: NextRequest) {
  try {
    // Called directly by the client (components/InterviewGeneratorForm.tsx),
    // not by Vapi's own servers - the "Vapi function_call" request shape is
    // just this route's historical wire format. A real signed-in session is
    // required; the identity used for saving/rate-limiting always comes from
    // the verified session, never from a client-supplied field.
    const authedUser = await getAuthedUser(req);
    if (!authedUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { userId, supabaseUserId } = authedUser;

    const usageCheck = await checkUsage(userId, 'interviews');
    if (!usageCheck.allowed) {
      return NextResponse.json(
        { result: { success: false, message: usageCheck.message } },
        { status: 403 },
      );
    }

    const body = await req.json() as VapiRequest;
    const { message } = body;
    const { function_call } = message;
    if (!function_call) return NextResponse.json({ error: "No function call provided" }, { status: 400 });

    const { name, parameters } = function_call;

    switch (name) {
      case "generate_interview": {
        const { role, level, type, techstack, amount, skipUsageIncrement, applicationId } = parameters;
        let { jobDescription } = parameters;

        // A specific application: read it ourselves rather than trusting the
        // client's company or stage, and only if it belongs to this user.
        let practiceApp: PracticeApplication | null = null;
        let practiceContext = '';
        if (typeof applicationId === 'string' && applicationId) {
          practiceApp = await loadPracticeApplication(supabaseUserId, applicationId);
          if (practiceApp) {
            if (!jobDescription?.trim() && practiceApp.jobDescription) jobDescription = practiceApp.jobDescription;
            const debriefQs = await loadOwnDebriefQuestions(supabaseUserId, practiceApp.company);
            practiceContext = practicePrompt(practiceApp, debriefQs);
          }
        }
        const techstackString = Array.isArray(techstack) ? techstack.join(", ") : techstack;

        // ── Fetch user context for personalised questions ──
        let userContextPrompt = '';
        try {
          const ctx = await getUserAIContext(userId);
          userContextPrompt = buildUserContextPrompt(ctx);
          if (userContextPrompt) console.log(`✅ User context loaded for ${userId} (resume: ${!!ctx.resumeText}, transcript: ${!!ctx.transcriptText})`);
        } catch (err) {
          console.warn('⚠️ Failed to load user context (non-blocking):', err);
        }

        // Add job description to context if provided
        if (jobDescription) {
          userContextPrompt += `\nJOB DESCRIPTION:\n${jobDescription.substring(0, 2000)}\n`;
        }
        if (practiceContext) userContextPrompt += `\n${practiceContext}\n`;

        let technicalQuestions: string[] = [];
        let behavioralQuestions: string[] = [];

        if (type === "technical") {
          const prompt = buildEnhancedPrompt("technical", amount, role, level, techstackString, userContextPrompt);
          technicalQuestions = await generateQuestions(prompt, 0.7);
          if (technicalQuestions.length < amount) {
            const extra = await generateQuestions(`Generate ${amount - technicalQuestions.length} additional technical questions for ${level} ${role} on ${techstackString}. Return JSON array.`, 0.8);
            technicalQuestions = [...technicalQuestions, ...extra];
          }
        } else if (type === "behavioural") {
          const prompt = buildEnhancedPrompt("behavioural", amount, role, level, techstackString, userContextPrompt);
          behavioralQuestions = await generateQuestions(prompt, 0.6);
          if (behavioralQuestions.length < amount) {
            const extra = await generateQuestions(`Generate ${amount - behavioralQuestions.length} additional behavioral questions for ${level} ${role}. Return JSON array.`, 0.7);
            behavioralQuestions = [...behavioralQuestions, ...extra];
          }
        } else if (type === "system-design") {
          const prompt = buildEnhancedPrompt("system-design", amount, role, level, techstackString, userContextPrompt);
          technicalQuestions = await generateQuestions(prompt, 0.7);
          if (technicalQuestions.length < amount) {
            const extra = await generateQuestions(`Generate ${amount - technicalQuestions.length} additional system design questions for ${level} ${role}. Return JSON array.`, 0.8);
            technicalQuestions = [...technicalQuestions, ...extra];
          }
        } else if (type === "mixed") {
          const techCount = Math.ceil(amount * 0.6);
          const behavCount = amount - techCount;
          const [techQ, behavQ] = await Promise.all([
            generateQuestions(buildEnhancedPrompt("technical", techCount, role, level, techstackString, userContextPrompt), 0.7),
            generateQuestions(buildEnhancedPrompt("behavioural", behavCount, role, level, techstackString, userContextPrompt), 0.6),
          ]);
          technicalQuestions = techQ;
          behavioralQuestions = behavQ;

          // HR opens the panel, so her first question is the usual opener. Only
          // one, and worded for any role: three stock questions (one assuming
          // "software development") overfilled HR's share of a short call.
          const opener = "Tell me a bit about yourself and what drew you to this role.";
          if (!behavioralQuestions.some(bq => /tell me (a bit )?about yourself/i.test(bq))) {
            behavioralQuestions.unshift(opener);
          }
          // The opener counts toward the number the candidate chose, so three
          // questions means three, not three plus the opener.
          behavioralQuestions = behavioralQuestions.slice(0, Math.max(1, behavCount));
        }

        const allQuestions = [...behavioralQuestions, ...technicalQuestions];

        const interview = {
          role, type, level,
          techstack: Array.isArray(techstack) ? techstack : techstack.split(",").map((t: string) => t.trim()),
          questions: allQuestions,
          technicalQuestions, behavioralQuestions,
          questionCounts: { total: allQuestions.length, technical: technicalQuestions.length, behavioral: behavioralQuestions.length },
          interviewMetadata: {
            hasGreetingQuestions: behavioralQuestions.some(q => q.toLowerCase().includes("tell me about yourself") || q.toLowerCase().includes("why should we hire")),
            techStackCoverage: techstackString,
            difficultyLevel: level,
            estimatedDuration: allQuestions.length * 3,
            personalisedWithResume: !!userContextPrompt,
          },
          userId,
          finalized: true,
          coverImage: getRandomInterviewCover(),
          createdAt: new Date().toISOString(),
        };

        const { data: row, error: insertError } = await supabaseAdmin
          .from("interviews")
          .insert({
            user_id: supabaseUserId,
            role: interview.role,
            type: interview.type,
            level: interview.level,
            // The voice interviewer introduces itself as working here.
            company: practiceApp?.company || null,
            techstack: interview.techstack,
            finalized: interview.finalized,
            questions: interview.questions,
            metadata: {
              technicalQuestions: interview.technicalQuestions,
              behavioralQuestions: interview.behavioralQuestions,
              questionCounts: interview.questionCounts,
              interviewMetadata: interview.interviewMetadata,
              coverImage: interview.coverImage,
              ...(practiceApp ? { applicationId: practiceApp.id, stage: practiceApp.status } : {}),
            },
          })
          .select("id")
          .single();
        if (insertError) throw insertError;

        // "mixed" interviews make two separate calls to this route (technical
        // + behavioral companion) that together represent one logical
        // interview session - only the primary call should draw down quota.
        if (!skipUsageIncrement) await checkAndIncrementUsage(userId, 'interviews');

        let successMessage = "";
        if (type === "technical") successMessage = `Generated ${technicalQuestions.length} technical questions for ${level} ${role} covering ${techstackString}.`;
        else if (type === "behavioural") successMessage = `Generated ${behavioralQuestions.length} behavioral questions for ${level} ${role}.`;
        else if (type === "system-design") successMessage = `Generated ${technicalQuestions.length} system design questions for ${level} ${role}.`;
        else successMessage = `Generated ${allQuestions.length} balanced questions (${technicalQuestions.length} technical, ${behavioralQuestions.length} behavioral) for ${level} ${role}.`;

        return NextResponse.json({
          result: {
            success: true,
            message: `${successMessage} The interview has been created and saved.`,
            interview: { ...interview, id: row.id },
          },
        });
      }

      default:
        return NextResponse.json({ error: "Unknown function" }, { status: 400 });
    }
  } catch (error) {
    console.error("Function call error:", error);
    return NextResponse.json({ result: { success: false, message: "Error generating interview questions. Please try again." } }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ success: true, data: "Interview generation endpoint (OpenAI)" }, { status: 200 });
}