// What the human asks about something they marked (a figure, a table, a notebook), as a message to its agent: pure, node checks it (tests/ui/ask_text.test.ts).

/** Explain it, find what is wrong with it, or change it as the notes say. */
export type Intent = "explain" | "problem" | "change";

/** A thing marked, in the agent's words ("" for the whole), and what the human wrote about it ("" for nothing). */
export type MarkedSpot = { where: string; text: string };

const WITH_MARKS: Record<Intent, (what: string) => string> = {
  explain: (what) => `Explain this in ${what}:`,
  problem: (what) => `Something looks wrong in ${what}:`,
  change: (what) => `My notes on ${what}:`,
};

/** What a report of a problem asks for: where it first goes wrong, and the proof. */
const FIND =
  "Find out where it goes wrong: in the data, in the calculation or in the drawing. It may be right after all. Show me the evidence.";

/** `known`: what is known of where it comes from, for an agent that did not make it ("" for nothing). */
export function askText(
  intent: Intent,
  what: string,
  marks: readonly MarkedSpot[],
  known = "",
): string {
  const list = marks
    .map((m, i) =>
      [`${i + 1}.`, m.where && `(${m.where})`, m.text.trim()].filter(Boolean).join(" "),
    )
    .join("\n");
  const head =
    marks.length > 0
      ? WITH_MARKS[intent](what)
      : intent === "explain"
        ? `Explain ${what}.`
        : `Something looks wrong in ${what}.`;
  return [head, list, intent === "problem" ? FIND : "", known].filter(Boolean).join("\n\n");
}
