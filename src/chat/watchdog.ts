import { WatchdogAgent, type WatchdogVerdict } from "../agents/lobby_agents.ts";
import { type Brain, clipText } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { type AgentAssignment, newAgentTask, type TraceEvent } from "../core/domain.ts";
import type { Settings } from "../core/settings.ts";
import type { WatchSeverity } from "../core/wire.ts";
import { isAbort, type TaskHandle } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText } from "../std/compat.ts";
import type { Seat } from "./seats.ts";
import { type ClipLimits, clip, ReaderBill, TraceTail, type TurnReader } from "./turn_reader.ts";

const RESULTS_PER_LOOK = 6;
const MAX_LOOKS = 6;
const MAX_TURN_COST_USD = 0.1;
const SHOWN_LINES = 300;
const SHOWN_BYTES = 24 * 1024;
const TEXT_LIMITS: ClipLimits = { lines: 12, bytes: 1500 };
const CALL_LIMITS: ClipLimits = { lines: 3, bytes: 300 };
const RESULT_LIMITS: ClipLimits = { lines: 8, bytes: 600 };
const DIFF_LIMITS: ClipLimits = { lines: 60, bytes: 4000 };
const NOTE_LIMITS: ClipLimits = { lines: 6, bytes: 600 };
const REQUEST_LIMITS: ClipLimits = { lines: 40, bytes: 3000 };

export interface WatchHost {
  say(severity: WatchSeverity, note: string): void;
  steer(text: string): boolean;
}

export const steerText = (severity: WatchSeverity, note: string): string =>
  `[watchdog, ${severity}] ${note}`;

function lineOf(event: TraceEvent): string | null {
  switch (event.kind) {
    case "text":
      return event.input?.thinking ? null : `developer: ${clip(event.text, "head", TEXT_LIMITS)}`;
    case "tool_use":
      return `call ${event.tool ?? "tool"}: ${clip(event.text, "head", CALL_LIMITS)}`;
    case "tool_result":
      return `result${event.input?.isError ? " (failed)" : ""}: ${clip(event.text, "tail", RESULT_LIMITS)}`;
    case "diff":
      return `diff of ${String(event.input?.file ?? "a file")}:\n${clip(event.text, "head", DIFF_LIMITS)}`;
    default:
      return null;
  }
}

export class Watchdog {
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly background: Background;
  private readonly settings: Pick<Settings, "watchdog">;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    background: Background,
    settings: Pick<Settings, "watchdog">,
  ) {
    this.brain = brain;
    this.sessions = sessions;
    this.background = background;
    this.settings = settings;
  }

  watch(task: AgentAssignment, seat: Seat | null, host: WatchHost): Watch | null {
    const model: string | null = this.settings.watchdog();
    if (model === null) return null;
    const agent = new WatchdogAgent(this.brain, this.sessions, seat === null ? {} : { seat });
    return new Watch({ agent, background: this.background, task, model, host });
  }
}

export interface WatchDependencies {
  agent: WatchdogAgent;
  background: Background;
  task: AgentAssignment;
  model: string;
  host: WatchHost;
}

export class Watch implements TurnReader {
  private readonly dependencies: WatchDependencies;
  private readonly sinceLastLook = new TraceTail(SHOWN_BYTES);
  private readonly bill = new ReaderBill();
  private readonly notes: string[] = [];
  private calls: number = 0;
  private results: number = 0;
  private hasWritten: boolean = false;
  private isAwaitingCall: boolean = false;
  private looks: number = 0;
  private runningReview: TaskHandle<void> | null = null;
  private isOver: boolean = false;

  constructor(dependencies: WatchDependencies) {
    this.dependencies = dependencies;
  }

  get cost(): number {
    return this.bill.cost;
  }

  see(event: TraceEvent): void {
    if (this.isOver || event.parent !== null || this.isSpent()) return;
    const line: string | null = lineOf(event);
    if (line !== null) this.sinceLastLook.push(line);
    this.count(event);
    if (this.isDue()) {
      this.runningReview = this.dependencies.background.spawn((signal) => this.review(signal));
    }
  }

  billed(event: TraceEvent): TraceEvent {
    return this.bill.billed(event);
  }

  end(): void {
    this.isOver = true;
    this.runningReview?.abort();
  }

  private isSpent(): boolean {
    return this.looks >= MAX_LOOKS || this.bill.cost >= MAX_TURN_COST_USD;
  }

  private count(event: TraceEvent): void {
    if (event.kind === "tool_use") {
      this.calls += 1;
      this.isAwaitingCall = false;
    } else if (event.kind === "tool_result" || event.kind === "diff") {
      this.results += 1;
      this.hasWritten ||= event.kind === "diff";
    }
  }

  private isDue(): boolean {
    if (this.runningReview !== null && !this.runningReview.done) return false;
    if (this.isAwaitingCall || this.isSpent()) return false;
    return this.calls > 0 && (this.hasWritten || this.results >= RESULTS_PER_LOOK);
  }

  private startNewStretch(): void {
    this.calls = 0;
    this.results = 0;
    this.hasWritten = false;
  }

  private async review(signal: AbortSignal): Promise<void> {
    this.looks += 1;
    const task: AgentAssignment = newAgentTask({
      channel: this.dependencies.task.channel,
      instruction: this.prompt(),
      cwd: this.dependencies.task.cwd,
      model: this.dependencies.model,
      effort: "low",
    });
    this.sinceLastLook.clear();
    this.startNewStretch();
    try {
      const done = await this.dependencies.agent.run(task, undefined, signal);
      if (this.isOver) return;
      this.bill.add(done.costUsd);
      this.speak(done.output);
    } catch (error) {
      if (!isAbort(error)) console.error(`watchdog: a review failed: ${errorText(error)}`);
    }
  }

  private speak({ severity, note }: WatchdogVerdict): void {
    if (severity === "none" || note === "") return;
    const text: string = clip(note, "head", NOTE_LIMITS);
    this.notes.push(`${severity}: ${text}`);
    const { host } = this.dependencies;
    host.say(severity, text);
    if (severity === "nit" || !host.steer(steerText(severity, text))) return;
    this.isAwaitingCall = true;
    this.startNewStretch();
  }

  private prompt(): string {
    const seen = clipText(this.sinceLastLook.text(), "tail", SHOWN_LINES, SHOWN_BYTES);
    const leftOut: string = seen.totalLines === undefined ? "" : "(earlier steps left out)\n";
    return [
      "The human's request of this turn:",
      clip(this.dependencies.task.instruction, "head", REQUEST_LIMITS),
      "",
      "Your notes so far in this turn:",
      this.notes.length > 0 ? this.notes.map((note) => `- ${note}`).join("\n") : "none",
      "",
      "What the developer did since your last look:",
      `${leftOut}${seen.text}`,
    ].join("\n");
  }
}
