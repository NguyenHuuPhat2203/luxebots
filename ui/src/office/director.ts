import type { ChannelMessage } from "../../../src/core/wire.ts";
import { formatDuration } from "../blocks.ts";
import { agentName, resultInput, subagentState } from "../feed.ts";
import { money } from "../format.ts";
import { slipId } from "../slips.ts";
import { toolInfo } from "../tool_table.ts";
import type { TraceMessage } from "../types.ts";

export type Icon = "wait" | "error" | "think" | "done";

export type Label = {
  readonly text: string;
  readonly startedAt?: number;
  readonly isFading?: boolean;
};

export type Action =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "fetch" }
  | { kind: "read" }
  | { kind: "write" }
  | { kind: "type" }
  | { kind: "gate" }
  | { kind: "release"; approved: boolean }
  | { kind: "say"; text: string }
  | { kind: "idle"; isStanding: boolean }
  | { kind: "status"; icon: Icon | null }
  | { kind: "label"; label: Label | null };

export type Cue = { figureId: string; role: string; isSubagent: boolean; action: Action };

const IDLE_AFTER_MS = 20_000;
const MAX_TARGET_LENGTH = 24;
const SUBAGENT_PREFIX = "sub:";

export const GATE_ROLE: Record<string, string> = {
  spec: "business-analyst",
  plan: "tech-lead",
  change: "software-engineer",
  bugs: "quality-assurance",
  done: "devops-engineer",
};
const UNKNOWN_GATE_ROLE = "business-analyst";
const CHAT_SLIP_ROLE = "software-engineer";

type AskMessage = Extract<ChannelMessage, { type: "ask" }>;

type OpenSlip = { readonly channel: string; readonly slip: string; readonly role: string };

type ToolCall = {
  readonly tool: string;
  readonly text: string;
  readonly startedAt: number;
  readonly channel: string;
};

type FigureState = {
  readonly role: string;
  readonly isSubagent: boolean;
  readonly openToolCalls: Map<string, ToolCall>;
  isThinking: boolean;
  channel: string;
  errorScope: "until-next-tool" | "until-next-trace" | null;
  hasFinished: boolean;
  summary: string | null;
  progress: string | null;
  lastTraceAtMs: number;
  isIdle: boolean;
  emittedIcon: Icon | null;
  emittedLabel: Label | null;
};

type Step = {
  readonly message: TraceMessage;
  readonly figureId: string;
  readonly figure: FigureState;
  readonly cues: Cue[];
  readonly now: number;
};

function shortTarget(text: string): string {
  let line = text.trim().split("\n")[0];
  const isPath = /^[^\s]*[\\/][^\s]*$/.test(line);
  if (isPath)
    line =
      line
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() || line;
  return line.length > MAX_TARGET_LENGTH ? `${line.slice(0, MAX_TARGET_LENGTH - 1)}…` : line;
}

function isSameLabel(first: Label | null, second: Label | null): boolean {
  if (!first || !second) return first === second;
  return (
    first.text === second.text &&
    first.startedAt === second.startedAt &&
    first.isFading === second.isFading
  );
}

function labelOf(figure: FigureState): Label | null {
  if (figure.isSubagent) return figure.progress ? { text: figure.progress } : null;
  let latest: ToolCall | undefined;
  for (const call of figure.openToolCalls.values()) latest = call;
  if (latest) return { text: `${latest.tool} ${latest.text}`.trim(), startedAt: latest.startedAt };
  return figure.summary ? { text: figure.summary, isFading: true } : null;
}

function cue(cues: Cue[], figureId: string, figure: FigureState, action: Action): void {
  cues.push({ figureId, role: figure.role, isSubagent: figure.isSubagent, action });
}

function closeEditedCall(figure: FigureState, call: string | null | undefined): void {
  if (call && figure.openToolCalls.delete(call)) return;
  const open = [...figure.openToolCalls];
  const edit = open.findLast(([, started]) => toolInfo(started.tool)?.edit) ?? open.at(-1);
  if (edit) figure.openToolCalls.delete(edit[0]);
}

export class Director {
  private readonly subagentRoles = new Map<string, string>();
  private readonly subagentCallers = new Map<string, string>();
  private readonly openSlips: OpenSlip[] = [];
  private readonly figures = new Map<string, FigureState>();

  direct(batch: ChannelMessage[], now: number = Date.now()): Cue[] {
    const cues: Cue[] = [];
    for (const message of batch) this.apply(message, cues, now);
    return cues;
  }

  tick(now: number = Date.now()): Cue[] {
    const cues: Cue[] = [];
    for (const [figureId, figure] of this.figures) {
      if (!this.hasGoneQuiet(figure, now)) continue;
      figure.isIdle = true;
      figure.isThinking = false;
      cue(cues, figureId, figure, { kind: "idle", isStanding: true });
      this.sync(figureId, figure, cues);
    }
    return cues;
  }

  seat(roles: string[], now: number = Date.now()): void {
    for (const role of roles)
      this.figureState(role, { role, isSubagent: false }).lastTraceAtMs ||= now;
  }

