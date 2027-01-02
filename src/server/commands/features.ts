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
import {
  type CommandCall,
  type CommandHandler,
  type Part,
  refuse,
  reply,
  type Say,
  splitFirstWord,
} from "./part.ts";

type Verdict = "approve" | "reject";

type SlipCall = Pick<CommandCall, "chat" | "kit" | "say">;

interface SlipCommand {
  readonly host: Answering;
  readonly call: SlipCall;
  readonly approved: boolean;
  readonly first: string;
  readonly isNamed: boolean;
  readonly reason: string;
  readonly slip: string | null;
  readonly waiting: readonly string[];
}

interface FlowCommand {
  readonly host: Answering;
  readonly chat: string;
  readonly kit: Toolkit | null;
  readonly say: Say;
}

const MAX_REQUEST_SHOWN: number = 80;

async function replyWithResult(result: AnswerResult, say: Say, featureId = ""): Promise<boolean> {
  if ("error" in result) return refuse(say, result.error);
  return reply(say, featureId ? `feature ${featureId} ${result.note}` : result.note);
}

function slipAnswer({ approved, reason, call }: SlipCommand): SlipAnswer {
  const { chat, kit } = call;
  return { approved, reason, chat, ...(kit ? { kit } : {}) };
}

function isRedoUnderAskOnly({ host, call, approved }: SlipCommand, key: string): boolean {
  return (
    !approved &&
    call.kit?.lendsNoWriters === true &&
    !host.orch.companyServer &&
    kindOf(host, call.chat, key) === "change"
  );
}

async function answerSlipByKey(command: SlipCommand, key: string): Promise<boolean> {
  const { host, call } = command;
  if (isRedoUnderAskOnly(command, key)) return refuse(call.say, ASK_ONLY);
  return replyWithResult(await answer(host, call.chat, key, slipAnswer(command)), call.say);
}

async function answerGate(command: SlipCommand): Promise<boolean> {
  const { host, call, first, isNamed, waiting } = command;
  const { orch } = host;
  if (call.kit?.lendsNoWriters && !orch.companyServer) return refuse(call.say, ASK_ONLY);
  const onlyWaiting = waiting.length === 1 ? waiting[0] : "";
  const featureId = isNamed ? first : onlyWaiting;
  if (!featureId) {
    return refuse(
      call.say,
      `usage: /approve [<feature>] | /reject [<feature>] <what to change>; waiting: ${waiting.join(", ") || "none"}`,
    );
  }
  if (!orch.flowsOn) return refuse(call.say, FLOWS_OFF);
  const gate = waitingGate(orch.feature(featureId));
  if (gate === null) return refuse(call.say, `feature ${featureId} is not waiting at a gate`);
  const { gate: name, taskId } = gate;
  const result = await answer(host, featureId, gateKey(name, taskId), slipAnswer(command));
  return replyWithResult(result, call.say, featureId);
}

function parseSlipCommand(
  host: Answering,
  verdict: Verdict,
  argument: string,
  call: SlipCall,
): SlipCommand {
  const { orch } = host;
  const approved = verdict === "approve";
  const [first, rest] = splitFirstWord(argument);
  const open = asking(host, call.chat);
  const slip = open.tool ?? open.change;
  const waiting = (orch.flowsOn ? orch.chatFeatures(call.chat) : [])
    .filter((feature) => waitingGate(feature))
    .map((feature) => feature.id);
  const isNamed =
    first !== "" &&
    (approved ||
      kindOf(host, call.chat, first) !== null ||
      orch.featureIds().includes(first) ||
      (slip === null && waiting.length !== 1));
  const reason = (isNamed ? rest : argument).trim();
  return { host, call, approved, first, isNamed, reason, slip, waiting };
}

async function answerWaitingSlip(command: SlipCommand): Promise<boolean> {
  const { host, call, first, isNamed, slip } = command;
  if (isNamed && kindOf(host, call.chat, first) !== null) return answerSlipByKey(command, first);
  if (!isNamed && slip !== null) return answerSlipByKey(command, slip);
  if (isNamed && slip !== null && !host.orch.featureIds().includes(first)) {
    return refuse(call.say, `nothing named ${first}; \`/approve\` alone answers ${slip}`);
  }
  return answerGate(command);
}

async function listFlows({ host, say }: FlowCommand): Promise<boolean> {
  let flows = host.orch.declaredFlows();
  if (!flows.has("default")) flows = new Map([["default (built in)", new Flow()], ...flows]);
  const lines = [...flows].map(([name, flow]) => `- ${name}: ${flow}`).join("\n");
  return reply(
    say,
    `flows (declared in ${CHECKS_FILE}; \`/flow <name> <request>\` starts a feature on one):\n${lines}`,
  );
}

