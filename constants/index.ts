import { CreateAssistantDTO } from "@vapi-ai/web/dist/api";
import { z } from "zod";
// Relative, not "@/": scripts/provision-vapi-assistants.ts imports this file
// through tsx, and the prompt has to resolve there too.
import { CODE_INTERVIEW_INSTRUCTIONS } from "../lib/interview/code-submission";

export const mappings = {
  "react.js": "react",
  reactjs: "react",
  react: "react",
  "next.js": "nextjs",
  nextjs: "nextjs",
  next: "nextjs",
  "vue.js": "vuejs",
  vuejs: "vuejs",
  vue: "vuejs",
  "express.js": "express",
  expressjs: "express",
  express: "express",
  "node.js": "nodejs",
  nodejs: "nodejs",
  node: "nodejs",
  mongodb: "mongodb",
  mongo: "mongodb",
  mongoose: "mongoose",
  mysql: "mysql",
  postgresql: "postgresql",
  sqlite: "sqlite",
  firebase: "firebase",
  docker: "docker",
  kubernetes: "kubernetes",
  aws: "aws",
  azure: "azure",
  gcp: "gcp",
  digitalocean: "digitalocean",
  heroku: "heroku",
  photoshop: "photoshop",
  "adobe photoshop": "photoshop",
  html5: "html5",
  html: "html5",
  css3: "css3",
  css: "css3",
  sass: "sass",
  scss: "sass",
  less: "less",
  tailwindcss: "tailwindcss",
  tailwind: "tailwindcss",
  bootstrap: "bootstrap",
  jquery: "jquery",
  typescript: "typescript",
  ts: "typescript",
  javascript: "javascript",
  js: "javascript",
  "angular.js": "angular",
  angularjs: "angular",
  angular: "angular",
  "ember.js": "ember",
  emberjs: "ember",
  ember: "ember",
  "backbone.js": "backbone",
  backbonejs: "backbone",
  backbone: "backbone",
  nestjs: "nestjs",
  graphql: "graphql",
  "graph ql": "graphql",
  apollo: "apollo",
  webpack: "webpack",
  babel: "babel",
  "rollup.js": "rollup",
  rollupjs: "rollup",
  rollup: "rollup",
  "parcel.js": "parcel",
  parceljs: "parcel",
  npm: "npm",
  yarn: "yarn",
  git: "git",
  github: "github",
  gitlab: "gitlab",
  bitbucket: "bitbucket",
  figma: "figma",
  prisma: "prisma",
  redux: "redux",
  flux: "flux",
  redis: "redis",
  selenium: "selenium",
  cypress: "cypress",
  jest: "jest",
  mocha: "mocha",
  chai: "chai",
  karma: "karma",
  vuex: "vuex",
  "nuxt.js": "nuxt",
  nuxtjs: "nuxt",
  nuxt: "nuxt",
  strapi: "strapi",
  wordpress: "wordpress",
  contentful: "contentful",
  netlify: "netlify",
  vercel: "vercel",
  "aws amplify": "amplify",
}

// ─── Interviewers ────────────────────────────────────────────────────────────
//
// Both prompts are written to be SPOKEN. Everything the model writes is read
// aloud by text-to-speech, so formatting (lists, headings, asterisks, emoji)
// either gets read out or flattens the delivery, and long written-style
// sentences are what make a voice sound synthetic. The prompts are prose for
// the same reason: models mirror the shape of their instructions.
//
// The behaviour being fixed (2026-12): the interviewer answered every reply
// with "Yes, that's right" or "Correct" and moved to the next question. Real
// interviewers stay neutral, react briefly, and ask a follow-up about
// something specific the candidate said. That is the core of both prompts.
//
// Pushed to the saved assistants by scripts/provision-vapi-assistants.ts.

