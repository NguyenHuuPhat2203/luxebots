export type Intent = "explain" | "problem" | "change";

export type MarkedSpot = { where: string; text: string };

const WITH_MARKS: Record<Intent, (what: string) => string> = {
  explain: (what: string): string => `Explain this in ${what}:`,
  problem: (what: string): string => `Something looks wrong in ${what}:`,
  change: (what: string): string => `My notes on ${what}:`,
};

const PROOF_REQUEST: string =
  "Find out where it goes wrong: in the data, in the calculation or in the drawing. It may be right after all. Show me the evidence.";

function headline(intent: Intent, what: string, hasMarks: boolean): string {
  if (hasMarks) return WITH_MARKS[intent](what);
  return intent === "explain" ? `Explain ${what}.` : `Something looks wrong in ${what}.`;
}

export function askText(
  intent: Intent,
  what: string,
  marks: readonly MarkedSpot[],
  known = "",
): string {
  const list: string = marks
    .map((mark: MarkedSpot, index: number): string =>
      [`${index + 1}.`, mark.where && `(${mark.where})`, mark.text.trim()]
        .filter(Boolean)
        .join(" "),
    )
    .join("\n");
  const proof: string = intent === "problem" ? PROOF_REQUEST : "";
  return [headline(intent, what, marks.length > 0), list, proof, known]
    .filter(Boolean)
    .join("\n\n");
}
