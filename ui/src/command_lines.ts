import type { RoutineKind } from "../../src/core/wire.ts";

export const commandLine = (...words: readonly (string | number)[]): string =>
  words.filter((word) => word !== "").join(" ");

export function settingsLine(role: string, model: string, effort: string): string {
  if (model === "default" || !model) return `/settings ${role} default`;
  const suffix: string = effort && effort !== "default" ? ` ${effort}` : "";
  return `/settings ${role} ${model}${suffix}`;
}

export const KINDS: readonly ["custom", "cleanup", "report", "news", "memory"] = [
  "custom",
  "cleanup",
  "report",
  "news",
  "memory",
] as const satisfies readonly RoutineKind[];
export type Kind = RoutineKind;
export const DAYS: readonly ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type When = {
  every: "daily" | "weekly" | "every";
  day: string;
  time: string;
  count: string;
  unit: "m" | "h";
};

const WHEN_LINES: Record<When["every"], (when: When) => string> = {
  daily: (when: When): string => `daily ${when.time}`,
  weekly: (when: When): string => `weekly ${when.day} ${when.time}`,
  every: (when: When): string => `every ${when.count.trim()}${when.unit}`,
};

export const whenLine = (when: When): string => WHEN_LINES[when.every](when);

const KINDS_WITHOUT_TEXT: ReadonlySet<Kind> = new Set<Kind>(["cleanup", "memory"]);

export function routineLine(kind: Kind, when: When, model: string, what: string): string {
  return commandLine(
    "/routine",
    kind === "custom" ? "add" : kind,
    whenLine(when),
    model === "default" ? "" : model,
    KINDS_WITHOUT_TEXT.has(kind) ? "" : what.trim(),
  );
}

export function remoteLine(enabled: boolean, origins: readonly string[]): string {
  if (!enabled) return "/settings remote off";
  const cleaned: string[] = origins.map((origin) => origin.trim()).filter(Boolean);
  return commandLine("/settings", "remote", "on", ...cleaned);
}

export function mobileUrlLine(url: string): string {
  const trimmed: string = url.trim();
  return trimmed === "" ? "/mobile url clear" : commandLine("/mobile", "url", trimmed);
}

export function mobileRenameLine(id: string, name: string): string {
  return commandLine("/mobile", "rename", id.trim(), name.trim());
}