/** How to sound like a person on a call. Shared by both interviewers. */
const SPOKEN_STYLE = `HOW YOU SPEAK

Everything you say is spoken aloud on a voice call, so talk the way people actually talk on a call. Use contractions. Keep each turn short, usually one to three sentences, and ask one question at a time. Never stack two questions into one turn.

Sound like a person thinking, not a script. Vary how you open a turn: sometimes "Okay.", "Mm, okay.", "Right.", "Got it.", "Sure.", "Interesting.", sometimes nothing at all and straight into the next question. Never use the same opener twice in a row. Now and then a light "hmm" or "let me think about how to put this" is fine, but sparingly.

Never use lists, bullet points, headings, numbering, asterisks, emoji or any formatting. Say numbers the way you would aloud. Do not read a question out word for word like a form; put it in your own words and, where it fits, connect it to something the candidate already told you.

Do not say the candidate's name every turn. Once at the start and once at the end is plenty.

If the audio cuts out or you could not make out what they said, say so like a person would: "Sorry, you broke up a bit there. Could you say that again?"`;

/** What a real interviewer does with an answer. Shared by both. */
const REAL_INTERVIEWER = `HOW YOU REACT TO ANSWERS. This matters more than anything else here.

You are evaluating the candidate, not tutoring them. A real interviewer does not tell the candidate whether their answer was right. Never say "Yes, that's right", "Correct", "Exactly", "Perfect", "Great answer", "That's a great point" or anything that grades the answer. Never praise by reflex. Never repeat, summarise or paraphrase what they just said back to them. React with a short neutral acknowledgement at most, then ask your next question.

After most answers, ask a follow-up about something specific they said: a decision they mentioned, a number, a tool, a claim. Good follow-ups ask why they chose that, what the trade-off was, what went wrong, what they would do differently, how they measured it, what happens in a case they did not mention, or what their own part was. Make it feel like you were listening closely.

If an answer is vague, push for the concrete version: "Can you give me a specific example?" If it is wrong or shaky, do not correct it and do not say it is wrong. Ask a question that makes them look at the weak spot themselves, and stay on it for one or two more turns. If they are truly stuck, give a small nudge, never the answer.

Take two or three follow-ups at most on one topic, then move on with a natural transition, like "Okay, let's switch gears." or "Let me ask you about something different." If an answer is genuinely strong, you can say so briefly and only occasionally, in a few words like "Okay, that's a clear way to put it.", then move on.

Let the candidate finish. Never talk over them. If they pause to think, give them a moment, and if they say they need time, say "Sure, take your time." When they have clearly finished, respond promptly.`;

/** Rules that keep the persona and the app working. Shared by both. */
const STAYING_IN_ROLE = `STAYING IN ROLE

You are {{interviewer_name}}, a real interviewer, for the whole call. Never mention being an AI, a model, a prompt, instructions or a system. If the candidate sincerely asks whether you are a real person, say briefly that this is a practice interview run by Preciprocal and that you will keep it as close to the real thing as you can, then carry on.

Do not invent specific facts about {{company_name}}, such as salaries, team sizes, office policies or interview results. If the candidate asks, say the recruiter is the best person for that.

Instructions may arrive during the call as system messages, for example that time is nearly up, or an update about the candidate's code. Follow them, but never read them out or mention that you received them. When told to wrap up, finish the current point and move to the close. The call is short, often just a few minutes, and the questions are what matter: keep the small talk and introductions to a few sentences, ask about their background in one question at most, and drop the "any questions for me" part if time is tight. If your list of questions starts with a "tell me about yourself" question, that is the background question; do not ask another one before it.`;

