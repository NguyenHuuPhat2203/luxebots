import type { RoutingDecision } from "../agents/lobby_agents.ts";
import type { Toolkit } from "../core/domain.ts";
import type { GateAnswer, Orchestrator } from "../orchestrator/orchestrator.ts";
import { isOpen, waitingGate } from "../orchestrator/state.ts";

const REQUEST_SHOWN_CHARS: number = 100;
const APPROVING_WORD: RegExp =
  /(?<![\p{L}\p{N}])(approved?|yes|yep|ok|okay|lgtm|ship it|go ahead|go for it|do it|proceed|accept(ed)?|agreed?|confirm(ed)?|merge it|looks good|sounds good)(?![\p{L}\p{N}])/iu;

export function gateAnswerText({ gate, taskId, approved }: GateAnswer, reason: string): string {
  const what = `${gate}${taskId ? ` (task ${taskId})` : ""}`;
  return approved ? `${what} approved` : `${what} rejected: ${reason}`;
}

export interface GateLines {
  readonly waiting: ReadonlyMap<string, string>;
  readonly open: ReadonlyMap<string, string>;
}

export interface GateReply {
  readonly chat: string;
  readonly text: string;
  readonly route: RoutingDecision;
  readonly waiting: ReadonlyMap<string, string>;
  readonly kit: Toolkit | null;
}

export class GateAnswers {
  private readonly orchestrator: Pick<Orchestrator, "chatFeatures" | "decide">;
  private readonly notify: (chat: string, text: string) => Promise<void>;

  constructor(
    orchestrator: Pick<Orchestrator, "chatFeatures" | "decide">,
    notify: (chat: string, text: string) => Promise<void>,
  ) {
    this.orchestrator = orchestrator;
    this.notify = notify;
  }

  linesOf(chat: string, { flows }: { flows: boolean }): GateLines {
    const waiting = new Map<string, string>();
    const open = new Map<string, string>();
    for (const feature of flows ? this.orchestrator.chatFeatures(chat) : []) {
      const found = waitingGate(feature);
      const request = feature.request.slice(0, REQUEST_SHOWN_CHARS);
      const about = feature.issue ? "" : `: ${request}`;
      if (found) {
        const { gate, taskId } = found;
        const task = taskId ? ` (task ${taskId})` : "";
        waiting.set(feature.id, `gate ${gate}${task}${about}`);
      }
      if (isOpen(feature)) open.set(feature.id, `${feature.state}${about}`);
    }
    return { waiting, open };
  }

  async decide({ chat, text, route, waiting, kit }: GateReply): Promise<void> {
    const [only] = waiting.keys();
    const featureId = waiting.size === 1 ? only : route.featureId;
    if (!featureId || (waiting.size > 1 && !text.includes(featureId))) {
      const gates = [...waiting].map(([key, line]) => `\`${key}\` (${line})`).join("; ");
      await this.notify(
        chat,
        `Which gate? Waiting: ${gates}. Name it: \`/approve <id>\` or` +
          " `/reject <id> <what to change>`.",
      );
      return;
    }
    if (route.approved && !APPROVING_WORD.test(text) && !text.includes(featureId)) {
      await this.notify(
        chat,
        `Nothing was approved: say "approve", or \`/approve ${featureId}\`, to pass its gate.`,
      );
      return;
    }
    const decided = await this.orchestrator.decide(featureId, route.approved, {
      reason: route.reason,
      chat,
      editor: kit !== null,
    });
    const said = decided
      ? `feature ${featureId} ${gateAnswerText(decided, route.reason)}`
      : `feature ${featureId} is not waiting at a gate`;
    await this.notify(chat, said);
  }
}