  private hasGoneQuiet(figure: FigureState, now: number): boolean {
    if (figure.isSubagent || figure.isIdle || !figure.lastTraceAtMs) return false;
    if (now - figure.lastTraceAtMs < IDLE_AFTER_MS || figure.openToolCalls.size) return false;
    return !this.isWaiting(figure.role);
  }

  private isWaiting(role: string): boolean {
    return this.openSlips.some((open) => open.role === role);
  }

  private apply(message: ChannelMessage, cues: Cue[], now: number): void {
    switch (message.type) {
      case "trace":
        this.trace(message, cues, now);
        break;
      case "ask":
        this.openSlip(message, cues, now);
        break;
      case "decision": {
        const open = this.openSlips.find((candidate) => candidate.slip === slipId(message));
        if (open) this.close(open, { approved: message.approved, cues, now });
        break;
      }
      case "state":
        if (message.state === "halted" || message.state === "declined")
          this.closeAll(message.channel, cues, now);
        break;
      case "reset":
        this.closeAll(message.channel, cues, now);
        break;
      case "turn":
        if (!message.running) this.endTurn(message.channel, cues);
        break;
    }
  }

  private openSlip(message: AskMessage, cues: Cue[], now: number): void {
    const role =
      message.kind === "gate" ? (GATE_ROLE[message.gate] ?? UNKNOWN_GATE_ROLE) : CHAT_SLIP_ROLE;
    const slip = slipId(message);
    if (this.openSlips.some((open) => open.slip === slip)) return;
    if (!this.isWaiting(role))
      cues.push({ figureId: role, role, isSubagent: false, action: { kind: "gate" } });
    this.openSlips.push({ channel: message.channel, slip, role });
    this.settle(role, now, cues);
  }

  private close(
    open: OpenSlip,
    { approved, cues, now }: { approved: boolean; cues: Cue[]; now: number },
  ): void {
    this.openSlips.splice(this.openSlips.indexOf(open), 1);
    const { role } = open;
    if (!this.isWaiting(role))
      cues.push({
        figureId: role,
        role,
        isSubagent: false,
        action: { kind: "release", approved },
      });
    this.settle(role, now, cues);
  }

  private closeAll(channel: string, cues: Cue[], now: number): void {
    for (const open of this.openSlips.filter((candidate) => candidate.channel === channel))
      this.close(open, { approved: false, cues, now });
  }

  private endTurn(channel: string, cues: Cue[]): void {
    for (const [figureId, figure] of [...this.figures]) {
      if (figure.isSubagent) {
        if (figure.channel === channel)
          this.leave(figureId.slice(SUBAGENT_PREFIX.length), { hasFailed: false, cues });
        continue;
      }
      for (const [call, started] of figure.openToolCalls)
        if (started.channel === channel) figure.openToolCalls.delete(call);
      if (figure.channel === channel) figure.isThinking = false;
      this.sync(figureId, figure, cues);
    }
  }

  private settle(role: string, now: number, cues: Cue[]): void {
    const figure = this.figureState(role, { role, isSubagent: false });
    figure.lastTraceAtMs = now;
    figure.isIdle = false;
    this.sync(role, figure, cues);
  }

  private figureState(
    figureId: string,
    { role, isSubagent }: { role: string; isSubagent: boolean },
  ): FigureState {
    let figure = this.figures.get(figureId);
    if (!figure) {
      figure = {
        role,
        isSubagent,
        openToolCalls: new Map(),
        isThinking: false,
        channel: "",
        errorScope: null,
        hasFinished: false,
        summary: null,
        progress: null,
        lastTraceAtMs: 0,
        isIdle: false,
        emittedIcon: null,
        emittedLabel: null,
      };
      this.figures.set(figureId, figure);
    }
    return figure;
  }

  private iconOf(figure: FigureState): Icon | null {
    if (!figure.isSubagent && this.isWaiting(figure.role)) return "wait";
    if (figure.errorScope) return "error";
    if (figure.isThinking && !figure.openToolCalls.size) return "think";
    return figure.hasFinished ? "done" : null;
  }

  private sync(figureId: string, figure: FigureState, cues: Cue[]): void {
    const icon = this.iconOf(figure);
    if (icon !== figure.emittedIcon) {
      figure.emittedIcon = icon;
      cue(cues, figureId, figure, { kind: "status", icon });
    }
    const label = labelOf(figure);
    if (!isSameLabel(label, figure.emittedLabel)) {
      figure.emittedLabel = label;
      cue(cues, figureId, figure, { kind: "label", label });
    }
  }

  private leave(call: string, { hasFailed, cues }: { hasFailed: boolean; cues: Cue[] }): void {
    const figureId = `${SUBAGENT_PREFIX}${call}`;
    const role = this.subagentRoles.get(call);
    if (role === undefined) return;
    const figure = this.figureState(figureId, { role, isSubagent: true });
    if (hasFailed) {
      this.markCaller(call, cues);
      figure.errorScope = "until-next-tool";
    }
    this.sync(figureId, figure, cues);
    cue(cues, figureId, figure, { kind: "leave" });
    this.figures.delete(figureId);
  }

