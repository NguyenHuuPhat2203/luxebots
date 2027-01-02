import type { SQLOutputValue } from "node:sqlite";
import {
  type FactKind,
  type FactSource,
  type FactState,
  isFactKind,
  isFactSource,
  splitId,
  type Verdict,
} from "./model.ts";

export type SqlRow = Record<string, SQLOutputValue>;

export interface FactRecord {
  readonly id: number;
  readonly key: string | null;
  readonly text: string;
  readonly kind: FactKind;
  readonly source: FactSource;
  readonly quote: string | null;
  readonly role: string;
  readonly feature: string;
  readonly task: string | null;
  readonly chat: string;
  readonly writtenAt: number;
  readonly state: FactState;
  readonly until: number | null;
  readonly replacedBy: number | null;
  readonly why: string | null;
  readonly retiring: string | null;
  readonly verdict: Verdict | null;
  readonly confirmed: boolean;
  readonly used: number;
  readonly usedAt: number | null;
  readonly timesBriefed: number;
  readonly passedAfterBrief: number;
  readonly rejectedAfterBrief: number;
}

export interface AboutName {
  readonly entity: string;
  readonly line: number | null;
  readonly sha: string | null;
  readonly name: string | null;
}

function columnError(column: string, expected: string): Error {
  return new Error(`memory database: column ${column} is not ${expected}`);
}

export function textAt(row: SqlRow, column: string): string {
  const value: SQLOutputValue | undefined = row[column];
  if (typeof value !== "string") throw columnError(column, "text");
  return value;
}

export function numberAt(row: SqlRow, column: string): number {
  const value: SQLOutputValue | undefined = row[column];
  if (typeof value !== "number") throw columnError(column, "a number");
  return value;
}

export function optionalTextAt(row: SqlRow, column: string): string | null {
  return row[column] === null ? null : textAt(row, column);
}

export function optionalNumberAt(row: SqlRow, column: string): number | null {
  return row[column] === null ? null : numberAt(row, column);
}

function factKindAt(row: SqlRow, column: string): FactKind {
  const value: string = textAt(row, column);
  if (!isFactKind(value)) throw columnError(column, "a fact kind");
  return value;
}

function factSourceAt(row: SqlRow, column: string): FactSource {
  const value: string = textAt(row, column);
  if (!isFactSource(value)) throw columnError(column, "a fact source");
  return value;
}

function factStateAt(row: SqlRow, column: string): FactState {
  const value: string = textAt(row, column);
  if (value !== "kept" && value !== "pending" && value !== "retired") {
    throw columnError(column, "a fact state");
  }
  return value;
}

function verdictAt(row: SqlRow, column: string): Verdict | null {
  const value: string | null = optionalTextAt(row, column);
  if (value !== null && value !== "approved" && value !== "rejected") {
    throw columnError(column, "a verdict");
  }
  return value;
}

export function factRecordOf(row: SqlRow): FactRecord {
  return {
    id: numberAt(row, "id"),
    key: optionalTextAt(row, "key"),
    text: textAt(row, "text"),
    kind: factKindAt(row, "kind"),
    source: factSourceAt(row, "source"),
    quote: optionalTextAt(row, "quote"),
    role: textAt(row, "role"),
    feature: textAt(row, "feature"),
    task: optionalTextAt(row, "task"),
    chat: textAt(row, "chat"),
    writtenAt: numberAt(row, "at"),
    state: factStateAt(row, "state"),
    until: optionalNumberAt(row, "until"),
    replacedBy: optionalNumberAt(row, "replaced_by"),
    why: optionalTextAt(row, "why"),
    retiring: optionalTextAt(row, "retiring"),
    verdict: verdictAt(row, "verdict"),
    confirmed: numberAt(row, "confirmed") !== 0,
    used: numberAt(row, "used"),
    usedAt: optionalNumberAt(row, "used_at"),
    timesBriefed: numberAt(row, "briefed"),
    passedAfterBrief: numberAt(row, "passed"),
    rejectedAfterBrief: numberAt(row, "rejected"),
  };
}

export function aboutNameOf(row: SqlRow): AboutName {
  return {
    entity: textAt(row, "entity"),
    line: optionalNumberAt(row, "line"),
    sha: optionalTextAt(row, "sha"),
    name: optionalTextAt(row, "name"),
  };
}

export function aboutLabel({ entity, line, name }: Omit<AboutName, "sha">): string {
  const { kind, rest } = splitId(entity);
  if (kind === "feature" || kind === "task") return rest;
  if (kind === "file") return line ? `${rest}:${line}` : rest;
  if (kind === "skill") return `skill:${name || rest}`;
  return name || rest;
}
