/** /approve /reject /flow /delete: a feature's gates, its flows and its start and end. */
import type { Context } from "../../context.ts";
import type { Toolkit } from "../../domain.ts";
import { FILE, Flow } from "../../flow.ts";
import { ASK_ONLY } from "../../lobby.ts";
import { FLOWS_OFF, type Orchestrator } from "../../orchestrator/service.ts";
import { waitingGate } from "../../orchestrator/state.ts";
import { type Part, partition, type Say } from "./part.ts";

/**
 * The explicit answer to a gate: no router, no guess. Without an id it means the
 * chat's only waiting gate.
 */
async function gate(
  orch: Orchestrator,
  approved: boolean,
  arg: string,
  chat: string,
  kit: Toolkit | null,
  say: Say,
): Promise<void> {
  const [first, reason] = partition(arg);
  const waiting = (orch.flowsOn ? orch.chatFeatures(chat) : [])
    .filter((f) => waitingGate(f))
    .map((f) => f.id);
  const fid = first || (waiting.length === 1 ? waiting[0] : "");
  if (kit?.readonly && !orch.pinned) {
    await say(ASK_ONLY);
  } else if (!fid) {
    await say(
      `usage: /approve <feature> | /reject <feature> <what to change>; waiting: ` +
        `${waiting.join(", ") || "none"}`,
    );
  } else {
    const note = await orch.decide(fid, approved, {
      reason: reason.trim(),
      chat,
      editor: kit !== null,
    });
    if (note === FLOWS_OFF) await say(note);
    else await say(note ? `feature ${fid} ${note}` : `feature ${fid} is not waiting at a gate`);
  }
}

/** `/flow`: the flows the repo declares. `/flow <name> <request>`: a feature on one. */
async function flow(
  orch: Orchestrator,
  arg: string,
  chat: string,
  kit: Toolkit | null,
  say: Say,
): Promise<void> {
  if (!orch.flowsOn) return say(FLOWS_OFF);
  const [name, rest] = partition(arg);
  const request = rest.trim();
  if (!name) {
    let flows = orch.flows();
    if (!flows.has("default")) {
      flows = new Map([["default (built in)", new Flow()], ...flows]);
    }
    const lines = [...flows].map(([n, f]) => `- ${n}: ${f}`).join("\n");
    await say(
      `flows (declared in ${FILE}; \`/flow <name> <request>\` starts a feature` +
        ` on one):\n${lines}`,
    );
  } else if (kit?.readonly) {
    await say(ASK_ONLY);
  } else if (!request) {
    await say("usage: /flow | /flow <name> <request>");
  } else {
    const fid = await orch.startFeature(request, { chat, editor: kit !== null, flow: name });
    await say(`feature ${fid} started on the ${name} flow: ${request.slice(0, 80)}`);
  }
}

export function featureCommands(
  orch: Orchestrator,
  context: Context,
  reset: (channel: string) => void,
): Part {
  return {
    "/approve": (arg, { chat, kit, say }) => gate(orch, true, arg, chat, kit, say),
    "/reject": (arg, { chat, kit, say }) => gate(orch, false, arg, chat, kit, say),
    "/flow": (arg, { chat, kit, say }) => flow(orch, arg, chat, kit, say),
    "/delete": async (arg, { say }) => {
      if (!orch.flowsOn) return say(FLOWS_OFF);
      if (!arg) return say("usage: /delete <feature id>");
      context.clear(arg);
      const restarted = await orch.delete(arg);
      reset(arg);
      return say(`${arg}: ${restarted ? "wiped and restarted, cost 0" : "wiped"}`);
    },
  };
}
