/**
 * What a human does to one running agent beside the chat's Stop: stop a subagent of the chat's
 * developer, steer it or revive it with words, or stop one task of a feature. The words reach a
 * subagent through the developer (the SDK has no way into a subagent), which passes them on with
 * `SendMessage`; a feature's task takes no words, its run is a single message. The web's routes
 * and the `/subagent` command both go through here and say the same things.
 */
import type { Fleet } from "../chat/fleet.ts";
import type { Steering } from "../chat/steering.ts";
import type { Toolkit } from "../core/domain.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { Handle } from "../std/aio.ts";
import type { SteerResult } from "./project.ts";

/** What was done, in words for a human; `turn`: a turn started with the words (the caller may wait for it). */
export interface Answer {
  readonly ok: boolean;
  readonly note: string;
  readonly turn?: Handle<void>;
}

/** Puts `text` before the chat's developer (see `steer`); `shown` is what the transcript keeps of it. */
export type Tell = (
  chat: string,
  text: string,
  opts: { shown: string; kit: Toolkit | null },
) => SteerResult;

const NO_TURN = "no turn is running in this chat";

const subagentLabel = (s: { id: string; description: string }) => `${s.description} (${s.id})`;

/** What the developer is told when a human steers one of its subagents. */
const STEERED = (s: { id: string; description: string }, text: string) =>
  `The human says to your subagent ${subagentLabel(s)}: ${text}\n` +
  `Pass it on with SendMessage to ${s.id}, or stop that subagent and start it again with it.`;

/** What the developer is told when a human wants a subagent that ended to go on. */
const REVIVED = (s: { id: string; description: string }, text: string) =>
  `The human wants your subagent ${subagentLabel(s)}, which has ended, to go on with this: ${text}\n` +
  `Resume it with SendMessage to ${s.id}; start a new subagent with the same job only if that cannot resume it.`;

/** What the developer is told when a human stops one of its subagents: the stop notice alone does not say who. */
const STOPPED = (s: { id: string; description: string }) =>
  `The human stopped your subagent ${subagentLabel(s)}. Do not start it again unless the human asks.`;

export class Subagents {
  private readonly fleet: Fleet;
  private readonly steering: Pick<Steering, "note">;
  private readonly orch: Pick<Orchestrator, "stopRun">;
  private readonly tell: Tell;

  constructor(
    fleet: Fleet,
    steering: Pick<Steering, "note">,
    orch: Pick<Orchestrator, "stopRun">,
    tell: Tell,
  ) {
    this.fleet = fleet;
    this.steering = steering;
    this.orch = orch;
    this.tell = tell;
  }

  /** The chat's subagents, one a line (id, state, what it does); empty when there are none. */
  list(chat: string): string[] {
    return this.fleet
      .list(chat)
      .map((s) => `${s.id}  ${s.standing}  ${s.description || "(no description)"}`);
  }

  /** Stop subagent `id` of the chat's running turn; the developer goes on and reads that it was stopped. */
  async stop(chat: string, id: string): Promise<Answer> {
    const one = this.fleet.find(chat, id);
    const done = await this.fleet.stop(chat, id);
    switch (done) {
      case "idle":
        return { ok: false, note: NO_TURN };
      case "unknown":
        return { ok: false, note: `no subagent ${id} in this chat` };
      case "over":
        return { ok: false, note: `${one ? subagentLabel(one) : id} has already finished` };
      case "stopped":
        if (one) this.steering.note(chat, STOPPED(one));
        return { ok: true, note: `stopped ${one ? subagentLabel(one) : id}` };
    }
  }

  /** Words for a subagent that is running, through the developer at work. */
  steer(chat: string, id: string, text: string, kit: Toolkit | null): Answer {
    const one = this.fleet.find(chat, id);
    if (one === null) return { ok: false, note: `no subagent ${id} in this chat` };
    if (one.standing !== "running") {
      return {
        ok: false,
        note: `${subagentLabel(one)} is not running: revive it to give it more work`,
      };
    }
    const sent = this.tell(chat, STEERED(one, text), {
      shown: `to ${subagentLabel(one)}: ${text}`,
      kit,
    });
    return sent.told
      ? { ok: true, note: `told the developer to pass it to ${subagentLabel(one)}` }
      : { ok: true, note: "its turn had just ended: started a new one with it", turn: sent.turn };
  }

  /**
   * Words for a subagent that ended or was stopped: the developer at work is told to resume it, else
   * a turn of the chat starts with the words (`turn`).
   */
  revive(chat: string, id: string, text: string, kit: Toolkit | null): Answer {
    const one = this.fleet.find(chat, id);
    if (one === null) return { ok: false, note: `no subagent ${id} in this chat` };
    if (one.standing === "running") {
      return { ok: false, note: `${subagentLabel(one)} is running: steer it instead` };
    }
    const sent = this.tell(chat, REVIVED(one, text), {
      shown: `resume ${subagentLabel(one)}: ${text}`,
      kit,
    });
    return sent.told
      ? { ok: true, note: `told the developer to resume ${subagentLabel(one)}` }
      : { ok: true, note: `started a turn to resume ${subagentLabel(one)}`, turn: sent.turn };
  }

  /** Stop one task of feature `feature`; its feature records it as that agent failing, its other tasks go on. */
  stopTask(feature: string, id: string): Answer {
    return this.orch.stopRun(feature, id)
      ? { ok: true, note: `stopped ${id}: the feature records it as failed` }
      : { ok: false, note: `no running task ${id} in feature ${feature}` };
  }
}
