// Who wears which colour: pure, no three.js, so node checks it (tests/ui/types.test.ts).

/** Stable hash of a name (custom agents pick colours / looks from it). */
export function hash(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Role → shirt, chair, book cover, desk stripe, name-tag dot (the hues of the r-* colours in app.css). */
export const ROLE_COLOR: Record<string, string> = {
  "tech-lead": "#f5b301",
  "business-analyst": "#3b82f6",
  "ai-engineer": "#84cc16",
  "software-engineer": "#22b55f",
  "ui-engineer": "#f0569b",
  "quality-assurance": "#14b8c8",
  "devops-engineer": "#f97f2e",
};

/** The hues no custom agent gets, as [from, to) in degrees, ascending: gold is the human's colour, violet is not used at
 *  all, and red and green are the marks of failed and done (a name must not read as a status). */
const SKIPPED_HUES = [
  [0, 20],
  [35, 56],
  [90, 160],
  [250, 310],
  [340, 360],
] as const;

/** Custom agents (roster) have no fixed colour: hash the name to a hue outside `SKIPPED_HUES`. */
export function colorFor(name: string): string {
  if (ROLE_COLOR[name]) return ROLE_COLOR[name];
  let h = hash(name) % (360 - SKIPPED_HUES.reduce((n, [from, to]) => n + to - from, 0));
  for (const [from, to] of SKIPPED_HUES) if (h >= from) h += to - from;
  return `hsl(${h}, 70%, 56%)`;
}

export type Look = {
  skin: string;
  hair: string;
  style: "short" | "long" | "bun" | "curly" | "hardhat" | "robot";
  glasses?: boolean;
  phones?: boolean;
};

/** Who is who at a glance: each role keeps one face. Custom agents get theirs from the name hash. */
export const LOOK: Record<string, Look> = {
  "tech-lead": { skin: "#f6d0ae", hair: "#5a4033", style: "short", glasses: true },
  "business-analyst": { skin: "#eebd99", hair: "#2c2e3a", style: "bun" },
  "ai-engineer": { skin: "#f1f4f7", hair: "#b9c3ce", style: "robot" },
  "software-engineer": { skin: "#cf966c", hair: "#2a2320", style: "curly", phones: true },
  "ui-engineer": { skin: "#f9d7bd", hair: "#f07a3c", style: "long" },
  "quality-assurance": { skin: "#e8b083", hair: "#3c2b22", style: "short" },
  "devops-engineer": { skin: "#dea878", hair: "#ffcf33", style: "hardhat" },
};
const SKIN = ["#f8d5b9", "#eebd99", "#d49b6d", "#b07850"],
  HAIR = ["#2c2e3a", "#5a4033", "#b5562b", "#e2b04a", "#8a8f99"];
const STYLE = ["short", "long", "bun", "curly"] as const;
export function lookFor(name: string): Look {
  const h = hash(name);
  return (
    LOOK[name] ?? { skin: SKIN[h % 4], hair: HAIR[(h >>> 3) % 5], style: STYLE[(h >>> 6) % 4] }
  );
}
/** The picture of an agent's face, by its name in `public/assets/faces`. */
export const faceFile = (name: string): string =>
  Object.hasOwn(LOOK, name) ? name : lookFor(name).style;
