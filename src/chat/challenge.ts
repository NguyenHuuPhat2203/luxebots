import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ReviewVerdict } from "../agents/lobby_agents.ts";
import { clipText } from "../brains/brain.ts";
import { type AgentAssignment, type Effort, newAgentTask, Role } from "../core/domain.ts";
import type { UiLog } from "../core/uilog.ts";
import type { ChallengeData, ChannelMessage, Objection, ObjectionWeight } from "../core/wire.ts";
import { unixNow } from "../std/dates.ts";
import { isDir, readJson, writeJson } from "../std/files.ts";
import type { Analyses } from "./analyses.ts";
import { type ClipLimits, clip, printedEntry, TraceTail } from "./turn_reader.ts";

const SHOWN_LINES = 1000;
const SHOWN_BYTES = 48 * 1024;
const REQUEST_LIMITS: ClipLimits = { lines: 40, bytes: 3000 };
const HAS_NUMBER = /\d/;
const REPORT_NAME = "report.md";
const REPORTS_FOLDER = "analysis";

const LEADS: Readonly<Record<ObjectionWeight, string>> = {
  blocks: "Blocks the claim.",
  weakens: "Weakens it.",
};

export const NOT_AN_ANALYSIS: string = "only a data analysis can be challenged";
export const NOTHING_TO_CHALLENGE: string = "that is not an analyst's answer with a number in it";
export const CARD_SETTLED: string = "that challenge is already sent or dismissed";

export interface Claim {
  readonly request: string;
  readonly answer: string;
  readonly printed: string;
  readonly files: readonly string[];
}

export interface Reviewer {
  review(task: AgentAssignment, signal: AbortSignal): Promise<ReviewVerdict | null>;
}

export interface ReviewRun {
  readonly chat: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: Effort;
}

export interface WatchedTurn extends ReviewRun {
  readonly reviewer: Reviewer;
  readonly signal: AbortSignal;
  readonly hasFailed: () => boolean;
}

export interface ChallengesDependencies {
  readonly file: string;
  readonly log: Pick<UiLog, "load">;
  readonly publish: (message: ChannelMessage) => void;
  readonly analyses: Pick<Analyses, "has">;
  readonly isAutomatic: () => boolean;
}

type Line = ChannelMessage;

function isAnswer(line: Line): line is Extract<Line, { type: "trace" }> {
  return (
    line.type === "trace" &&
    line.kind === "text" &&
    line.role === Role.SOFTWARE_ENGINEER &&
    !line.parent &&
    line.input?.thinking !== true
  );
}

const isRequest = (line: Line): boolean => line.type === "human" && !line.told;

function writtenBy(line: Line): string | null {
  if (line.type !== "trace") return null;
  if (line.kind === "diff") return line.input?.file ?? null;
  const isWrite = line.kind === "tool_use" && (line.tool === "Write" || line.tool === "Edit");
  const file: unknown = isWrite ? line.input?.file_path : null;
  return typeof file === "string" ? file : null;
}

function claimIn(lines: readonly Line[], position: number): Claim | null {
  const answer = lines[position];
  if (answer === undefined || !isAnswer(answer) || !HAS_NUMBER.test(answer.text)) return null;
  const start = lines.slice(0, position).findLastIndex(isRequest);
  if (start < 0) return null;
  const next = lines.findIndex((line, index) => index > position && isRequest(line));
  const turn = lines.slice(start, next < 0 ? lines.length : next);
  const request = turn[0];
  const printed = new TraceTail(SHOWN_BYTES);
  const files = new Set<string>();
  for (const line of turn) {
    const file = writtenBy(line);
    if (file !== null) files.add(file);
    if (line.type !== "trace" || line.parent || line.kind === "rate_limit") continue;
    const entry = printedEntry({ kind: line.kind, tool: line.tool ?? null, text: line.text });
    if (entry !== null) printed.push(entry);
  }
  return {
    request: request?.type === "human" ? request.text : "",
    answer: answer.text,
    printed: clipText(printed.text(), "tail", SHOWN_LINES, SHOWN_BYTES).text,
    files: [...files],
  };
}

function instructionFor(claim: Claim): string {
  return [
    "The human's request:",
    clip(claim.request, "head", REQUEST_LIMITS),
    "",
    "What the analyst ran in that turn and what it printed (long output is cut):",
    claim.printed || "nothing",
    "",
    "The files that turn made or changed:",
    claim.files.join("\n") || "none seen: look for them beside the work",
    "",
    "The answer to challenge:",
    claim.answer,
  ].join("\n");
}

function headingOf(count: number): string {
  if (count === 0) return "Challenge: nothing found";
  return `Challenge: ${count} objection${count === 1 ? "" : "s"}`;
}