async function startFlow(argument: string, command: FlowCommand): Promise<boolean> {
  const { host, chat, kit, say } = command;
  if (!host.orch.flowsOn) return refuse(say, FLOWS_OFF);
  const [name, rest] = splitFirstWord(argument);
  if (!name) return listFlows(command);
  if (kit?.lendsNoWriters) return refuse(say, ASK_ONLY);
  const request = rest.trim();
  if (!request) return refuse(say, "usage: /flow | /flow <name> <request>");
  const featureId = await host.orch.startFeature(request, {
    chat,
    editor: kit !== null,
    flow: name,
  });
  return reply(
    say,
    `feature ${featureId} started on the ${name} flow: ${request.slice(0, MAX_REQUEST_SHOWN)}`,
  );
}

async function retryFeature(
  host: Answering,
  argument: string,
  { chat, say }: CommandCall,
): Promise<boolean> {
  const { orch } = host;
  const stopped = orch
    .chatFeatures(chat)
    .filter((feature) => feature.state === State.HALTED || feature.state === State.SHIP_FAILED)
    .map((feature) => feature.id);
  const [named, what] = splitFirstWord(argument);
  const onlyStopped = stopped.length === 1 ? stopped[0] : "";
  const featureId = named || onlyStopped;
  if (!featureId) {
    return refuse(
      say,
      `usage: /retry [<feature> [<what to do differently>]]; stopped: ${stopped.join(", ") || "none"}`,
    );
  }
  await orch.retry(featureId, what.trim());
  return reply(say, `feature ${featureId} goes on`);
}

async function fixFeature(
  host: Answering,
  argument: string,
  { say }: CommandCall,
): Promise<boolean> {
  const [featureId, what] = splitFirstWord(argument);
  if (!featureId) return refuse(say, "usage: /fix <feature> [<what to fix>]");
  await host.orch.fix(featureId, what.trim());
  return reply(say, `feature ${featureId}: fix round started`);
}

async function markUrgent(
  host: Answering,
  argument: string,
  { say }: CommandCall,
): Promise<boolean> {
  const [featureId, word] = splitFirstWord(argument);
  const isOff = word.trim() === "off";
  if (!featureId || (word.trim() !== "" && !isOff))
    return refuse(say, "usage: /urgent <feature> [off]");
  await host.orch.urgent(featureId, !isOff);
  return reply(say, `feature ${featureId} is ${isOff ? "not urgent" : "urgent"}`);
}

async function cancelFeature(
  host: Answering,
  argument: string,
  { say }: CommandCall,
): Promise<boolean> {
  const [featureId, why] = splitFirstWord(argument);
  if (!featureId) return refuse(say, "usage: /cancel <feature> [<why>]");
  await host.orch.cancel(featureId, why.trim());
  return reply(say, `feature ${featureId} cancelled`);
}

export function featureCommands(
  host: Answering,
  context: Context,
  reset: (channel: string) => void,
): Part {
  const whenFlowsOn =
    (handler: CommandHandler): CommandHandler =>
    (argument: string, call: CommandCall): Promise<boolean> =>
      host.orch.flowsOn ? handler(argument, call) : refuse(call.say, FLOWS_OFF);
  const onFeature = (
    handler: (host: Answering, argument: string, call: CommandCall) => Promise<boolean>,
  ): CommandHandler =>
    whenFlowsOn(
      (argument: string, call: CommandCall): Promise<boolean> => handler(host, argument, call),
    );
  const decide =
    (verdict: Verdict): CommandHandler =>
    (argument: string, call: CommandCall): Promise<boolean> =>
      answerWaitingSlip(parseSlipCommand(host, verdict, argument, call));

  return {
    "/approve": decide("approve"),
    "/reject": decide("reject"),
    "/flow": (argument: string, { chat, kit, say }: CommandCall): Promise<boolean> =>
      startFlow(argument, { host, chat, kit, say }),
    "/retry": onFeature(retryFeature),
    "/fix": onFeature(fixFeature),
    "/urgent": onFeature(markUrgent),
    "/cancel": onFeature(cancelFeature),
    "/delete": whenFlowsOn(async (argument: string, { say }: CommandCall): Promise<boolean> => {
      if (!argument) return refuse(say, "usage: /delete <feature id>");
      const isRestarted = await host.orch.startAnew(argument);
      context.clear(argument);
      reset(argument);
      return reply(say, `${argument}: ${isRestarted ? "wiped and restarted, cost 0" : "wiped"}`);
    }),
  };
}
