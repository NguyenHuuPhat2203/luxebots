export function nameHash(name: string): number {
  let value = 0;
  for (const character of name) value = (value * 31 + character.charCodeAt(0)) >>> 0;
  return value;
}

export const ROLE_COLOR: Record<string, string> = {
  "tech-lead": "#f5b301",
  "business-analyst": "#3b82f6",
  "ai-engineer": "#84cc16",
  "software-engineer": "#22b55f",
  "ui-engineer": "#f0569b",
  "quality-assurance": "#14b8c8",
  "devops-engineer": "#f97f2e",
  analyst: "#a6ae38",
};

type HueRange = { readonly start: number; readonly end: number };

const LOW_RED_STATUS_HUES: HueRange = { start: 0, end: 20 };
const HUMAN_GOLD_HUES: HueRange = { start: 35, end: 56 };
const GREEN_STATUS_HUES: HueRange = { start: 90, end: 160 };
const BANNED_VIOLET_HUES: HueRange = { start: 250, end: 310 };
const HIGH_RED_STATUS_HUES: HueRange = { start: 340, end: 360 };
const SKIPPED_HUES_ASCENDING: readonly HueRange[] = [
  LOW_RED_STATUS_HUES,
  HUMAN_GOLD_HUES,
  GREEN_STATUS_HUES,
  BANNED_VIOLET_HUES,
  HIGH_RED_STATUS_HUES,
];
const FREE_HUE_COUNT = SKIPPED_HUES_ASCENDING.reduce(
  (free, { start, end }) => free - (end - start),
  360,
);

export function colorOf(name: string): string {
  if (ROLE_COLOR[name]) return ROLE_COLOR[name];
  let hue = nameHash(name) % FREE_HUE_COUNT;
  for (const { start, end } of SKIPPED_HUES_ASCENDING) if (hue >= start) hue += end - start;
  return `hsl(${hue}, 70%, 56%)`;
}

export type Look = {
  readonly skin: string;
  readonly hair: string;
  readonly style: "short" | "long" | "bun" | "curly" | "hardhat" | "robot";
  readonly wearsGlasses?: boolean;
  readonly wearsHeadphones?: boolean;
};

const ROLE_LOOK: Record<string, Look> = {
  "tech-lead": { skin: "#f6d0ae", hair: "#5a4033", style: "short", wearsGlasses: true },
  "business-analyst": { skin: "#eebd99", hair: "#2c2e3a", style: "bun" },
  "ai-engineer": { skin: "#f1f4f7", hair: "#b9c3ce", style: "robot" },
  "software-engineer": {
    skin: "#cf966c",
    hair: "#2a2320",
    style: "curly",
    wearsHeadphones: true,
  },
  "ui-engineer": { skin: "#f9d7bd", hair: "#f07a3c", style: "long" },
  "quality-assurance": { skin: "#e8b083", hair: "#3c2b22", style: "short" },
  "devops-engineer": { skin: "#dea878", hair: "#ffcf33", style: "hardhat" },
  analyst: { skin: "#f3c7a1", hair: "#4a2f27", style: "long" },
};
const CUSTOM_SKINS = ["#f8d5b9", "#eebd99", "#d49b6d", "#b07850"];
const CUSTOM_HAIRS = ["#2c2e3a", "#5a4033", "#b5562b", "#e2b04a", "#8a8f99"];
const CUSTOM_STYLES = ["short", "long", "bun", "curly"] as const;

export function lookOf(name: string): Look {
  const hashed = nameHash(name);
  return (
    ROLE_LOOK[name] ?? {
      skin: CUSTOM_SKINS[hashed % CUSTOM_SKINS.length],
      hair: CUSTOM_HAIRS[(hashed >>> 3) % CUSTOM_HAIRS.length],
      style: CUSTOM_STYLES[(hashed >>> 6) % CUSTOM_STYLES.length],
    }
  );
}

export function faceFileOf(name: string): string {
  return Object.hasOwn(ROLE_LOOK, name) ? name : lookOf(name).style;
}