  private markCaller(call: string, cues: Cue[]): void {
    const callerId = this.subagentCallers.get(call) ?? "";
    const caller = this.figures.get(callerId);
    if (!caller) return;
    caller.errorScope = "until-next-tool";
    this.sync(callerId, caller, cues);
  }

  private task(message: TraceMessage, cues: Cue[]): void {
    const { call, text } = message;
    if (!call) return;
    const role = this.subagentRoles.get(call);
    if (role === undefined) return;
    const state = subagentState(message);
    if (state !== "running") {
      this.leave(call, { hasFailed: state !== "done", cues });
      return;
    }
    if (!text) return;
    const figureId = `${SUBAGENT_PREFIX}${call}`;
    const figure = this.figureState(figureId, { role, isSubagent: true });
    figure.channel = message.channel;
    figure.progress = text;
    cue(cues, figureId, figure, { kind: "say", text });
    this.sync(figureId, figure, cues);
  }

  private trace(message: TraceMessage, cues: Cue[], now: number): void {
    if (message.kind === "rate_limit") return;
    if (message.kind === "task") {
      this.task(message, cues);
      return;
    }
    const { parent } = message;
    const subagentRole = parent ? this.subagentRoles.get(parent) : undefined;
    if (parent && !subagentRole) return;
    const isSubagent = !!parent;
    if (message.kind === "result" && isSubagent) return;
    const figureId = parent ? `${SUBAGENT_PREFIX}${parent}` : message.role;
    const role = subagentRole ?? message.role;
    const figure = this.figureState(figureId, { role, isSubagent });
    const step: Step = { message, figureId, figure, cues, now };
    this.wake(step);
    this.act(step);
    this.sync(figureId, figure, cues);
  }

  private wake({ message, figureId, figure, cues, now }: Step): void {
    figure.channel = message.channel;
    figure.lastTraceAtMs = now;
    if (figure.isIdle) {
      figure.isIdle = false;
      cue(cues, figureId, figure, { kind: "idle", isStanding: false });
    }
    if (message.kind === "result") return;
    figure.hasFinished = false;
    figure.summary = null;
    if (figure.errorScope === "until-next-trace") figure.errorScope = null;
  }

  private act(step: Step): void {
    const { message, figureId, figure, cues } = step;
    switch (message.kind) {
      case "delta":
        figure.isThinking = figure.openToolCalls.size === 0;
        break;
      case "text":
        if (message.input?.thinking) break;
        figure.isThinking = false;
        cue(cues, figureId, figure, { kind: "say", text: message.text });
        break;
      case "tool_use":
        this.startTool(step);
        break;
      case "diff":
        closeEditedCall(figure, message.call);
        figure.isThinking = false;
        figure.errorScope = null;
        cue(cues, figureId, figure, { kind: "write" });
        break;
      case "tool_result":
        this.endTool(step);
        break;
      case "result":
        this.endRun(figure, message);
        break;
    }
  }

  private startTool({ message, figureId, figure, cues, now }: Step): void {
    const tool = message.tool ?? "";
    figure.isThinking = false;
    figure.errorScope = null;
    figure.openToolCalls.set(message.call ?? `#${figure.openToolCalls.size}`, {
      tool,
      text: shortTarget(message.text),
      startedAt: now,
      channel: message.channel,
    });
    if (tool === "Agent" && message.call) {
      const name = agentName(message);
      this.subagentRoles.set(message.call, name);
      this.subagentCallers.set(message.call, figureId);
      cue(cues, figureId, figure, { kind: "type" });
      cues.push({
        figureId: `${SUBAGENT_PREFIX}${message.call}`,
        role: name,
        isSubagent: true,
        action: { kind: "enter" },
      });
    } else if (toolInfo(tool)?.fetch) cue(cues, figureId, figure, { kind: "fetch" });
    else if (toolInfo(tool)?.edit) cue(cues, figureId, figure, { kind: "write" });
    else cue(cues, figureId, figure, { kind: "type" });
  }

  private endTool({ message, figure, cues }: Step): void {
    const { call, parent } = message;
    if (call) figure.openToolCalls.delete(call);
    if (resultInput(message).isError) figure.errorScope = "until-next-tool";
    if (parent || !call || !this.subagentRoles.has(call)) return;
    if (subagentState(undefined, message) !== "running")
      this.leave(call, { hasFailed: false, cues });
  }

  private endRun(figure: FigureState, message: TraceMessage): void {
    const result = resultInput(message);
    figure.openToolCalls.clear();
    figure.isThinking = false;
    if (result.isError) figure.errorScope = "until-next-trace";
    else figure.hasFinished = true;
    figure.summary = `${money(result.costUsd ?? 0, 2)} · ${formatDuration(result.durationMs ?? 0)}`;
  }
}