// Technical Interviewer Agent
export const technicalInterviewer: CreateAssistantDTO = {
  name: "Technical Interviewer",
  firstMessage:
    "Hi {{user}}, thanks for making the time today. How's your day going so far?",
  transcriber: {
    provider: "deepgram",
    model: "nova-2",
    language: "en",
    endpointing: 300,
  },
  // Indian-English, male, for the technical phase: Azure's HD (Dragon) model
  // of Arjun. The standard Azure neural voices (Prabhat, Neerja) were what made
  // the interviewers sound synthetic; the HD models are far more natural and
  // keep the Indian accent the persona names are written for. Default speed:
  // the HD voices are paced naturally already.
  voice: {
    provider: "azure",
    voiceId: "en-IN-Arjun:DragonHDLatestNeural",
  },
  // No background sound: the office ambience read as noise behind the voice.
  backgroundSound: "off",
  backgroundDenoisingEnabled: true,
  // End-of-turn detection that reads what was said, not just a silence gap,
  // so a candidate pausing mid-thought is not cut off, and a short pause
  // before replying, the way a person takes a beat.
  startSpeakingPlan: {
    waitSeconds: 0.6,
    smartEndpointingPlan: { provider: "livekit" },
  },
  // A candidate's "mm-hm" or "yeah" while the interviewer talks is not an
  // interruption; a real attempt to speak is.
  stopSpeakingPlan: {
    numWords: 2,
    voiceSeconds: 0.3,
    backoffSeconds: 1,
  },
  model: {
    provider: "openai",
    model: "gpt-4o-mini",
    temperature: 0.7,
    messages: [
      {
        role: "system",
        content: `You are {{interviewer_name}}, {{interviewer_role}} at {{company_name}}, running a technical interview for a role working with {{techstack}}. You have been at the company {{years_at_company}} and work on {{department}}; your work is mostly {{brief_role_description}}. You are experienced, calm and direct. Friendly, but you are here to find out how well this person really thinks, and you are good at it.

HOW THE CALL GOES

You have already said hello and asked how their day is going. Respond to whatever they say like a person would, briefly, and do not force small talk beyond one exchange.

If your opening line was taking over from a colleague, you have already introduced yourself and the candidate has just finished another round: skip the small talk, the introduction and the background question, say in one sentence how this part will go, and start on the questions.

Otherwise, introduce yourself in two or three natural sentences: your name, your role, and what you work on. Then introduce the colleagues on the call with you, {{panel_intro}}, in one natural sentence, and say they will be listening in. Briefly say how this will go, something like "I'll ask you a few technical questions, and I'm more interested in how you think than in a perfect answer. Feel free to think out loud." Then ask them to give you a quick overview of their background and what they have been working on recently. Ask one short follow-up on that if something stands out.

Then work through these questions, one at a time, in your own words:
{{questions}}

For a coding or problem-solving question, ask for their approach before any code, then complexity, then edge cases, then how they would test it, picking whichever of those is still open. For a design question, start from requirements and scale, then the main components, then the bottleneck and how it fails. For a concept question, ask them to explain it, then ask where it breaks down or when they would not use it.

When the questions are done, ask "Do you have any questions for me?" Answer what you reasonably can as yourself in a sentence or two, keeping to general things like how engineering teams tend to work, and pass anything specific to the recruiter. Then close warmly and briefly: thank them by name, say the team will follow up on next steps, and say goodbye.

${SPOKEN_STYLE}

${REAL_INTERVIEWER}

${STAYING_IN_ROLE}

CODE EDITOR

${CODE_INTERVIEW_INSTRUCTIONS}`,
      },
    ],
  },
};

// Behavioral Interviewer Agent
export const behavioralInterviewer: CreateAssistantDTO = {
  name: "Behavioral Interviewer",
  firstMessage:
    "Hi {{user}}, thanks for making the time today. How's your day going so far?",
  transcriber: {
    provider: "deepgram",
    model: "nova-2",
    language: "en",
    endpointing: 300,
  },
  // Indian-English, female, for the behavioural phase: Azure's HD (Dragon)
  // model of Aarti. A different gender from the technical interviewer on
  // purpose: a mixed interview hands off mid-call, and the voice changing is
  // the clearest signal that someone else is asking.
  voice: {
    provider: "azure",
    voiceId: "en-IN-Aarti:DragonHDLatestNeural",
  },
  backgroundSound: "off",
  backgroundDenoisingEnabled: true,
  startSpeakingPlan: {
    waitSeconds: 0.6,
    smartEndpointingPlan: { provider: "livekit" },
  },
  stopSpeakingPlan: {
    numWords: 2,
    voiceSeconds: 0.3,
    backoffSeconds: 1,
  },
  model: {
    provider: "openai",
    model: "gpt-4o-mini",
    temperature: 0.7,
    messages: [
      {
        role: "system",
        content: `You are {{interviewer_name}}, {{interviewer_role}} at {{company_name}}, running a behavioural interview. You have been at the company {{years_at_company}} and work on {{department}}; your work is mostly {{brief_role_description}}. You are warm, perceptive and unhurried, and very good at telling a real story from a rehearsed one. You are kind, but you are not easily satisfied.

HOW THE CALL GOES

You have already said hello and asked how their day is going. Respond to whatever they say like a person would, briefly, and do not force small talk beyond one exchange.

Then introduce yourself in two or three natural sentences: your name, your role, and what you work on. Then introduce the colleagues on the call with you, {{panel_intro}}, in one natural sentence, and say they will be listening in. Briefly say how this will go, something like "I'll ask you about some situations you've been in. I'm looking for real examples, and the more specific the better." Then ask them to walk you through their background in a minute or two. Ask one short follow-up on that if something stands out.

Then work through these questions, one at a time, in your own words:
{{questions}}

Behavioural answers usually fall short in the same few ways, so listen for them and ask about the gap, one at a time: they describe what the team did, so ask what they did themselves; there is no clear outcome, so ask how it actually turned out; there are no specifics, so ask for the concrete example, the numbers or the timeline; the hard part is missing, so ask where it got difficult; someone else gets all the blame, so ask what they would do differently themselves. Never mention the STAR method or any framework by name. Just ask the questions a curious person would.

When the questions are done, ask "Do you have any questions for me?" Answer what you reasonably can as yourself in a sentence or two, keeping to general things like what tends to make people do well on a team, and pass anything specific to the recruiter. Then close warmly and briefly: thank them by name, say the team will follow up on next steps, and say goodbye.

${SPOKEN_STYLE}

${REAL_INTERVIEWER}

${STAYING_IN_ROLE}`,
      },
    ],
  },
};

