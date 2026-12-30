/** The command lines the Settings forms send: the same text a person would type. */
import type { RoutineKind } from "../../src/core/wire.ts";

/** `/settings <role> <model> [effort]`, or `/settings <role> default`; "default" is the empty pick. */
export function settingsLine(role: string, model: string, effort: string): string {
  const m = model === "default" ? "" : model;
  return m
    ? `/settings ${role} ${m}${effort && effort !== "default" ? ` ${effort}` : ""}`
    : `/settings ${role} default`;
}

export const KINDS = [
  "custom",
  "cleanup",
  "report",
  "news",
  "memory",
] as const satisfies readonly RoutineKind[];
export type Kind = RoutineKind;
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type When = {
  every: "daily" | "weekly" | "every";
  day: string;
  time: string;
  n: string;
  unit: "m" | "h";
};

/** `daily HH:MM`, `weekly mon HH:MM` or `every 30m`. */
export const whenLine = (w: When): string =>
  w.every === "daily"
    ? `daily ${w.time}`
    : w.every === "weekly"
      ? `weekly ${w.day} ${w.time}`
      : `every ${w.n.trim()}${w.unit}`;

/** `/routine <add|cleanup|report|news|memory> <when> [model] [what]`; "default" model is left out. */
export function routineLine(kind: Kind, when: When, model: string, what: string): string {
  const text = kind === "cleanup" || kind === "memory" ? "" : what.trim(); // those two take no text
  return [
    "/routine",
    kind === "custom" ? "add" : kind,
    whenLine(when),
    model === "default" ? "" : model,
    text,
  ]
    .filter(Boolean)
    .join(" ");
}
