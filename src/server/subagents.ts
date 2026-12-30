import type { Fleet, Stopped, SubagentView } from "../chat/fleet.ts";
import type { Steering } from "../chat/steering.ts";
import type { Toolkit } from "../core/domain.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { TaskHandle } from "../std/aio.ts";
import type { SteerResult } from "./project.ts";

export interface Answer {
  readonly ok: boolean;
  readonly note: string;
  readonly turn?: TaskHandle<void>;
}

export type Tell = (
  chat: string,
  text: string,
  options: { shown: string; kit: Toolkit | null },
) => SteerResult;

interface SubagentName {
  readonly id: string;
  readonly description: string;
}

const NO_TURN: string = "no turn is running in this chat";

const subagentLabel = (subagent: SubagentName): string =>
  `${subagent.description} (${subagent.id})`;

const steeredNotice = (subagent: SubagentName, text: string): string =>
  `The human says to your subagent ${subagentLabel(subagent)}: ${text}\n` +
  `Pass it on with SendMessage to ${subagent.id}, or stop that subagent and start it again with it.`;

const revivedNotice = (subagent: SubagentName, text: string): string =>
  `The human wants your subagent ${subagentLabel(subagent)}, which has ended, to go on with this: ${text}\n` +
  `Resume it with SendMessage to ${subagent.id}; start a new subagent with the same job only if that cannot resume it.`;

const stoppedNotice = (subagent: SubagentName): string =>
  `The human stopped your subagent ${subagentLabel(subagent)}. Do not start it again unless the human asks.`;

export interface SubagentsDependencies {
  readonly fleet: Fleet;
  readonly steering: Pick<Steering, "note">;
  readonly orch: Pick<Orchestrator, "stopRun">;
  readonly tell: Tell;
}

export class Subagents {
  private readonly dependencies: SubagentsDependencies;

  constructor(dependencies: SubagentsDependencies) {
    this.dependencies = dependencies;
  }

  list(chat: string): string[] {
    return this.dependencies.fleet
      .list(chat)
      .map(
        (subagent: SubagentView) =>
          `${subagent.id}  ${subagent.standing}  ${subagent.description || "(no description)"}`,
      );
  }

  async stop(chat: string, id: string): Promise<Answer> {
    const { fleet, steering } = this.dependencies;
    const subagent: SubagentView | null = fleet.find(chat, id);
    const outcome: Stopped = await fleet.stop(chat, id);
    const label: string = subagent ? subagentLabel(subagent) : id;
    switch (outcome) {
      case "idle":
        return { ok: false, note: NO_TURN };
      case "unknown":
        return { ok: false, note: `no subagent ${id} in this chat` };
      case "over":
        return { ok: false, note: `${label} has already finished` };
      case "stopped":
        if (subagent) steering.note(chat, stoppedNotice(subagent));
        return { ok: true, note: `stopped ${label}` };
    }
  }

  steer(chat: string, id: string, text: string, kit: Toolkit | null): Answer {
    const subagent: SubagentView | null = this.dependencies.fleet.find(chat, id);
    if (subagent === null) return { ok: false, note: `no subagent ${id} in this chat` };
    if (subagent.standing !== "running") {
      return {
        ok: false,
        note: `${subagentLabel(subagent)} is not running: revive it to give it more work`,
      };
    }
    const sent: SteerResult = this.dependencies.tell(chat, steeredNotice(subagent, text), {
      shown: `to ${subagentLabel(subagent)}: ${text}`,
      kit,
    });
    return sent.told
      ? { ok: true, note: `told the developer to pass it to ${subagentLabel(subagent)}` }
      : { ok: true, note: "its turn had just ended: started a new one with it", turn: sent.turn };
  }

  revive(chat: string, id: string, text: string, kit: Toolkit | null): Answer {
    const subagent: SubagentView | null = this.dependencies.fleet.find(chat, id);
    if (subagent === null) return { ok: false, note: `no subagent ${id} in this chat` };
    if (subagent.standing === "running") {
      return { ok: false, note: `${subagentLabel(subagent)} is running: steer it instead` };
    }
    const sent: SteerResult = this.dependencies.tell(chat, revivedNotice(subagent, text), {
      shown: `resume ${subagentLabel(subagent)}: ${text}`,
      kit,
    });
    return sent.told
      ? { ok: true, note: `told the developer to resume ${subagentLabel(subagent)}` }
      : {
          ok: true,
          note: `started a turn to resume ${subagentLabel(subagent)}`,
          turn: sent.turn,
        };
  }

  stopTask(feature: string, id: string): Answer {
    return this.dependencies.orch.stopRun(feature, id)
      ? { ok: true, note: `stopped ${id}: the feature records it as failed` }
      : { ok: false, note: `no running task ${id} in feature ${feature}` };
  }
}
