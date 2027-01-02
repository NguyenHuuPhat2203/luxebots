import { gateAnswerText } from "../chat/gate_answers.ts";
import { parsePlan, type Toolkit } from "../core/domain.ts";
import { type GateOfTask, gateKey, gateOfKey } from "../core/flow.ts";
import type { CopyTo, SlipMessage } from "../core/wire.ts";
import { FLOWS_OFF } from "../orchestrator/orchestrator.ts";
import { asGate, Gate, specFromDict, waitingGates } from "../orchestrator/state.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { answerOf, SLIP, type Verb } from "./lines.ts";
import type { Project } from "./project.ts";

export type Answering = Pick<Project, "orch" | "lobby" | "changes" | "approvals" | "copies">;

export interface SlipAnswer {
  approved: boolean;
  reason?: string;
  output?: Json;
  scope?: "once" | "chat";
  to?: CopyTo;
  chat?: string;
  kit?: Toolkit;
}

export type AnswerResult = { note: string } | { error: string; status: 400 | 409; flowsOff?: true };

export function refusal(gate: Gate, output: Json): string | null {
  try {
    if (gate === Gate.PLAN) parsePlan(output);
    if (gate === Gate.SPEC) specFromDict(output);
  } catch (error) {
    if (!(error instanceof InvalidValueError)) throw error;
    return gate === Gate.PLAN ? `invalid plan: ${error.message}` : error.message;
  }
  return null;
}

const nothingWaits = (channel: string, key: string): AnswerResult => ({
  error: `nothing waits at ${key} in ${channel || "the default chat"}`,
  status: 409,
});

function gateSlips(project: Pick<Project, "orch" | "log">): SlipMessage[] {
  const slips: SlipMessage[] = [];
  if (!project.orch.flowsOn) return slips;
  for (const featureId of project.orch.featureIds()) {
    for (const { gate, taskId } of waitingGates(project.orch.feature(featureId))) {
      const ask: SlipMessage | null = project.log.lastSlip(featureId, gateKey(gate, taskId));
      if (ask !== null) slips.push(ask);
    }
  }
  return slips;
}

export function listSlips(
  project: Pick<Project, "orch" | "changes" | "approvals" | "log">,
): SlipMessage[] {
  return [...gateSlips(project), ...lobbySlips(project)];
}

export function lobbySlips(project: Pick<Project, "changes" | "approvals">): SlipMessage[] {
  return [...project.changes.slips(), ...project.approvals.slips()];
}

export function kindOf(
  project: Pick<Project, "changes">,
  chat: string,
  key: string,
): "change" | "tool" | null {
  if (key.startsWith("tool:")) return "tool";
  return project.changes.slipKeyOf(chat) === key ? "change" : null;
}

export function asking(
  project: Pick<Project, "changes" | "approvals">,
  chat: string,
): { tool: string | null; change: string | null } {
  return { tool: project.approvals.asking(chat), change: project.changes.slipKeyOf(chat) };
}

export function chatOf(project: Pick<Project, "links">, channel: string): string {
  return project.links.chatOf(channel) ?? channel;
}

export function chatSlips(
  project: Pick<Project, "orch" | "changes" | "approvals" | "log" | "links">,
  chat: string,
): SlipMessage[] {
  return listSlips(project).filter((ask) => chatOf(project, ask.channel) === chat);
}

type Copies = NonNullable<Project["copies"]>;

const NOT_IN_A_COPY: AnswerResult = {
  error: "this chat works in your folder, not in a copy",
  status: 409,
};

function copiesOf(project: Pick<Project, "copies">, chat: string): Copies | null {
  return project.copies?.view(chat) ? project.copies : null;
}

interface CopyDelivery {
  readonly said: string;
  readonly mixRequest: string | null;
}

async function deliverCopy(
  copies: Copies,
  chat: string,
  destination: CopyTo,
): Promise<CopyDelivery> {
  if (destination === "folder") return { said: await copies.bring(chat), mixRequest: null };
  if (destination === "pr") return { said: await copies.request(chat), mixRequest: null };
  const mixRequest: string | null = await copies.mix(chat);
  if (mixRequest === null) return { said: await copies.bring(chat), mixRequest };
  return { said: "the agent puts your changes and its own together", mixRequest };
}

export interface CopyRequest {
  readonly to: CopyTo;
  readonly key?: string | null;
  readonly kit?: Toolkit;
}