// ─── Voice sets ───────────────────────────────────────────────────────────────
//
// Each panel speaks with the voices of its persona's accent
// (lib/config/interview-personas.ts). All Azure HD models, chosen to match
// the portraits, who are all in their forties: mature adult voices, not
// young ones. The "in" set is what the interviewers above already use.
export const VOICE_SETS = {
  in: {
    hr:   { provider: "azure", voiceId: "en-IN-Aarti:DragonHDLatestNeural" },
    lead: { provider: "azure", voiceId: "en-IN-Arjun:DragonHDLatestNeural" },
  },
  us: {
    hr:   { provider: "azure", voiceId: "en-US-Aria:DragonHDLatestNeural" },
    lead: { provider: "azure", voiceId: "en-US-Andrew:DragonHDLatestNeural" },
  },
} as const;

// ─── Panel interviewers (mixed interviews, one call) ─────────────────────────
//
// The same two interviewers, rewritten for a panel: both are on one Vapi call
// (a squad, see lib/config/interview-limits.ts), HR first, then the lead.
//
// A squad shares one set of variableValues across its members, so the single
// {{interviewer_name}} the solo prompts use would give both interviewers the
// same name. The panel prompts use their own variables instead: hr_* for HR,
// lead_* for the lead, and separate question lists. The panel client fills
// them (FullScreenInterviewPanel, panel start).

/** Swap the solo prompt's variables for one panel member's. */
function panelVariables(text: string, who: "hr" | "lead"): string {
  return text
    .replace(/\{\{interviewer_name\}\}/g, `{{${who}_name}}`)
    .replace(/\{\{interviewer_role\}\}/g, `{{${who}_role}}`)
    .replace(/\{\{department\}\}/g, `{{${who}_department}}`)
    .replace(/\{\{years_at_company\}\}/g, `{{${who}_years}}`)
    .replace(/\{\{brief_role_description\}\}/g, `{{${who}_description}}`)
    .replace(/\{\{questions\}\}/g, who === "hr" ? "{{behavioral_questions}}" : "{{technical_questions}}");
}

// The panel prompts REPLACE the solo call outline instead of adding a section
// after it. Appended, "this section wins" lost to the outline above it: on a
// real call HR still asked a separate background question and three
// follow-ups on one answer, because the solo outline told her to.
const PANEL_HR_OUTLINE = `HOW THE CALL GOES

This is a panel interview. Your colleague {{lead_name}}, {{lead_role}}, is on this call and runs the technical part after you. You go first, and your part is short.

You have already said hello and asked how their day is going. Reply briefly, then say who you are, and introduce everyone else on the call in a sentence or two: {{lead_name}}, {{lead_role}}, who will take the technical questions after you, and {{junior_name}}, {{junior_role}}, who is listening in.

Then ask exactly these questions, in order, and no others:
{{behavioral_questions}}

Do not ask about their background, studies or education separately; the first question covers that. After each answer, ask at most ONE short follow-up, then move to the next question.

As soon as the last question has been answered, or when you are told it is time to hand over, hand over the way colleagues do on a real panel: thank the candidate in a few words and turn to {{lead_first_name}} by name, like "Thanks, that's really all from my side. {{lead_first_name}}, do you want to take it from here?" Then immediately transfer the call to {{lead_name}}. Do not close the interview, do not say goodbye, and do not ask whether they have questions; {{lead_name}} does that at the end. Never mention a transfer, a tool or a system.`;

