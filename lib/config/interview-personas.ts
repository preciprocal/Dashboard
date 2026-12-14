// lib/config/interview-personas.ts
// Who the candidate sees and hears on the interview panel.
//
// ─── Why this is one file rather than a list in each component ──────────────
//
// There were three copies of this data and two independent bugs fell out of
// having them, both visible to the candidate in a real session.
//
// 1. The panel and the voice disagreed. The on-screen tiles were named from a
//    hashed list of American names, while the interviewer said its name aloud
//    from a separate hardcoded string in FullScreenInterviewPanel. So the
//    screen said "Savannah Mitchell" while the voice introduced itself as
//    "Rohan Sharma". Two sources, no reason for them to ever agree.
//
// 2. Two panelists could share a first name. The HR and Lead names were drawn
//    from separate arrays by `hash % 4` and `(hash + 1) % 4`, and both arrays
//    contained a Jennifer at the colliding offsets - so one interview in four
//    was staffed by Jennifer Davis and Jennifer Anderson. Independent lists
//    cannot express "these people are in a room together".
//
// Both are fixed structurally rather than by patching the lists. A panel is
// now picked as a COMPLETE SET, written as a unit, so the members are chosen
// against each other. assertPanelsAreDistinct() turns a future collision into
// a startup failure instead of a strange call.
//
// ─── Names track the voices ─────────────────────────────────────────────────
//
// The interviewers speak with Azure en-IN voices (constants/index.ts):
// Prabhat, male, for the technical lead and Neerja, female, for the HR
// interviewer. The prompts have each one say its name during the introduction,
// so a name that does not fit the accent or the gender is immediately audible.
// Every `hr` below is therefore a female Indian name and every `lead` a male
// one. Changing a voice means revisiting this list.
//
// `junior` never speaks. It is a silent third tile that makes the panel feel
// like a panel, so its gender is unconstrained.

export interface Persona {
  name: string;
  /** Shown on the avatar when there is no portrait. */
  initials: string;
  /**
   * Optional portrait under public/, e.g. "/interviewers/priya-menon.webp".
   * Square, at least 512px. It must match the persona: the name, and the
   * gender of the voice that speaks it (hr female, lead male). Unset shows
   * initials. AI-generated faces of people who do not exist are fine; a real
   * person's photo needs their permission.
   */
  portrait?: string;
  /**
   * The accent this person speaks with: Indian English (unset) or American
   * English. Per person, because panels are mixed: an American HR interviewer
   * and an Indian lead on one call each keep their own voice.
   */
  accent?: "in" | "us";
}

export interface InterviewPanel {
  /** Behavioural interviewer. Speaks with the female voice. */
  hr: Persona;
  /** Technical interviewer. Speaks with the male voice. */
  lead: Persona;
  /** Silent observer. */
  junior: Persona;
}

/**
 * Written as whole panels, not as three independent lists.
 *
 * Within a panel every first name AND every set of initials is distinct, which
 * is the property the old shape could not guarantee. Keep it that way when
 * adding one; assertPanelsAreDistinct() checks it.
 */
