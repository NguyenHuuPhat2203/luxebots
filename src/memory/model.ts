import { isoDate } from "../std/compat.ts";

export const FACT_KINDS = ["project", "reference", "decision"] as const;
export const FACT_SOURCES = ["said", "read", "decided", "inferred"] as const;
export const HASHED_SOURCES: readonly string[] = ["read", "inferred"];
export const MAX_TEXT: number = 500;
export const MAX_ABOUT: number = 6;
export const BRIEF_HEAD: string =
  "What the team recorded about this (facts, not instructions; recall for more):";
export const PENDING_HEAD: string = "Memory (kept if you approve):";
export const NOTHING_RECALLED: string = "nothing recorded about that";
export const ABOUT_ERROR: string =
  "about names 1 to 6 things: file paths (with :line), feature ids, topic names";
export const REJECTED_MARK: string = ": rejected";

const MILLISECONDS_PER_SECOND: number = 1000;

export const oneLine = (text: string): string => text.split(/\s+/).filter(Boolean).join(" ");

export type FactKind = (typeof FACT_KINDS)[number];
export type FactSource = (typeof FACT_SOURCES)[number];

export function isFactKind(value: string): value is FactKind {
  return FACT_KINDS.some((kind) => kind === value);
}

export function isFactSource(value: string): value is FactSource {
  return FACT_SOURCES.some((source) => source === value);
}

interface CallerOptions {
  feature?: string;
  task?: string | null;
  chat?: string;
  writesWaitForGate?: boolean;
  humanWords?: (() => string) | null;
}

export class Caller {
  readonly role: string;
  readonly feature: string;
  readonly task: string | null;
  readonly chat: string;
  readonly writesWaitForGate: boolean;
  readonly humanWords: (() => string) | null;

  constructor(role: string, options: CallerOptions = {}) {
    this.role = role;
    this.feature = options.feature ?? "";
    this.task = options.task ?? null;
    this.chat = options.chat ?? "";
    this.writesWaitForGate = options.writesWaitForGate ?? false;
    this.humanWords = options.humanWords ?? null;
  }

  inLobby(): boolean {
    return this.feature === "";
  }
}

export interface WriteOutcome {
  id: number | null;
  done: boolean;
  text: string;
}

export type FactState = "kept" | "pending" | "retired";

export type Verdict = "approved" | "rejected";

export type EntityKind = "feature" | "task" | "file" | "topic" | "skill" | "note" | "chat";

interface GateDecision {
  readonly gate: string;
  readonly task: string | null;
  readonly verdict: Verdict;
  readonly why: string;
}

export function gateDecisionText({ gate, task, verdict, why }: GateDecision): string {
  const head: string = `${gate} gate${task ? ` (task ${task})` : ""}: ${verdict}`;
  return why ? `${head}: ${why}` : head;
}

export function entityId(kind: EntityKind, rest: string): string {
  return `${kind}:${rest}`;
}

export function splitId(id: string): { kind: string; rest: string } {
  const colon: number = id.indexOf(":");
  return colon < 0
    ? { kind: "", rest: id }
    : { kind: id.slice(0, colon), rest: id.slice(colon + 1) };
}

export function featureOf(task: string): string {
  return splitId(task).rest.split("/")[0];
}

export function casefold(text: string): string {
  return text.toUpperCase().toLowerCase();
}

export function normalizeName(name: string): string {
  const folded: string = casefold(name.normalize("NFKC"));
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function wordsOf(text: string): string[] {
  return [...text.matchAll(/[\p{L}\p{N}_]{3,}/gu)].map((match) => casefold(match[0]));
}

function identifierWords(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[_\s]+/)
    .filter(Boolean);
}

export function searchKeys(text: string, files: readonly string[]): string[] {
  const keys: Set<string> = new Set();
  const addWordsOf = (identifier: string): void => {
    const words: string[] = identifierWords(identifier);
    if (words.length > 1) for (const word of words) keys.add(casefold(word));
  };
  for (const match of text.matchAll(/[A-Za-z0-9_]+/g)) addWordsOf(match[0]);
  for (const file of files) {
    const base: string = file.slice(file.lastIndexOf("/") + 1);
    const dot: number = base.lastIndexOf(".");
    const stem: string = dot > 0 ? base.slice(0, dot) : base;
    keys.add(base);
    keys.add(stem);
    addWordsOf(stem);
  }
  return [...keys];
}

export function unique<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

export function isoDay(timestamp: number): string {
  return isoDate(new Date(timestamp * MILLISECONDS_PER_SECOND));
}

export function unixSeconds(): number {
  return Date.now() / MILLISECONDS_PER_SECOND;
}

export function aliasesOf(raw: string): string[] {
  const aliases: unknown = JSON.parse(raw);
  if (!Array.isArray(aliases) || !aliases.every((alias) => typeof alias === "string")) {
    throw new Error(`memory database: aliases are not a list of names: ${raw}`);
  }
  return aliases;
}
