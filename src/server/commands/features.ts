/** /approve /reject /flow /retry /fix /urgent /cancel /delete: the slips waiting for a human, a feature's flows and its start and end. */
import type { Context } from "../../chat/context.ts";
import { ASK_ONLY } from "../../chat/seats.ts";
import type { Toolkit } from "../../core/domain.ts";
import { CHECKS_FILE, Flow, gateKey } from "../../core/flow.ts";
import { FLOWS_OFF } from "../../orchestrator/orchestrator.ts";
import { State, waitingGate } from "../../orchestrator/state.ts";
import {
  type Answering,
  type AnswerResult,
  answer,
  asking,
  kindOf,
  type SlipAnswer,
} from "../slips.ts";
import { type CommandCall, type Part, partition, type Say } from "./part.ts";

/** What the funnel says of an answer, as the words of the reply. */
async function replyWith(done: AnswerResult, say: Say, fid = ""): Promise<void> {
  if ("error" in done) await say(done.error);
  else await say(fid ? `feature ${fid} ${done.note}` : done.note);
}

/**
 * The explicit answer to a slip: no router, no guess. An id names a feature's gate (or a
 * slip's key in this chat); without one it means the chat's tool call waiting to run, else
 * its change waiting to be decided, else the chat's only waiting gate.
 */
async function answerWaitingSlip(
  host: Answering,
  verb: "approve" | "reject",
  arg: string,
  { chat, kit, say }: Pick<CommandCall, "chat" | "kit" | "say">,
): Promise<void> {
  const { orch } = host;
  const approved = verb === "approve";
  const [first, rest] = partition(arg);
  const mine = asking(host, chat);
  const slip = mine.tool ?? mine.change;
  const waiting = (orch.flowsOn ? orch.chatFeatures(chat) : [])
    .filter((f) => waitingGate(f))
    .map((f) => f.id);
  // `/reject`: a first word that names no feature and no slip is the reason, when the chat has
  // something it could answer. `/approve` has no reason to read: a word there is an id (a typo
  // must not approve the one waiting gate).
  const named =
    first !== "" &&
    (approved ||
      kindOf(host, chat, first) !== null ||
      orch.featureIds().includes(first) ||
      (slip === null && waiting.length !== 1));
  const reason = (named ? rest : arg).trim();
  const reply: SlipAnswer = { approved, reason, chat, ...(kit ? { kit } : {}) };

  // A Reject of a change sends the developer to do it again, and Ask mode lends nothing that writes.
  const redo = (key: string): boolean =>
    !approved && kit?.readonly === true && !orch.remote && kindOf(host, chat, key) === "change";
  if (named && kindOf(host, chat, first) !== null) {
    if (redo(first)) return say(ASK_ONLY);
    return replyWith(await answer(host, chat, first, reply), say);
  }
  if (!named && slip !== null) {
    if (redo(slip)) return say(ASK_ONLY);
    return replyWith(await answer(host, chat, slip, reply), say);
  }
  if (named && slip !== null && !orch.featureIds().includes(first)) {
    // `/approve <word>`: no feature, no slip: do not answer a flow question the chat did not ask
    return say(`nothing named ${first}; \`/approve\` alone answers ${slip}`);
  }
  if (kit?.readonly && !orch.remote) return say(ASK_ONLY); // a gate's answer would move a feature onto this chat's tools
  const fid = named ? first : waiting.length === 1 ? waiting[0] : "";
  if (!fid) {
    return say(
      `usage: /approve [<feature>] | /reject [<feature>] <what to change>; waiting: ` +
        `${waiting.join(", ") || "none"}`,
    );
  }
  if (!orch.flowsOn) return say(FLOWS_OFF);
  const at = waitingGate(orch.feature(fid));
  if (at === null) return say(`feature ${fid} is not waiting at a gate`);
  await replyWith(await answer(host, fid, gateKey(at[0], at[1]), reply), say, fid);
}

/** `/flow`: the flows the repo declares. `/flow <name> <request>`: a feature on one. */
async function flow(
  host: Answering,
  arg: string,
  chat: string,
  kit: Toolkit | null,
  say: Say,
): Promise<void> {
  const { orch } = host;
  if (!orch.flowsOn) return say(FLOWS_OFF);
  const [name, rest] = partition(arg);
  const request = rest.trim();
  if (!name) {
    let flows = orch.declaredFlows();
    if (!flows.has("default")) {
      flows = new Map([["default (built in)", new Flow()], ...flows]);
    }
    const lines = [...flows].map(([n, f]) => `- ${n}: ${f}`).join("\n");
    await say(
      `flows (declared in ${CHECKS_FILE}; \`/flow <name> <request>\` starts a feature` +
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
  host: Answering,
  context: Context,
  reset: (channel: string) => void,
): Part {
  return {
    "/approve": (arg, call) => answerWaitingSlip(host, "approve", arg, call),
    "/reject": (arg, call) => answerWaitingSlip(host, "reject", arg, call),
    "/flow": (arg, { chat, kit, say }) => flow(host, arg, chat, kit, say),
    "/retry": async (arg, { chat, say }) => {
      const { orch } = host;
      if (!orch.flowsOn) return say(FLOWS_OFF);
      const stopped = orch
        .chatFeatures(chat)
        .filter((f) => f.state === State.HALTED || f.state === State.SHIP_FAILED)
        .map((f) => f.id);
      const [named, what] = partition(arg);
      const fid = named || (stopped.length === 1 ? stopped[0] : "");
      if (!fid) {
        await say(
          `usage: /retry [<feature> [<what to do differently>]]; stopped: ${stopped.join(", ") || "none"}`,
        );
        return false;
      }
      await orch.retry(fid, what.trim());
      return say(`feature ${fid} goes on`);
    },
    "/fix": async (arg, { say }) => {
      if (!host.orch.flowsOn) return say(FLOWS_OFF);
      const [fid, what] = partition(arg);
      if (!fid) {
        await say("usage: /fix <feature> [<what to fix>]");
        return false;
      }
      await host.orch.fix(fid, what.trim());
      return say(`feature ${fid}: fix round started`);
    },
    "/urgent": async (arg, { say }) => {
      if (!host.orch.flowsOn) return say(FLOWS_OFF);
      const [fid, word] = partition(arg);
      const off = word.trim() === "off";
      if (!fid || (word.trim() !== "" && !off)) {
        await say("usage: /urgent <feature> [off]");
        return false;
      }
      await host.orch.urgent(fid, !off);
      return say(`feature ${fid} is ${off ? "not urgent" : "urgent"}`);
    },
    "/cancel": async (arg, { say }) => {
      if (!host.orch.flowsOn) return say(FLOWS_OFF);
      const [fid, why] = partition(arg);
      if (!fid) {
        await say("usage: /cancel <feature> [<why>]");
        return false;
      }
      await host.orch.cancel(fid, why.trim());
      return say(`feature ${fid} cancelled`);
    },
    "/delete": async (arg, { say }) => {
      if (!host.orch.flowsOn) return say(FLOWS_OFF);
      if (!arg) return say("usage: /delete <feature id>");
      const restarted = await host.orch.restart(arg);
      context.clear(arg);
      reset(arg);
      return say(`${arg}: ${restarted ? "wiped and restarted, cost 0" : "wiped"}`);
    },
  };
}
