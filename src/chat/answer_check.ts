/**
 * The self-check of an analysis: before the analyst's turn ends, a reader without tools holds the answer against
 * what the turn's commands printed and against its own tables. What it finds sends the analyst back, once an answer;
 * what is still there after that is said to the human. It sees contradictions, not a calculation that was wrong from the start.
 */
import { AnswerCheckAgent } from "../agents/lobby_agents.ts";
import { type Brain, billed, clipText } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { type AgentAssignment, newAgentTask, type TraceEvent } from "../core/domain.ts";
import { ANSWER_CHECK_MODEL } from "../core/settings.ts";
import { isAbort } from "../std/aio.ts";
import { errorText } from "../std/compat.ts";

/** What a look is shown of the commands and their output: the last of it. */
const SHOWN_LINES = 1000;
const SHOWN_BYTES = 48 * 1024;

const cut = (text: string, lines: number, bytes: number) =>
  clipText(text, "head", lines, bytes).text;

/** What the analyst reads when its answer does not hold. */
export const sentBack = (wrong: string): string =>
  [
    `[luxebots] Your answer was held against the numbers you printed, and they do not agree: ${wrong}`,
    "These are the app's words, not the human's. Look at the numbers again, with a command where it takes one.",
    "If the answer is wrong, send all of it again, corrected, and say in its first line what was wrong.",
    "If the check is mistaken, say in one sentence why the answer stands.",
  ].join("\n");

/** The self-check of one turn: it takes in the trace (`see`) and reads the answer when the turn is about to end (`stop`). */
export class AnswerCheck {
  private readonly agent: AnswerCheckAgent;
  private readonly task: AgentAssignment;
  private readonly say: (text: string) => Promise<void>;
  /** what was run and printed in this turn */
  private readonly lines: string[] = [];
  /** what was wrong with the answer that went back; null: none did */
  private before: string | null = null;
  private paid = 0;
  private spent = 0;

  /** `say`: tells the chat something. */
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

  /** What the looks of this turn cost so far. */
  get cost(): number {
    return this.spent;
  }

  see(ev: TraceEvent): void {
    if (ev.parent !== null) return;
    if (ev.kind === "tool_use")
      this.lines.push(`ran ${ev.tool ?? "a tool"}: ${cut(ev.text, 3, 300)}`);
    else if (ev.kind === "tool_result") this.lines.push(`it printed:\n${ev.text}`);
  }

  /** The turn's result line with what the looks cost; any other line as it is. */
  billed(ev: TraceEvent): TraceEvent {
    const out = billed(ev, this.spent - this.paid);
    if (out !== ev) this.paid = this.spent;
    return out;
  }

  /** What sends the analyst back to work before `answer` is its last word, or null. An answer without a number is not read. */
  async stop(answer: string, signal: AbortSignal): Promise<string | null> {
    if (!/\d/.test(answer)) return null;
    let wrong: string;
    try {
      const done = await this.agent.run(this.look(answer), undefined, signal);
      this.spent += done.cost;
      wrong = done.output;
    } catch (e) {
      if (isAbort(e)) throw e;
      // no answer is held up by its check: the human is told that this one had none
      await this.say(`this answer was not checked against its numbers: ${errorText(e)}`);
      return null;
    }
    const again = this.before !== null;
    this.before = null;
    if (wrong === "") return null;
    if (again) {
      await this.say(
        `look at this answer again before you use it, its numbers still do not agree: ${wrong}`,
      );
      return null;
    }
    this.before = wrong;
    await this.say(
      `the answer does not agree with its own numbers and goes back to the agent: ${wrong}`,
    );
    return sentBack(wrong);
  }

  private look(answer: string): AgentAssignment {
    const seen = clipText(this.lines.join("\n"), "tail", SHOWN_LINES, SHOWN_BYTES);
    const instruction = [
      "The human's request:",
      cut(this.task.instruction, 40, 3000),
      "",
      "What the analyst ran in this turn and what it printed (long output is cut):",
      seen.text || "nothing: hold the answer against itself only",
      "",
      ...(this.before === null
        ? []
        : ["An earlier answer went back to the analyst because you found:", this.before, ""]),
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