// The people. Every HR and lead appears twice, once per round below, so
// each background is equally likely in each role.
const P = {
  neha:    { name: "Neha Kulkarni",  initials: "NK", portrait: "/interviewers/hr-portrait.webp" },
  priya:   { name: "Priya Menon",    initials: "PM", portrait: "/interviewers/priya-menon.webp" },
  grace:   { name: "Grace Liu",      initials: "GL", portrait: "/interviewers/grace-liu.webp", accent: "us" },
  sarah:   { name: "Sarah Mitchell", initials: "SM", portrait: "/interviewers/sarah-mitchell.webp", accent: "us" },
  jasmine: { name: "Jasmine Carter", initials: "JC", portrait: "/interviewers/jasmine-carter.webp", accent: "us" },
  sanjay:  { name: "Sanjay Pillai",  initials: "SP", portrait: "/interviewers/sanjay-pillai.webp" },
  rohan:   { name: "Rohan Sharma",   initials: "RS", portrait: "/interviewers/rohan-sharma.webp" },
  daniel:  { name: "Daniel Chen",    initials: "DC", portrait: "/interviewers/daniel-chen.webp", accent: "us" },
  michael: { name: "Michael Brooks", initials: "MB", portrait: "/interviewers/michael-brooks.webp", accent: "us" },
  marcus:  { name: "Marcus Johnson", initials: "MJ", portrait: "/interviewers/marcus-johnson.webp", accent: "us" },
  // Juniors do not speak.
  jordan:  { name: "Jordan Hayes",   initials: "JH", portrait: "/interviewers/jordan-hayes.webp" },
  meera:   { name: "Meera Joshi",    initials: "MJ", portrait: "/interviewers/meera-joshi.webp" },
  kevin:   { name: "Kevin Zhang",    initials: "KZ", portrait: "/interviewers/kevin-zhang.webp" },
  ryan:    { name: "Ryan Cooper",    initials: "RC", portrait: "/interviewers/ryan-cooper.webp" },
  aditya:  { name: "Aditya Nair",    initials: "AN", portrait: "/interviewers/aditya-nair.webp" },
  rahul:   { name: "Rahul Bose",     initials: "RB", portrait: "/interviewers/rahul-bose.webp" },
} satisfies Record<string, Persona>;

/**
 * Mixed panels: HR and lead are always from different backgrounds (Indian,
 * Chinese-American, American, Black American), and the junior usually from a
 * third. Two rounds of pairings, so every background is HR in two panels and
 * lead in two: picking a panel uniformly gives each background 25% in each
 * role.
 */
const PANELS: readonly InterviewPanel[] = [
  { hr: P.neha,    lead: P.daniel,  junior: P.jordan },
  { hr: P.grace,   lead: P.michael, junior: P.meera  },
  { hr: P.sarah,   lead: P.marcus,  junior: P.kevin  },
  { hr: P.jasmine, lead: P.sanjay,  junior: P.ryan   },
  { hr: P.priya,   lead: P.marcus,  junior: P.ryan   },
  { hr: P.grace,   lead: P.rohan,   junior: P.jordan },
  { hr: P.sarah,   lead: P.daniel,  junior: P.aditya },
  { hr: P.jasmine, lead: P.michael, junior: P.rahul  },
];

/**
 * Same string hash the previous implementation used.
 *
 * Kept identical so an interview in progress keeps the panel it started with
 * rather than swapping names mid-session. Only the table it indexes changed.
 */
function hashOf(id: string): number {
  const h = (id || "default").split("").reduce((a, b) => {
    a = (a << 5) - a + b.charCodeAt(0);
    return a & a;
  }, 0);
  return Math.abs(h);
}

/**
 * The panel for an interview. Stable for a given id.
 *
 * Every caller must use this rather than picking names itself: the whole point
 * is that the tile on screen and the name the voice says are the same string.
 */
export function panelFor(interviewId: string): InterviewPanel {
  return PANELS[hashOf(interviewId) % PANELS.length];
}

/**
 * Throws if any panel has two members sharing a first name or initials.
 *
 * This is the "two Jennifers" regression, expressed as a check. It is cheap and
 * runs from panelFor's module load path in development via the call below.
 */
export function assertPanelsAreDistinct(): void {
  PANELS.forEach((panel, i) => {
    const members = [panel.hr, panel.lead, panel.junior];

    const firstNames = members.map((m) => m.name.split(" ")[0].toLowerCase());
    if (new Set(firstNames).size !== firstNames.length) {
      throw new Error(
        `Interview panel ${i} has two people with the same first name (${firstNames.join(", ")}). ` +
          `A candidate would see them side by side.`,
      );
    }

    const initials = members.map((m) => m.initials.toUpperCase());
    if (new Set(initials).size !== initials.length) {
      throw new Error(
        `Interview panel ${i} has duplicate initials (${initials.join(", ")}), ` +
          `so two avatar tiles would be indistinguishable.`,
      );
    }
  });
}

assertPanelsAreDistinct();
