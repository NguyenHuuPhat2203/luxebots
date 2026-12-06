/**
 * The watchdog: a cheap reviewer that watches one running turn of a chat's developer and speaks
 * up before the human's gate. While the turn runs it is shown the turn's trace; after a file
 * write, or after a few tool results, it reads what the developer did since its last look
 * (one review at a time, a few per turn, a little money per turn) and answers `none`, `nit`,
 * `concern` or `blocker`. What each does is the lobby's to carry out (`WatchHost`).
 */
import { type Verdict, WatchdogAgent } from "../agents/lobby_agents.ts";
import { type Brain, clipText, costLine } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { type AgentTask, newAgentTask, type TraceEvent } from "../core/domain.ts";
import type { Settings } from "../core/settings.ts";
import type { WatchSeverity } from "../core/wire.ts";
import { type Handle, isAbort } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText } from "../std/compat.ts";

/** Tool results between two looks, when no file was written. */
const EVERY = 6;
/** Reviews of one turn at most. */
const MOST = 6;
/** What the reviews of one turn may cost in all (USD): past it the watchdog stops looking. */
const CAP_USD = 0.1;
/** What one look is shown of the trace: its last lines and bytes. */
const SHOWN_LINES = 300;
const SHOWN_BYTES = 24 * 1024;
/** What the developer reads and the human sees of a note: a note is short. */
const NOTE_BYTES = 600;

/** Where a watch sends what it concludes: the lobby's side of a chat. */
export interface WatchHost {
  /** a note of `severity` for the human (a `blocker` is raised as an alert) */
  say(severity: WatchSeverity, note: string): void;
  /** `text` as the watchdog's note to the developer, read at its next step; false: it listens no more */
  steer(text: string): boolean;
}

/** What the developer reads of a note that is steered into its turn: labelled, so it never passes for the human's words. */
export const steerText = (severity: WatchSeverity, note: string): string =>
  `[watchdog, ${severity}] ${note}`;

const cut = (text: string, clip: "head" | "tail", lines: number, bytes: number): string =>
  clipText(text, clip, lines, bytes).text;

/** One top-level trace step as a line of the transcript a look reads; null: not worth showing. */
function lineOf(ev: TraceEvent): string | null {
  switch (ev.kind) {
    case "text":
      return ev.input?.thinking ? null : `developer: ${cut(ev.text, "head", 12, 1500)}`;
    case "tool_use":
      return `call ${ev.tool ?? "tool"}: ${cut(ev.text, "head", 3, 300)}`;
    case "tool_result":
      return `result${ev.input?.is_error ? " (failed)" : ""}: ${cut(ev.text, "tail", 8, 600)}`;
    case "diff":
      return `diff of ${String(ev.input?.file ?? "a file")}:\n${cut(ev.text, "head", 60, 4000)}`;
    default:
      return null;
  }
}

/** Starts the watch of a developer's turn when the human turned the watchdog on. */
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

  /**
   * The watch of `task`'s turn (`seat`: whose it is when not the owner's), or null while the
   * watchdog is off. `end` it when the turn is over.
   */
  watch(task: AgentTask, seat: string | null, host: WatchHost): Watch | null {
    const model = this.settings.watchdog();
    if (model === null) return null;
    const agent = new WatchdogAgent(this.brain, this.sessions, seat === null ? {} : { seat });
    return new Watch(agent, this.background, task, model, host);
  }
}

/** The watchdog on one turn: it takes in the trace (`see`) and reviews now and then. */
export class Watch {
  private readonly agent: WatchdogAgent;
  private readonly background: Background;
  private readonly task: AgentTask;
  private readonly model: string;
  private readonly host: WatchHost;
  /** the transcript since the last look */
  private lines: string[] = [];
  /** since the last look: tool calls made, tool results (and diffs) seen, and whether a file was written */
  private calls = 0;
  private results = 0;
  private wrote = false;
  /** a steer is on its way: the next look waits for the developer's next tool call */
  private steered = false;
  private looks = 0;
  private paid = 0;
  private spent = 0;
  private flying: Handle<void> | null = null;
  private over = false;
  /** what it said so far this turn, for its next look */
  private readonly said: string[] = [];

