// The slips waiting for the human, as data: pure, no React and no DOM, so node checks it (tests/web/slips.test.ts).
// A slip is an `ask` message of kind `gate` (a feature's gate), `change` (what a chat's developer left) or `tool` (a call
// waiting to run); the server's list of them is `GET /api/slips`, and the stream says when it changed.
import type {
  SlipKind,
  SlipMsg,
  SlipsBody,
  ChangeData,
  ChannelMsg,
  FeatureSummary,
  ToolData,
} from "../../src/core/wire.ts";
import { call } from "./api.ts";

/** What names one slip: its channel and its key (a key is unique only inside its channel). */
export const slipId = (a: Pick<SlipMsg, "channel" | "key">) => `${a.channel}|${a.key}`;

/** The list after a batch of live messages: an `ask` puts its slip up (one of the same key is replaced where it stood), a
 *  `decision` takes it down, a `reset` takes down every slip of that channel. The server's list is the truth
 *  (`fetchSlips`, asked again when `touchesSlips` says so); this only makes the page quick. */
export function applySlips(prev: readonly SlipMsg[], batch: readonly ChannelMsg[]): SlipMsg[] {
  let out = [...prev];
  for (const m of batch) {
    if (m.type === "ask") {
      const at = out.findIndex((a) => slipId(a) === slipId(m));
      if (at < 0) out.push(m);
      else out[at] = m;
    } else if (m.type === "decision") out = out.filter((a) => slipId(a) !== slipId(m));
    else if (m.type === "reset") out = out.filter((a) => a.channel !== m.channel);
  }
  return out;
}

/** Whether a batch may have changed the list in a way `applySlips` cannot see (a feature that halts loses its gates
 *  without a `decision`): the page asks the server again. */
export const touchesSlips = (batch: readonly ChannelMsg[]) =>
  batch.some(
    (m) => m.type === "ask" || m.type === "decision" || m.type === "reset" || m.type === "state",
  );

/** `GET /api/slips`, or null when the server did not give a list (the page keeps what it had). */
export async function fetchSlips(get: typeof fetch = fetch): Promise<SlipMsg[] | null> {
  const r = await call<SlipsBody>("/api/slips", undefined, get);
  return r.ok && Array.isArray(r.body.slips) ? r.body.slips : null;
}

const FIRST: Record<SlipKind, number> = { tool: 0, change: 1, gate: 2 };

/** The slips the open chat puts in front of the human, the one to answer first before the rest (the order `/approve`
 *  answers in): its own tool calls, its change, then every feature's gate, whichever chat is open. A change or a tool
 *  call of another chat waits there (the bell lists it). */
export const shown = (slips: readonly SlipMsg[], chat: string): SlipMsg[] =>
  slips
    .filter((a) => a.kind === "gate" || a.channel === chat)
    .sort((a, b) => FIRST[a.kind] - FIRST[b.kind]);

/** The slip in front: the card the human is answering (`answering`, a `slipId`) while it stays in the list (a tool call
 *  coming up must not unmount it with a typed reason and its focus), else a tool call of the open chat (it is the one the
 *  composer's keys answer, and the developer waits on it), else the one the bell opened (`front`, a `slipId`), else the
 *  first. A tool slip the bell picked is honoured among several. */
export function frontOf(
  list: readonly SlipMsg[],
  front: string,
  answering = "",
): SlipMsg | undefined {
  const answered = answering === "" ? undefined : list.find((a) => slipId(a) === answering);
  if (answered) return answered;
  const picked = list.find((a) => slipId(a) === front);
  if (picked?.kind === "tool") return picked;
  return list.find((a) => a.kind === "tool") ?? picked ?? list[0];
}

/** The bell's pick once its slip is answered or gone: no pick, so a later slip is not held back by a stale one. */
export const keepFront = (slips: readonly SlipMsg[], front: string) =>
  slips.some((a) => slipId(a) === front) ? front : "";

/** What a gate asks, as the title of its card. */
const TITLE: Record<string, string> = {
  spec: "Spec ready",
  plan: "Plan ready",
  change: "Change ready to merge",
  bugs: "Bugs found: confirm classification",
  done: "Work finished: approve?",
};

/** What differs between the kinds of slip, in one table: its card's title, what the screen reader says (`title` is the
 *  feature's, for a gate), the placeholder of the box a no opens, whether that no needs words (a rejected gate or change
 *  says what to change; a denied call may say nothing), whether it takes the focus when it opens (not while the human
 *  types in the composer, and never a tool call, whose keys - Ctrl+Enter, Esc, a message - are the composer's), and the
 *  ways to answer it (the Reject or Deny is the last; `edited`: a spec or plan the human changed). */
