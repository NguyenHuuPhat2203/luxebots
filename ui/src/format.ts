import type { RateLimit, RunState } from "../../src/core/wire.ts";

const ROLE_NAME: Record<string, string> = {
  "tech-lead": "Tech lead",
  "business-analyst": "Business analyst",
  "ai-engineer": "AI engineer",
  "software-engineer": "Software engineer",
  "ui-engineer": "UI engineer",
  "quality-assurance": "QA",
  "devops-engineer": "DevOps",
  analyst: "Data analyst",
  "method-review": "Method reviewer",
};
export const roleName = (role: string): string => ROLE_NAME[role] ?? role;

export const RUN_STATE_LABEL: Record<RunState, string> = {
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

export const count = (amount: number, what: string): string =>
  `${amount} ${what}${amount === 1 ? "" : "s"}`;

export const truncate = (text: string, maxLength: number): string =>
  text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;

export function parsedJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function humanName(user: string, email: string): string {
  if (user) return user;
  const [word = ""] = /^\p{L}+/u.exec(email.split("@")[0]) ?? [];
  return word && word[0].toUpperCase() + word.slice(1);
}

const WINDOW: Record<string, string> = { five_hour: "session", seven_day: "week" };

function limitReached(resetsAt: number | null | undefined): string {
  if (!resetsAt) return "Limit reached";
  const reset: Date = new Date(resetsAt * 1000);
  return `Limit reached, back at ${reset.getHours()}:${String(reset.getMinutes()).padStart(2, "0")}`;
}

const windowName = (type: string): string =>
  WINDOW[type] ?? (type.startsWith("seven_day") ? "week" : "quota");

export function quotaLeft(limit: RateLimit | null): string {
  if (limit?.status === "rejected") return limitReached(limit.resetsAt);
  if (limit?.utilization == null) return "";
  const percentLeft: number = Math.max(0, Math.round((1 - limit.utilization) * 100));
  return `${percentLeft}% of the ${windowName(limit.type ?? "")} left`;
}

export function tokens(amount: number): string {
  if (amount >= 1_000_000) return `${Number((amount / 1_000_000).toFixed(1))}M`;
  if (amount >= 10_000) return `${Math.round(amount / 1000)}k`;
  if (amount >= 1000) return `${Number((amount / 1000).toFixed(1))}k`;
  return String(amount);
}

export const money = (usd: number, digits: 2 | 3 = usd >= 1 ? 2 : 3): string =>
  `$${usd.toFixed(digits)}`;

function checkOutcome(passed: boolean | null): string {
  if (passed === null) return "not run";
  return passed ? "passed" : "failed";
}

export const checkText = (check: { name: string; ok: boolean | null }): string =>
  `${check.name} ${checkOutcome(check.ok)}`;