export async function takeCopy(
  project: Answering,
  chat: string,
  { to: destination, key = project.changes.slipKeyOf(chat), kit }: CopyRequest,
): Promise<AnswerResult> {
  const { lobby, changes } = project;
  const copies: Copies | null = copiesOf(project, chat);
  if (copies === null) return NOT_IN_A_COPY;
  const isBusy: boolean = copies
    .sharing(chat)
    .some((sharer) => (sharer !== chat || key === null) && lobby.running(sharer));
  if (isBusy) {
    return {
      error: "the agent is still at work in this copy: wait, or stop it first",
      status: 409,
    };
  }
  let delivery: CopyDelivery;
  try {
    delivery = await deliverCopy(copies, chat, destination);
  } catch (error) {
    changes.again(chat);
    return { error: errorText(error), status: 409 };
  }
  const { said, mixRequest } = delivery;
  const kept: string | null =
    key === null
      ? null
      : lobby.answerSlip(chat, key, { approved: true, reason: "", scope: "once" });
  if (mixRequest !== null) lobby.develop(mixRequest, { chat, kit });
  return { note: kept === null ? said : `${kept}; ${said}` };
}

export async function dropCopy(project: Answering, chat: string): Promise<AnswerResult> {
  const { lobby, changes } = project;
  const copies: Copies | null = copiesOf(project, chat);
  if (copies === null) return NOT_IN_A_COPY;
  const sharers: readonly string[] = copies.sharing(chat);
  if (sharers.some((sharer) => lobby.running(sharer))) {
    return { error: "the agent is still at work in this copy: stop it first", status: 409 };
  }
  try {
    await copies.discard(chat);
  } catch (error) {
    return { error: errorText(error), status: 409 };
  }
  for (const sharer of sharers) changes.discard(sharer);
  return { note: "the copy is gone; the next message starts from a new one" };
}

function gateNamed(name: string): Gate | null {
  try {
    return asGate(name);
  } catch (error) {
    if (error instanceof InvalidValueError) return null;
    throw error;
  }
}

interface GateAddress {
  readonly channel: string;
  readonly key: string;
  readonly gateName: string;
  readonly taskId: string | null;
}

async function answerGate(
  project: Answering,
  address: GateAddress,
  reply: SlipAnswer,
): Promise<AnswerResult> {
  const { channel, key, gateName, taskId } = address;
  const { approved, reason = "", output, chat, kit } = reply;
  const gate: Gate | null = gateNamed(gateName);
  if (gate === null) return nothingWaits(channel, key);
  if (output !== undefined) {
    const refused: string | null = refusal(gate, output);
    if (refused !== null) return { error: refused, status: 400 };
  }
  if (!project.orch.flowsOn) return { error: FLOWS_OFF, status: 409, flowsOff: true };
  const decided = await project.orch.decide(channel, approved, {
    reason,
    expectedGate: { gate, taskId },
    chat,
    editor: kit !== undefined,
    output,
  });
  if (decided === null) return nothingWaits(channel, key);
  return { note: gateAnswerText(decided, reason) };
}

export async function answer(
  project: Answering,
  channel: string,
  key: string,
  reply: SlipAnswer,
): Promise<AnswerResult> {
  const { approved, reason = "", scope = "once", to: destination = "folder", kit } = reply;
  const gateAndTask: GateOfTask | null = gateOfKey(key);
  if (gateAndTask !== null) {
    const { gate: gateName, taskId } = gateAndTask;
    return answerGate(project, { channel, key, gateName, taskId }, reply);
  }
  if (approved && project.copies?.view(channel) && kindOf(project, channel, key) === "change") {
    return takeCopy(project, channel, { to: destination, key, kit });
  }
  const note: string | null = project.lobby.answerSlip(channel, key, {
    approved,
    reason,
    scope,
    kit,
  });
  return note === null ? nothingWaits(channel, key) : { note };
}

export async function decide(
  project: Answering & Pick<Project, "channels">,
  chat: string,
  ask: SlipMessage,
  verb: Verb,
  reason: string = "",
): Promise<void> {
  const result: AnswerResult = await answer(project, ask.channel, ask.key, {
    ...answerOf(verb),
    reason,
    chat,
  });
  await project.channels.notify(chat, outcomeText(ask, result));
}

export function outcomeText(ask: SlipMessage, result: AnswerResult): string {
  const isGate: boolean = SLIP[ask.kind].named;
  if ("note" in result) return isGate ? `feature ${ask.channel} ${result.note}` : result.note;
  if (result.status === 409 && !isGate) return "that slip is not waiting any more";
  if (result.flowsOff) return result.error;
  return result.status === 409
    ? `feature ${ask.channel} is not waiting at that gate`
    : result.error;
}
