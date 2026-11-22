// Who wears which colour: pure, no three.js, so node checks it (tests/web_types.clean.test.ts).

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

/** The hues no custom agent gets, as [from, to) in degrees: gold is the human's colour, violet is not used at all. */
const SKIPPED_HUES = [
  [35, 56],
  [250, 310],
] as const;

/** Custom agents (roster) have no fixed colour: hash the name to a hue outside `SKIPPED_HUES`. */
export function colorFor(name: string): string {
  if (ROLE_COLOR[name]) return ROLE_COLOR[name];
  let h = hash(name) % (360 - SKIPPED_HUES.reduce((n, [from, to]) => n + to - from, 0));
  for (const [from, to] of SKIPPED_HUES) if (h >= from) h += to - from;
  return `hsl(${h}, 70%, 56%)`;
}