  constructor(
    agent: WatchdogAgent,
    background: Background,
    task: AgentTask,
    model: string,
    host: WatchHost,
  ) {
    this.agent = agent;
    this.background = background;
    this.task = task;
    this.model = model;
    this.host = host;
  }

  /** What the reviews of this turn cost so far. */
  get cost(): number {
    return this.spent;
  }

  /** One step of the developer's run (subagents' steps are not watched); may start a review. */
  see(ev: TraceEvent): void {
    if (this.over || ev.parent !== null) return;
    const line = lineOf(ev);
    if (line !== null) this.lines.push(line);
    if (ev.kind === "tool_use") {
      this.calls += 1;
      this.steered = false; // it made a call after the steer: it has acted on it, or not
    } else if (ev.kind === "tool_result" || ev.kind === "diff") {
      this.results += 1;
      this.wrote ||= ev.kind === "diff";
    }
    if (this.due()) this.flying = this.background.spawn((signal) => this.review(signal));
  }

  /**
   * The turn's result line, with what the reviews cost since the last one added to its cost
   * and its cost line; any other line as it is.
   */
  billed(ev: TraceEvent): TraceEvent {
    const extra = this.spent - this.paid;
    if (ev.kind !== "result" || ev.parent !== null || ev.input === null || extra === 0) return ev;
    const was = ev.input;
    if (typeof was.cost_usd !== "number") return ev;
    this.paid = this.spent;
    const input = { ...was, cost_usd: was.cost_usd + extra };
    const line = (i: Record<string, unknown>) =>
      costLine({
        cost_usd: Number(i.cost_usd),
        tokens: Number(i.tokens),
        duration_ms: Number(i.duration_ms),
      });
    return { ...ev, input, text: ev.text === line(was) ? line(input) : ev.text };
  }

  /** The turn is over: a review still running is dropped, and so is its answer. */
  end(): void {
    this.over = true;
    this.flying?.abort();
  }

  /**
   * Time for a look: none in flight, the last one's steer acted on, reviews and money left, and
   * the developer called a tool since the last look and wrote a file or went on for a while.
   */
  private due(): boolean {
    if (this.flying !== null && !this.flying.done) return false;
    if (this.steered || this.looks >= MOST || this.spent >= CAP_USD) return false;
    return this.calls > 0 && (this.wrote || this.results >= EVERY);
  }

  private async review(signal: AbortSignal): Promise<void> {
    this.looks += 1;
    const task = newAgentTask({
      channel: this.task.channel,
      instruction: this.prompt(),
      cwd: this.task.cwd,
      model: this.model,
      effort: "low",
    });
    this.lines = [];
    this.calls = this.results = 0;
    this.wrote = false;
    try {
      const done = await this.agent.run(task, undefined, signal);
      if (this.over) return; // the turn ended while it read: what it says is about a turn that is past
      this.spent += done.cost;
      this.speak(done.output);
    } catch (e) {
      // a review that fails is dropped: the watchdog is an extra, never a reason to fail the turn
      if (!isAbort(e)) console.error(`watchdog: a review failed: ${errorText(e)}`);
    }
  }

  private speak({ severity, note }: Verdict): void {
    if (severity === "none" || note === "") return;
    const text = cut(note, "head", 6, NOTE_BYTES);
    this.said.push(`${severity}: ${text}`);
    this.host.say(severity, text);
    if (severity === "nit" || !this.host.steer(steerText(severity, text))) return;
    // what the developer did meanwhile came before the steer: the next look needs a step after it
    this.steered = true;
    this.calls = this.results = 0;
    this.wrote = false;
  }

  /** What a look reads: the human's request, its own notes so far, and the transcript since its last look. */
  private prompt(): string {
    const seen = clipText(this.lines.join("\n"), "tail", SHOWN_LINES, SHOWN_BYTES);
    const left = seen.total_lines === undefined ? "" : "(earlier steps left out)\n";
    return [
      "The human's request of this turn:",
      cut(this.task.instruction, "head", 40, 3000),
      "",
      "Your notes so far in this turn:",
      this.said.length > 0 ? this.said.map((n) => `- ${n}`).join("\n") : "none",
      "",
      "What the developer did since your last look:",
      `${left}${seen.text}`,
    ].join("\n");
  }
}
