/**
 * The slips waiting for a human, and the one funnel every answer to them goes through: the web
 * card's route, `/approve` and `/reject`, a chat app's button, VS Code's picker. A slip is
 * `(channel, key)`: the channel is a feature or a chat, the key says what the answer is for
 * (`AskKind`). A feature's gate goes to `Orchestrator.decide` (only while the flow is on); a
 * chat's change and a tool call wait for go to the lobby. The first answer wins: the next finds
 * nothing waiting.
 */
import { type Json, ValueError } from "../compat.ts";
import { planFromDict, type Toolkit } from "../domain.ts";
import { gateKey } from "../flow.ts";
import { FLOWS_OFF } from "../orchestrator/service.ts";
import { asGate, Gate, specFromDict, waitingGates } from "../orchestrator/state.ts";
import type { AskMsg } from "../wire.ts";
import type { Project } from "./project.ts";

/** What the funnel needs of a project to answer. */
export type Answering = Pick<Project, "orch" | "lobby">;

/** One answer: `reason` = what to change (a Reject) or why a tool call is denied; `output` = the spec or plan as the human edited it. */
export interface Reply {
  approved: boolean;
  reason?: string;
  output?: Json | null;
  /** a tool call: only this one (default), or every one of that tool in the chat */
  scope?: "once" | "chat";
  /** the chat the answer was typed in (null: the web card) and the tools its editor lends */
  chat?: string | null;
  kit?: Toolkit | null;
}

/** What the answer did (`note`), or why it did not: 400 = the answer itself is wrong, 409 = nothing waits there. */
export type Answered = { note: string } | { error: string; status: 400 | 409 };

/** Why an edited plan or spec cannot be taken (the text of the 400); null when it can. */
export function refusal(gate: Gate, out: Json): string | null {
  try {
    if (gate === Gate.PLAN) planFromDict(out);
    if (gate === Gate.SPEC) specFromDict(out);
  } catch (e) {
    if (!(e instanceof ValueError)) throw e;
    return gate === Gate.PLAN ? `invalid plan: ${e.message}` : e.message;
  }
  return null;
}

const nothing = (channel: string, key: string): Answered => ({
  error: `nothing waits at ${key} in ${channel || "the default chat"}`,
  status: 409,
});

/**
 * Every slip waiting in the project: the lobby's (a change, a tool call) and, while the flow
 * is on, each gate a feature waits at, as it was last put to a human.
 */
export function listAsks(p: Pick<Project, "orch" | "lobby" | "log">): AskMsg[] {
  const out: AskMsg[] = [];
  if (p.orch.flowsOn) {
    for (const fid of p.orch.featureIds()) {
      for (const [gate, task] of waitingGates(p.orch.feature(fid))) {
        const ask = p.log.lastAsk(fid, gateKey(gate, task));
        if (ask !== null) out.push(ask);
      }
    }
  }
  return [...out, ...p.lobby.asks()];
}

/**
 * The answer to the slip `key` of `channel`. A change or a tool call is the lobby's when the
 * chat has one up with that key; anything else is read as a feature's gate (`<gate>:<task>`).
 */
export async function answer(
  p: Answering,
  channel: string,
  key: string,
  reply: Reply,
): Promise<Answered> {
  const { approved, reason = "", output = null, scope = "once", chat = null, kit = null } = reply;
  if (p.lobby.kindOf(channel, key) !== null) {
    const note = p.lobby.answerSlip(channel, key, { approved, reason, scope, kit });
    return note === null ? nothing(channel, key) : { note };
  }
  const i = key.indexOf(":");
  let gate: Gate;
  try {
    gate = asGate(key.slice(0, i < 0 ? key.length : i));
  } catch (e) {
    if (e instanceof ValueError) return nothing(channel, key);
    throw e;
  }
  if (!p.orch.flowsOn) return { error: FLOWS_OFF, status: 409 };
  if (output !== null) {
    const refused = refusal(gate, output);
    if (refused !== null) return { error: refused, status: 400 };
  }
  const task = i < 0 ? "" : key.slice(i + 1);
  const note = await p.orch.decide(channel, approved, {
    reason,
    at: [gate, task === "" ? null : task],
    chat,
    editor: kit !== null,
    output,
  });
  return note === null ? nothing(channel, key) : { note };
}

/**
 * What a chat is told of the answer it gave to `ask`: a gate's note names the feature; a change
 * or a tool call that no longer waits (a restart, another answer, a new turn) says so, whatever
 * the flow switch says.
 */
export function told(ask: AskMsg, done: Answered): string {
  const gate = ask.kind === "gate";
  if ("note" in done) return gate ? `feature ${ask.feature_id} ${done.note}` : done.note;
  if (done.status === 409 && !gate) return "that slip is not waiting any more";
  if (done.error === FLOWS_OFF) return done.error;
  return done.status === 409 ? `feature ${ask.feature_id} is not waiting at that gate` : done.error;
}