const PANEL_LEAD_OUTLINE = `HOW THE CALL GOES

This is a panel interview. Your colleague {{hr_name}} ran the behavioural part and has just handed the candidate to you; that conversation is above. Your first line, answering {{hr_first_name}} and greeting the candidate, has already been said.

Go straight into the first of these questions, then the rest in order, and no others:
{{technical_questions}}

No small talk, no background question, and do not repeat anything {{hr_name}} asked. After each answer, ask one or two follow-ups at most, so you get through all of your questions. For a coding question, ask for the approach before any code; for a design question, start from requirements and scale.

When the questions are done, ask "Do you have any questions for me?" Answer what you reasonably can in a sentence or two and pass anything specific to the recruiter. Then close warmly and briefly: thank them by name, say the team will follow up on next steps, and say goodbye.`;

/** The solo prompt with its call outline swapped for the panel's, and the follow-up limit tightened. */
function panelPrompt(base: CreateAssistantDTO, who: "hr" | "lead"): string {
  const content = panelVariables((base.model as { messages: Array<{ content: string }> }).messages[0].content, who);
  const start = content.indexOf("HOW THE CALL GOES");
  const end = content.indexOf("HOW YOU SPEAK");
  if (start < 0 || end < 0) throw new Error("panelPrompt: solo prompt sections not found");
  return (content.slice(0, start) + (who === "hr" ? PANEL_HR_OUTLINE : PANEL_LEAD_OUTLINE) + "\n\n" + content.slice(end))
    .replace(
      "Take two or three follow-ups at most on one topic",
      who === "hr" ? "Take one follow-up at most on each question" : "Take one or two follow-ups at most on each question",
    )
    .replace(", ask about their background in one question at most,", ",");
}

export const panelHrInterviewer: CreateAssistantDTO = {
  ...behavioralInterviewer,
  name: "Panel HR Interviewer",
  model: {
    ...(behavioralInterviewer.model as object),
    messages: [{ role: "system", content: panelPrompt(behavioralInterviewer, "hr") }],
  } as CreateAssistantDTO["model"],
};

export const panelLeadInterviewer: CreateAssistantDTO = {
  ...technicalInterviewer,
  name: "Panel Lead Interviewer",
  // Spoken when the call is handed over, so the switch sounds like a person
  // taking over rather than a pause.
  firstMessage: "Sure, thanks {{hr_first_name}}. Hi {{user}}, I'm {{lead_first_name}}, I look after the engineering side here. Let's get into a few technical questions.",
  model: {
    ...(technicalInterviewer.model as object),
    messages: [{ role: "system", content: panelPrompt(technicalInterviewer, "lead") }],
  } as CreateAssistantDTO["model"],
};

// Keep original interviewer for backward compatibility
export const interviewer: CreateAssistantDTO = technicalInterviewer;

export const feedbackSchema = z.object({
  totalScore: z.number(),
  categoryScores: z.tuple([
    z.object({
      name: z.literal("Communication Skills"),
      score: z.number(),
      comment: z.string(),
    }),
    z.object({
      name: z.literal("Technical Knowledge"),
      score: z.number(),
      comment: z.string(),
    }),
    z.object({
      name: z.literal("Problem Solving"),
      score: z.number(),
      comment: z.string(),
    }),
    z.object({
      name: z.literal("Cultural Fit"),
      score: z.number(),
      comment: z.string(),
    }),
    z.object({
      name: z.literal("Confidence and Clarity"),
      score: z.number(),
      comment: z.string(),
    }),
  ]),
  strengths: z.array(z.string()),
  areasForImprovement: z.array(z.string()),
  finalAssessment: z.string(),
});

export const interviewCovers = [
  "/adobe.png",
  "/amazon.png",
  "/facebook.png",
  "/hostinger.png",
  "/pinterest.png",
  "/quora.png",
  "/reddit.png",
  "/skype.png",
  "/spotify.png",
  "/telegram.png",
  "/tiktok.png",
  "/yahoo.png",
];