import { AnswerCheckAgent } from "../agents/lobby_agents.ts";
import { type Brain, clipText } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { type AgentAssignment, newAgentTask, type TraceEvent } from "../core/domain.ts";
import { ANSWER_CHECK_MODEL } from "../core/settings.ts";
import { isAbort } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { type ClipLimits, clip, ReaderBill, TraceTail, type TurnReader } from "./turn_reader.ts";

const SHOWN_LINES = 1000;
const SHOWN_BYTES = 48 * 1024;
const CALL_LIMITS: ClipLimits = { lines: 3, bytes: 300 };
const REQUEST_LIMITS: ClipLimits = { lines: 40, bytes: 3000 };
const HAS_NUMBER = /\d/;

const sentBack = (wrong: string): string =>
  [
    `[luxebots] Your answer was held against the numbers you printed, and they do not agree: ${wrong}`,
    "These are the app's words, not the human's. Look at the numbers again, with a command where it takes one.",
    "If the answer is wrong, send all of it again, corrected, and say in its first line what was wrong.",
    "If the check is mistaken, say in one sentence why the answer stands.",
  ].join("\n");

export class AnswerCheck implements TurnReader {
  private readonly agent: AnswerCheckAgent;
  private readonly task: AgentAssignment;
  private readonly say: (text: string) => Promise<void>;
  private readonly printed = new TraceTail(SHOWN_BYTES);
  private readonly bill = new ReaderBill();
  private sentBackFor: string | null = null;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    task: AgentAssignment,
    say: (text: string) => Promise<void>,
  ) {
    this.agent = new AnswerCheckAgent(brain, sessions);
    this.task = task;
    this.say = say;
  }

  get cost(): number {
    return this.bill.cost;
  }

  see(event: TraceEvent): void {
    if (event.parent !== null) return;
    if (event.kind === "tool_use") {
      this.printed.push(`ran ${event.tool ?? "a tool"}: ${clip(event.text, "head", CALL_LIMITS)}`);
    } else if (event.kind === "tool_result") this.printed.push(`it printed:\n${event.text}`);
  }

  billed(event: TraceEvent): TraceEvent {
    return this.bill.billed(event);
  }

  async stop(answer: string, signal: AbortSignal): Promise<string | null> {
    if (!HAS_NUMBER.test(answer)) return null;
    const wrong: string | null = await this.findContradiction(answer, signal);
    if (wrong === null) return null;
    const isSecondTry: boolean = this.sentBackFor !== null;
    this.sentBackFor = null;
    if (wrong === "") return null;
    if (isSecondTry) {
      await this.say(
        `look at this answer again before you use it, its numbers still do not agree: ${wrong}`,
      );
      return null;
    }
    this.sentBackFor = wrong;
    await this.say(
      `the answer does not agree with its own numbers and goes back to the agent: ${wrong}`,
    );
    return sentBack(wrong);
  }

  private async findContradiction(answer: string, signal: AbortSignal): Promise<string | null> {
    try {
      const done = await this.agent.run(this.readingTask(answer), undefined, signal);
      this.bill.add(done.costUsd);
      return done.output;
    } catch (error) {
      if (isAbort(error)) throw error;
      await this.say(`this answer was not checked against its numbers: ${errorText(error)}`);
      return null;
    }
  }

  private readingTask(answer: string): AgentAssignment {
    const seen = clipText(this.printed.text(), "tail", SHOWN_LINES, SHOWN_BYTES);
    const earlier: string[] =
      this.sentBackFor === null
        ? []
        : ["An earlier answer went back to the analyst because you found:", this.sentBackFor, ""];
    const instruction: string = [
      "The human's request:",
      clip(this.task.instruction, "head", REQUEST_LIMITS),
      "",
      "What the analyst ran in this turn and what it printed (long output is cut):",
      seen.text || "nothing: hold the answer against itself only",
      "",
      ...earlier,
      "The answer:",
      answer,
    ].join("\n");
    return newAgentTask({
      channel: this.task.channel,
      instruction,
      cwd: this.task.cwd,
      model: ANSWER_CHECK_MODEL,
      effort: "medium",
    });
  }
}
