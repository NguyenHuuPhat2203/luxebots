/**
 * The slips waiting for a human, and the one funnel every answer to them goes through: the web
 * card's route, `/approve` and `/reject`, a chat app's button, VS Code's picker. A slip is
 * `(channel, key)`: the channel is a feature or a chat, the key says what the answer is for
 * (`SlipKind`). A feature's gate goes to `Orchestrator.decide` (only while the flow is on); a
 * chat's change and a tool call wait for go to the lobby. The first answer wins: the next finds
 * nothing waiting.
 */

import { planFromDict, type Toolkit } from "../core/domain.ts";
import { gateKey, gateOfKey } from "../core/flow.ts";
import type { CopyTo, SlipMessage } from "../core/wire.ts";
import { FLOWS_OFF } from "../orchestrator/orchestrator.ts";
import { asGate, Gate, specFromDict, waitingGates } from "../orchestrator/state.ts";
import { errorText, InvalidValueError, type Json } from "../std/compat.ts";
import { answerOf, SLIP, type Verb } from "./lines.ts";
import type { Project } from "./project.ts";

/** What the funnel needs of a project to answer. */
export type Answering = Pick<Project, "orch" | "lobby" | "changes" | "approvals" | "copies">;

/** One answer: `reason` = what to change (a Reject) or why a tool call is denied; `output` = the spec or plan as the human edited it. */
export interface SlipAnswer {
  approved: boolean;
  reason?: string;
  output?: Json;
  /** a tool call: only this one (default), or every one of that tool in the chat */
  scope?: "once" | "chat";
  /** a change in a task's copy that is approved: where it goes (default: the project's folder) */
  to?: CopyTo;
  /** the chat the answer was typed in (none: the web card) and the tools its editor lends */
  chat?: string;
  kit?: Toolkit;
}

/** What the answer did (`note`), or why it did not: 400 = the answer itself is wrong, 409 = nothing waits there. */
export type AnswerResult = { note: string } | { error: string; status: 400 | 409 };

/** Why an edited plan or spec cannot be taken (the text of the 400); null when it can. */
export function refusal(gate: Gate, out: Json): string | null {
  try {
    if (gate === Gate.PLAN) planFromDict(out);
    if (gate === Gate.SPEC) specFromDict(out);
  } catch (e) {
    if (!(e instanceof InvalidValueError)) throw e;
    return gate === Gate.PLAN ? `invalid plan: ${e.message}` : e.message;
  }
  return null;
}

const nothing = (channel: string, key: string): AnswerResult => ({
  error: `nothing waits at ${key} in ${channel || "the default chat"}`,
  status: 409,
});

/**
 * Every slip waiting in the project: the lobby's (a change, a tool call) and, while the flow
 * is on, each gate a feature waits at, as it was last put to a human.
 */
export function listSlips(
  p: Pick<Project, "orch" | "changes" | "approvals" | "log">,
): SlipMessage[] {
  const out: SlipMessage[] = [];
  if (p.orch.flowsOn) {
    for (const fid of p.orch.featureIds()) {
      for (const [gate, task] of waitingGates(p.orch.feature(fid))) {
        const ask = p.log.lastSlip(fid, gateKey(gate, task));
        if (ask !== null) out.push(ask);
      }
    }
  }
  return [...out, ...lobbySlips(p)];
}

/** The slips waiting in the lobby's chats: the developer's changes and the tool calls it waits to make. */
export function lobbySlips(p: Pick<Project, "changes" | "approvals">): SlipMessage[] {
  return [...p.changes.slips(), ...p.approvals.slips()];
}

/** What `key` names in `chat`: the change it has up, a tool call (`tool:`), or null when no slip is up. */
export function kindOf(
  p: Pick<Project, "changes">,
  chat: string,
  key: string,
): "change" | "tool" | null {
  if (key.startsWith("tool:")) return "tool";
  return p.changes.asking(chat) === key ? "change" : null;
}

/** The keys of the slips `chat` has up, by kind: what `/approve` with no id picks from. */
export function asking(
  p: Pick<Project, "changes" | "approvals">,
  chat: string,
): { tool: string | null; change: string | null } {
  return { tool: p.approvals.asking(chat), change: p.changes.asking(chat) };
}

/** The chat a message or slip of `channel` belongs to: the channel itself when it is a chat, the chat a feature answers to otherwise (the feature's own id when it answers to none). */
export function chatOf(p: Pick<Project, "links">, channel: string): string {
  return p.links.chat(channel) ?? channel;
}

/** The slips waiting in `chat`: those of the chat itself and those of the features that answer to it. */
export function chatSlips(
  p: Pick<Project, "orch" | "changes" | "approvals" | "log" | "links">,
  chat: string,
): SlipMessage[] {
  return listSlips(p).filter((ask) => chatOf(p, ask.channel) === chat);
}

