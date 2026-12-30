/**
 * The subagents a chat's developer has started and the control of its running request: what a
 * human needs to stop one of them or to find the one to steer or revive. Subagents are learned
 * from the run's `task` trace lines (and, for a chat the process has not run yet, from the lines
 * its log kept), so they are known after the turn ends and after a restart.
 */
import type { BrainRequest, TraceListener } from "../core/domain.ts";

/** How a subagent stands: `stopped` is a human's Stop or a run cut off before its end was seen. */
export type Standing = "running" | "done" | "failed" | "stopped";

/** One subagent of a chat. `id` is its task id: what `Query.stopTask` and `SendMessage` name it by. */
export interface Spawned {
  readonly id: string;
  readonly description: string;
  readonly standing: Standing;
}

/** A trace line, as far as the fleet reads it: a `task` line's text and its `input.task_id`. */
export interface TaskLine {
  readonly kind: string;
  readonly text: string;
  readonly input?: unknown;
}

/** What `stop` did: `stopped`, or why nothing was (no turn runs, no such subagent, it ended already). */
export type Stopped = "stopped" | "idle" | "unknown" | "over";

/** What the fleet keeps of one subagent: its description, and how it ended (undefined: not yet). */
interface SubagentRecord {
  description: string;
  ended?: Standing;
}

type Control = NonNullable<Parameters<NonNullable<BrainRequest["onControl"]>>[0]>;

/** How a task's last word ends it; anything else (`running`, `pending`, `paused`) does not. */
const ENDS: Readonly<Record<string, Standing>> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};

export class Fleet {
  private readonly history: (channel: string) => readonly TaskLine[];
  /** channel -> its subagents by task id, the first line's text being the description */
  private readonly seen = new Map<string, Map<string, SubagentRecord>>();
  /** channel -> the control of its running request */
  private readonly live = new Map<string, Control>();

  /** `history`: the trace lines a chat's log kept, read once for a chat this process has not seen run. */
  constructor(history: (channel: string) => readonly TaskLine[] = () => []) {
    this.history = history;
  }

  private known(channel: string): Map<string, SubagentRecord> {
    let mine = this.seen.get(channel);
    if (mine === undefined) {
      mine = new Map();
      this.seen.set(channel, mine);
      // ponytail: reads the chat's whole log once per chat and process; keep the task lines apart if logs get big
      for (const line of this.history(channel)) this.note(mine, line);
    }
    return mine;
  }

  private note(mine: Map<string, SubagentRecord>, line: TaskLine): void {
    if (line.kind !== "task") return;
    const input = (line.input ?? {}) as Record<string, unknown>;
    const id = input.taskId;
    // a background shell has a task id too, and is not a subagent
    if (
      typeof id !== "string" ||
      (input.taskType !== undefined && input.taskType !== "local_agent")
    ) {
      return;
    }
    const status = typeof input.status === "string" ? input.status : "running";
    const entry = mine.get(id) ?? { description: line.text };
    entry.ended = ENDS[status];
    mine.set(id, entry);
  }

  /**
   * A request of `channel` begins: its trace (`trace` with the task lines read off it first;
   * undefined when nobody listens) and the `on_control` that holds the request's control while it runs.
   */
  watch(
    channel: string,
    trace: TraceListener | undefined,
  ): { trace: TraceListener | undefined; control: NonNullable<BrainRequest["onControl"]> } {
    const mine = this.known(channel);
    let held: Control | null = null;
    return {
      trace:
        trace === undefined
          ? undefined
          : (event) => {
              this.note(mine, event);
              trace(event);
            },
      control: (control) => {
        if (control !== null) {
          held = control;
          this.live.set(channel, control);
        } else if (this.live.get(channel) === held) {
          this.live.delete(channel);
        }
      },
    };
  }

  /** The chat's subagents, in the order they started. One that never reported its end while no request runs was cut off: `stopped`. */
  list(channel: string): Spawned[] {
    const running = this.live.has(channel);
    return [...this.known(channel)].map(([id, { description, ended }]) => ({
      id,
      description,
      standing: ended ?? (running ? "running" : "stopped"),
    }));
  }

  /** The subagent `id` of the chat, or null. */
  find(channel: string, id: string): Spawned | null {
    return this.list(channel).find((s) => s.id === id) ?? null;
  }

  /** Stop subagent `id` of the request running in `channel`; the request goes on. */
  async stop(channel: string, id: string): Promise<Stopped> {
    const control = this.live.get(channel);
    if (control === undefined) return "idle";
    const one = this.find(channel, id);
    if (one === null) return "unknown";
    if (one.standing !== "running") return "over";
    await control.stopTask(id);
    return "stopped";
  }
}