const SLIP: Record<
  SlipKind,
  {
    title: (s: { gate: string | null }) => string;
    says: (a: SlipMsg, title?: string) => string;
    hint: string;
    reasonRequired: boolean;
    takesFocus: boolean;
    choices: (a: SlipMsg, edited: boolean) => Choice[];
  }
> = {
  tool: {
    title: () => "Allow this tool call?",
    says: (a) => `A ${toolOf(a)?.tool ?? "tool"} call is waiting for your approval`,
    hint: "Tell the agent why, or what to do instead (optional; Enter sends, Esc back)",
    reasonRequired: false,
    takesFocus: false,
    choices: (a) => [
      { label: "Approve", approve: true },
      {
        label: `Approve ${toolOf(a)?.tool ?? "this tool"} for this chat`,
        approve: true,
        scope: "chat",
      },
      { label: "Deny", approve: false },
    ],
  },
  change: {
    title: () => "Keep these changes?",
    says: () => "Changes are waiting for you to keep or send back",
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    choices: (_, edited) => [
      { label: edited ? "Approve edited" : "Approve", approve: true },
      { label: "Reject", approve: false },
    ],
  },
  gate: {
    title: (s) => TITLE[s.gate ?? ""] ?? "Your decision is needed",
    says: (a, title) => `${title || a.channel}: the ${a.gate} gate is waiting for you`,
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    choices: (_, edited) => [
      { label: edited ? "Approve edited" : "Approve", approve: true },
      { label: "Reject", approve: false },
    ],
  },
};

export const slipTitle = (s: { kind: SlipKind; gate: string | null }) => SLIP[s.kind].title(s);

/** Whether a slip that opens takes the focus. */
export const takesFocus = (kind: SlipKind, composerHasText: boolean) =>
  !composerHasText && SLIP[kind].takesFocus;

/** The chat a slip is about: a tool or change slip's own channel, a gate's feature's chat (null when no chat owns it). */
export const slipChat = (a: SlipMsg, features: readonly FeatureSummary[]): string | null =>
  a.kind === "gate" ? (features.find((f) => f.id === a.channel)?.chat ?? null) : a.channel;

/** The `data` of a change slip (null when the slip is not one or carries none). */
export const changeOf = (a: SlipMsg) =>
  a.kind === "change" ? ((a.data ?? null) as ChangeData | null) : null;
/** The `data` of a tool slip. */
export const toolOf = (a: SlipMsg) =>
  a.kind === "tool" ? ((a.data ?? null) as ToolData | null) : null;

/** A call's detail as one line: its first non-empty line, cut at `max`; `more` when there is more of it. */
export function oneLine(detail: string, max = 120): { line: string; more: boolean } {
  const lines = detail.split("\n").filter((l) => l.trim());
  const first = (lines[0] ?? "").trim();
  const cut = first.length > max;
  return { line: cut ? `${first.slice(0, max - 1)}…` : first, more: cut || lines.length > 1 };
}

/** The feature a slip's head names: a gate whose feature another chat owns (`own`: the features of the open chat), since
 *  it is docked here whichever chat is open; a gate of this chat's own feature and every other slip name none. */
export const headFeature = (a: SlipMsg, own: readonly string[]) =>
  a.kind === "gate" && !own.includes(a.channel) ? a.channel : undefined;

/** The checks line of a change slip: no round ran, or a round ran with nothing declared to run, or the round's checks follow. */
export const checksNote = (d: ChangeData) =>
  d.rounds === 0
    ? "No checks ran on it."
    : d.checks.length === 0
      ? `Checks, round ${d.rounds}: none declared.`
      : `Checks, round ${d.rounds}:`;

/** One way to answer a slip: `scope` "chat" approves every call of that tool in this chat from now on. */
export type Choice = { label: string; approve: boolean; scope?: "chat" };

/** The choices of a card, in the order of its list. */
export const choices = (a: SlipMsg, edited = false): Choice[] => SLIP[a.kind].choices(a, edited);

/** Whether a no needs words. */
export const reasonRequired = (a: SlipMsg) => SLIP[a.kind].reasonRequired;

/** What the screen reader says when a slip comes to the front: its title, then what waits. */
export const slipSays = (a: SlipMsg, title?: string) =>
  `${slipTitle(a)} - ${SLIP[a.kind].says(a, title)}`;

/** The placeholder of the box a no opens. */
export const reasonHint = (a: SlipMsg) => SLIP[a.kind].hint;

/** One answer of the human: `output` = the spec or plan as edited. */
export type Answer = { approved: boolean; reason: string; output?: object; scope?: "chat" };

/** The body of `POST /api/slips/answer` for an answer to a slip. */
export const answerBody = (a: SlipMsg, r: Answer) => ({
  channel: a.channel,
  key: a.key,
  approved: r.approved,
  reason: r.reason || undefined,
  output: r.output,
  scope: r.scope,
});