/**
 * What the copy `chat` works in holds goes where its human says (`to`), and the change it has up
 * (`key`; null: none) is approved with it. When it cannot go there nothing is approved: the slip
 * stays, with what is in the way. `mix` has the chat's developer put both sides together, in a turn of its own.
 */
export async function takeCopy(
  p: Answering,
  chat: string,
  to: CopyTo,
  key: string | null = p.changes.asking(chat),
  kit?: Toolkit,
): Promise<AnswerResult> {
  const { copies, lobby, changes } = p;
  if (copies === null || copies.view(chat) === null) {
    return { error: "this chat works in your folder, not in a copy", status: 409 };
  }
  // a slip that is up says its own chat's turn is over
  if (copies.sharing(chat).some((c) => (c !== chat || key === null) && lobby.running(c))) {
    return {
      error: "the agent is still at work in this copy: wait, or stop it first",
      status: 409,
    };
  }
  let said: string;
  let ask: string | null = null;
  try {
    if (to === "folder") said = await copies.bring(chat);
    else if (to === "pr") said = await copies.request(chat);
    else {
      ask = await copies.mix(chat);
      said =
        ask === null
          ? await copies.bring(chat) // the two go together by now
          : "the agent puts your changes and its own together";
    }
  } catch (e) {
    changes.again(chat);
    return { error: errorText(e), status: 409 };
  }
  const kept =
    key === null
      ? null
      : lobby.answerSlip(chat, key, { approved: true, reason: "", scope: "once" });
  if (ask !== null) lobby.develop(ask, { chat, kit });
  return { note: kept === null ? said : `${kept}; ${said}` };
}

/** The copy `chat` works in is thrown away, with what was not brought or pushed; its next turn makes a new one. */
export async function dropCopy(p: Answering, chat: string): Promise<AnswerResult> {
  const { copies, lobby, changes } = p;
  if (copies === null || copies.view(chat) === null) {
    return { error: "this chat works in your folder, not in a copy", status: 409 };
  }
  const chats = copies.sharing(chat);
  if (chats.some((c) => lobby.running(c))) {
    return { error: "the agent is still at work in this copy: stop it first", status: 409 };
  }
  try {
    await copies.discard(chat);
  } catch (e) {
    return { error: errorText(e), status: 409 };
  }
  for (const c of chats) changes.discard(c);
  return { note: "the copy is gone; the next message starts from a new one" };
}

/**
 * The answer to the slip `key` of `channel`. The key says whose it is: a feature's gate
 * (`gateKey`) goes to the orchestrator, any other (a chat's change, a tool call) to the lobby.
 */
export async function answer(
  p: Answering,
  channel: string,
  key: string,
  reply: SlipAnswer,
): Promise<AnswerResult> {
  const { approved, reason = "", output, scope = "once", to = "folder", chat, kit } = reply;
  const at = gateOfKey(key);
  if (at === null) {
    if (approved && p.copies?.view(channel) && kindOf(p, channel, key) === "change") {
      return takeCopy(p, channel, to, key, kit);
    }
    const note = p.lobby.answerSlip(channel, key, { approved, reason, scope, kit });
    return note === null ? nothing(channel, key) : { note };
  }
  let gate: Gate;
  try {
    gate = asGate(at[0]);
  } catch (e) {
    if (e instanceof InvalidValueError) return nothing(channel, key);
    throw e;
  }
  if (output !== undefined) {
    const refused = refusal(gate, output);
    if (refused !== null) return { error: refused, status: 400 };
  }
  if (!p.orch.flowsOn) return { error: FLOWS_OFF, status: 409 };
  const note = await p.orch.decide(channel, approved, {
    reason,
    at: [gate, at[1]],
    chat,
    editor: kit !== undefined,
    output,
  });
  return note === null ? nothing(channel, key) : { note };
}

/** Answers `ask` with `verb` through the funnel from `chat` (`reason`: what to change), and tells the chat what came of it. */
export async function decide(
  p: Answering & Pick<Project, "channels">,
  chat: string,
  ask: SlipMessage,
  verb: Verb,
  reason = "",
): Promise<void> {
  const done = await answer(p, ask.channel, ask.key, { ...answerOf(verb), reason, chat });
  await p.channels.notify(chat, outcomeText(ask, done));
}

/**
 * What a chat is told of the answer it gave to `ask`: a gate's note names the feature; a change
 * or a tool call that no longer waits (a restart, another answer, a new turn) says so, whatever
 * the flow switch says.
 */
export function outcomeText(ask: SlipMessage, done: AnswerResult): string {
  const gate = SLIP[ask.kind].named;
  if ("note" in done) return gate ? `feature ${ask.channel} ${done.note}` : done.note;
  if (done.status === 409 && !gate) return "that slip is not waiting any more";
  if (done.error === FLOWS_OFF) return done.error;
  return done.status === 409 ? `feature ${ask.channel} is not waiting at that gate` : done.error;
}
