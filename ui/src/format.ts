// How the page writes a number, an agent's name or a check's result: pure, no React and no DOM, so node checks it (tests/ui/format.test.ts).
import type { RateLimit } from "../../src/core/wire.ts";

const ROLE_NAME: Record<string, string> = {
  "tech-lead": "Tech lead",
  "business-analyst": "Business analyst",
  "ai-engineer": "AI engineer",
  "software-engineer": "Software engineer",
  "ui-engineer": "UI engineer",
  "quality-assurance": "QA",
  "devops-engineer": "DevOps",
};
/** What an agent is called on the page: a role of the team by its title, any other by its own name. */
export const roleName = (role: string) => ROLE_NAME[role] ?? role;

/** `1 file`, `3 files`. */
export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** What the page calls the human: a company server's user, else the start of the signed-in address, else "". */
export function humanName(user: string, email: string): string {
  if (user) return user;
  const [word = ""] = /^\p{L}+/u.exec(email.split("@")[0]) ?? [];
  return word && word[0].toUpperCase() + word.slice(1);
}

const WINDOW: Record<string, string> = { five_hour: "session", seven_day: "week" };
/** What is left of the quota: `62% of the session left`, `Limit reached, back at 14:00`; "" when it is not known. */
export function quotaLeft(r: RateLimit | null): string {
  if (r?.status === "rejected") {
    const at = r.resets_at && new Date(r.resets_at * 1000);
    return at
      ? `Limit reached, back at ${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`
      : "Limit reached";
  }
  if (r?.utilization == null) return "";
  const of = WINDOW[r.type ?? ""] ?? (r.type?.startsWith("seven_day") ? "week" : "quota");
  return `${Math.max(0, Math.round((1 - r.utilization) * 100))}% of the ${of} left`;
}

/** Tokens as `950`, `1.5k`, `84k`, `1.2M`. */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${Number((n / 1000).toFixed(1))}k`;
  return String(n);
}

/** `$0.042`, `$1.20`: three decimals under one dollar, two from there, unless `digits` fixes them. */
export const money = (usd: number, digits: 2 | 3 = usd >= 1 ? 2 : 3) => `$${usd.toFixed(digits)}`;

/** A check's result in words, never colour alone: `tests passed`, `lint failed`, `build not run` (`ok` null: it could not
 *  be run; `not run` is the server's word for no result, `verdict` in `core/flow.ts`). */
export const checkText = (c: { name: string; ok: boolean | null }) =>
  `${c.name} ${c.ok === null ? "not run" : c.ok ? "passed" : "failed"}`;