function cardText({ objections, checked, startedBy }: ChallengeData): string {
  return [
    headingOf(objections.length),
    ...(startedBy === "app" ? ["Started by the app: a report was written."] : []),
    ...objections.map(({ lead, text }) => `- ${lead} ${text}`),
    ...(checked ? [checked] : []),
  ].join("\n");
}

function forAnalyst(objections: readonly Objection[]): string {
  return [
    "A method reviewer, a second agent, challenged your answer. These objections are the reviewer's, not my own words:",
    ...objections.map(({ lead, text }, index) => `${index + 1}. ${lead} ${text}`),
    "Answer each objection by its number: run what settles it, then say whether it stands and what that does to your claim.",
  ].join("\n");
}

export function reportsIn(cwd: string): Map<string, string> {
  const root = path.join(cwd, REPORTS_FOLDER);
  const found = new Map<string, string>();
  if (!isDir(root)) return found;
  for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const parts = entry.split(path.sep);
    if (parts.at(-1) !== REPORT_NAME || parts.includes("review")) continue;
    const content = readFileSync(path.join(root, entry));
    const file = [REPORTS_FOLDER, ...parts].join("/");
    found.set(file, createHash("sha256").update(content).digest("hex"));
  }
  return found;
}

export class Challenges {
  private readonly dependencies: ChallengesDependencies;

  constructor(dependencies: ChallengesDependencies) {
    this.dependencies = dependencies;
  }

  claimAt(chat: string, row: number): Claim | string {
    const { analyses, log } = this.dependencies;
    if (!analyses.has(chat)) return NOT_AN_ANALYSIS;
    const lines = log.load(chat);
    const claim = claimIn(
      lines,
      lines.findIndex((line) => line.id === row),
    );
    return claim ?? NOTHING_TO_CHALLENGE;
  }

  async run(
    claim: Claim,
    turn: Omit<WatchedTurn, "hasFailed">,
    startedBy: ChallengeData["startedBy"] = "human",
  ): Promise<void> {
    const { chat, cwd, model, effort, reviewer, signal } = turn;
    const task = newAgentTask({
      channel: chat,
      instruction: instructionFor(claim),
      cwd,
      model,
      effort,
    });
    const verdict = await reviewer.review(task, signal);
    if (verdict === null) return;
    const challenge: ChallengeData = {
      card: randomUUID(),
      objections: verdict.objections.map(({ weight, text }) => ({
        weight,
        lead: LEADS[weight],
        text,
      })),
      checked: verdict.checked,
      startedBy,
    };
    this.dependencies.publish({
      type: "notify",
      channel: chat,
      text: cardText(challenge),
      at: unixNow(),
      challenge,
    });
  }

  async around(work: () => Promise<void>, turn: WatchedTurn): Promise<void> {
    const { analyses, isAutomatic } = this.dependencies;
    if (!analyses.has(turn.chat) || !isAutomatic()) return work();
    const before = reportsIn(turn.cwd);
    await work();
    if (turn.hasFailed()) return;
    await this.challengeReports(before, turn);
  }

  private async challengeReports(before: Map<string, string>, turn: WatchedTurn): Promise<void> {
    const { file, log } = this.dependencies;
    const done = new Set(readJson<string[]>(file, []));
    const written = [...reportsIn(turn.cwd)].filter(
      ([report, hash]) => before.get(report) !== hash && !done.has(`${report}:${hash}`),
    );
    if (written.length === 0) return;
    const lines = log.load(turn.chat);
    const claim = claimIn(lines, lines.findLastIndex(isAnswer));
    if (claim === null) return;
    writeJson(file, [...done, ...written.map(([report, hash]) => `${report}:${hash}`)]);
    const files = [...new Set([...claim.files, ...written.map(([report]) => report)])];
    await this.run({ ...claim, files }, turn, "app");
  }

  settle(chat: string, card: string, choice: "send" | "dismiss"): { instruction: string } | string {
    const lines = this.dependencies.log.load(chat);
    const challenge = lines
      .flatMap((line) => (line.type === "notify" && line.challenge ? [line.challenge] : []))
      .find((shown) => shown.card === card);
    const isSettled = lines.some((line) => line.type === "notify" && line.settles === card);
    if (challenge === undefined || isSettled) return CARD_SETTLED;
    const isSend = choice === "send";
    if (isSend && challenge.objections.length === 0) return "there is no objection to send";
    this.dependencies.publish({
      type: "notify",
      channel: chat,
      text: isSend ? "the objections were sent to the analyst" : "challenge dismissed",
      at: unixNow(),
      settles: card,
    });
    return { instruction: isSend ? forAnalyst(challenge.objections) : "" };
  }
}
