// The slips waiting for the human, as data: pure, no React and no DOM, so node checks it (tests/ui/slips.test.ts).
// A slip is an `ask` message of kind `gate` (a feature's gate), `change` (what a chat's developer left) or `tool` (a call
// waiting to run); the server's list of them is `GET /api/slips`, and the stream says when it changed.
import type {
  CopyTo,
  CopyView,
  SlipKind,
  SlipMessage,
  SlipsBody,
  ChangeData,
  ChannelMessage,
  FeatureSummary,
  ToolData,
} from "../../src/core/wire.ts";
import { request } from "./api.ts";

/** What names one slip: its channel and its key (a key is unique only inside its channel). */
export const slipId = (a: Pick<SlipMessage, "channel" | "key">) => `${a.channel}|${a.key}`;

/** The list after a batch of live messages: an `ask` puts its slip up (one of the same key is replaced where it stood), a
 *  `decision` takes it down, a `reset` takes down every slip of that channel. The server's list is the truth
 *  (`fetchSlips`, asked again when `touchesSlips` says so); this only makes the page quick. */
export function applySlips(
  prev: readonly SlipMessage[],
  batch: readonly ChannelMessage[],
): SlipMessage[] {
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
export const touchesSlips = (batch: readonly ChannelMessage[]) =>
  batch.some(
    (m) => m.type === "ask" || m.type === "decision" || m.type === "reset" || m.type === "state",
  );

/** `GET /api/slips`, or null when the server did not give a list (the page keeps what it had). */
export async function fetchSlips(get: typeof fetch = fetch): Promise<SlipMessage[] | null> {
  const r = await request<SlipsBody>("/api/slips", undefined, get);
  return r.ok && Array.isArray(r.body.slips) ? r.body.slips : null;
}

const FIRST: Record<SlipKind, number> = { tool: 0, change: 1, gate: 2 };

/** The slips the open chat puts in front of the human, the one to answer first before the rest (the order `/approve`
 *  answers in): its own tool calls, its change, then the gates of its features, and in every chat the gates of a feature
 *  no chat owns. What waits in another chat waits there (the task list and the bell say so). */
export const shown = (
  slips: readonly SlipMessage[],
  chat: string,
  features: readonly FeatureSummary[],
): SlipMessage[] =>
  slips
    .filter((a) => (slipChat(a, features) ?? chat) === chat)
    .sort((a, b) => FIRST[a.kind] - FIRST[b.kind]);

/** The slip in front: the card the human is answering (`answering`, a `slipId`) while it stays in the list (a tool call
 *  coming up must not unmount it with a typed reason and its focus), else a tool call of the open chat (it is the one the
 *  composer's keys answer, and the developer waits on it), else the one the bell opened (`front`, a `slipId`), else the
 *  first. A tool slip the bell picked is honoured among several. */
export function frontOf(
  list: readonly SlipMessage[],
  front: string,
  answering = "",
): SlipMessage | undefined {
  const answered = answering === "" ? undefined : list.find((a) => slipId(a) === answering);
  if (answered) return answered;
  const picked = list.find((a) => slipId(a) === front);
  if (picked?.kind === "tool") return picked;
  return list.find((a) => a.kind === "tool") ?? picked ?? list[0];
}

/** The bell's pick once its slip is answered or gone: no pick, so a later slip is not held back by a stale one. */
export const keepFront = (slips: readonly SlipMessage[], front: string) =>
  slips.some((a) => slipId(a) === front) ? front : "";

/** What a gate asks: the title of its card, the few words of the task list, and whose work it is about. */
const GATE: Record<string, { title: string; brief: string; who: string }> = {
  spec: {
    title: "The requirements are ready for you",
    brief: "Requirements are ready",
    who: "business-analyst",
  },
  plan: { title: "The plan is ready for you", brief: "Plan is ready", who: "tech-lead" },
  change: {
    title: "A finished part is ready for you",
    brief: "A part is ready",
    who: "software-engineer",
  },
  bugs: {
    title: "QA found bugs: is this list right?",
    brief: "Bugs were found",
    who: "quality-assurance",
  },
  done: { title: "The work is ready for you", brief: "Work is ready", who: "tech-lead" },
};
const DECIDE = { title: "Your decision is needed", brief: "Waits for you", who: "tech-lead" };
const gateOf = (gate: string | null) => GATE[gate ?? ""] ?? DECIDE;

const APPROVE_OR_CHANGE = (_: SlipMessage, edited: boolean): Choice[] => [
  { label: edited ? "Approve edited" : "Approve", approve: true },
  { label: "Ask for changes", approve: false },
];

/** Where the work of a task's copy can go, the usual first: once the human's folder changed the same lines, the agent puts
 *  both together; a request to merge only where the project is on a connected git host. */
export const waysOf = (c: CopyView): { label: string; to: CopyTo }[] => [
  ...(c.clash.length > 0 ? [{ label: "Let the agent combine them", to: "mix" as const }] : []),
  { label: "Bring into my folder", to: "folder" },
  ...(c.pr || c.host
    ? [{ label: c.pr ? `Push to ${c.pr.ref}` : "Create pull request", to: "pr" as const }]
    : []),
];

/** What differs between the kinds of slip, in one table: its card's title, the few words of the task list (`brief`), what
 *  the screen reader says (`title` is the feature's, for a gate), the placeholder of the box a no opens, whether that no needs words (a rejected gate or change
 *  says what to change; a denied call may say nothing), whether it takes the focus when it opens (not while the human
 *  types in the composer, and never a tool call, whose keys - Ctrl+Enter, Esc, a message - are the composer's), and the
 *  ways to answer it (the Reject or Deny is the last; `edited`: a spec or plan the human changed). */
const SLIP: Record<
  SlipKind,
  {
    title: (s: { gate: string | null }) => string;
    brief: (s: { gate: string | null }) => string;
    says: (a: SlipMessage, title?: string) => string;
    hint: string;
    reasonRequired: boolean;
    takesFocus: boolean;
    choices: (a: SlipMessage, edited: boolean) => Choice[];
  }
> = {
  tool: {
    title: () => "Allow this step?",
    brief: () => "Asks to run a step",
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
    title: () => "The change is ready for you",
    brief: () => "Change is ready",
    says: () => "Changes are waiting for you to keep or send back",
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    // a change in a copy is kept by saying where it goes
    choices: (a, edited) => {
      const copy = changeOf(a)?.copy;
      if (!copy) return APPROVE_OR_CHANGE(a, edited);
      return [
        ...waysOf(copy).map((w) => ({ ...w, approve: true })),
        { label: "Ask for changes", approve: false },
      ];
    },
  },
  gate: {
    title: (s) => gateOf(s.gate).title,
    brief: (s) => gateOf(s.gate).brief,
    says: (a, title) => `${title || a.channel}: the ${a.gate} gate is waiting for you`,
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    choices: APPROVE_OR_CHANGE,
  },
};

export const slipTitle = (s: { kind: SlipKind; gate: string | null }) => SLIP[s.kind].title(s);
/** What waits, in the few words the task list has room for. */
export const slipBrief = (s: { kind: SlipKind; gate: string | null }) => SLIP[s.kind].brief(s);
/** Whose work a slip is about: the role of the task it names, the gate's own role, a chat's developer for its change or call. */
export const slipRole = (a: SlipMessage, features: readonly FeatureSummary[]): string => {
  if (a.kind !== "gate") return "software-engineer";
  const tasks = features.find((f) => f.id === a.channel)?.tasks;
  return tasks?.find((t) => t.id === a.taskId)?.role ?? gateOf(a.gate).who;
};

/** Whether a slip that opens takes the focus. */
export const takesFocus = (kind: SlipKind, composerHasText: boolean) =>
  !composerHasText && SLIP[kind].takesFocus;

/** The chat a slip is about: a tool or change slip's own channel, a gate's feature's chat (null when no chat owns it). */
export const slipChat = (a: SlipMessage, features: readonly FeatureSummary[]): string | null =>
  a.kind === "gate" ? (features.find((f) => f.id === a.channel)?.chat ?? null) : a.channel;

/** The `data` of a change slip (null when the slip is not one or carries none). */
export const changeOf = (a: SlipMessage) =>
  a.kind === "change" ? ((a.data ?? null) as ChangeData | null) : null;
/** The `data` of a tool slip. */
export const toolOf = (a: SlipMessage) =>
  a.kind === "tool" ? ((a.data ?? null) as ToolData | null) : null;

/** A call's detail as one line: its first non-empty line, cut at `max`; `more` when there is more of it. */
export function oneLine(detail: string, max = 120): { line: string; more: boolean } {
  const lines = detail.split("\n").filter((l) => l.trim());
  const first = (lines[0] ?? "").trim();
  const cut = first.length > max;
  return { line: cut ? `${first.slice(0, max - 1)}…` : first, more: cut || lines.length > 1 };
}

/** The feature a slip's head names: a gate whose feature no chat owns (`own`: the features of the open chat), since it is
 *  docked whichever chat is open; a gate of this chat's own feature and every other slip name none. */
export const headFeature = (a: SlipMessage, own: readonly string[]) =>
  a.kind === "gate" && !own.includes(a.channel) ? a.channel : undefined;

/** What a spec or a plan holds, for the card to show without its details: the plan's tasks, or the spec's criteria. Each
 *  is read as it came: an entry that has not the shape is left out. */
export function planOf(a: SlipMessage): { id: string; role: string; text: string }[] {
  const tasks = a.gate === "plan" ? (a.data?.tasks as unknown) : null;
  return (Array.isArray(tasks) ? tasks : []).flatMap((t) =>
    typeof t?.role === "string" && typeof t.instruction === "string"
      ? [{ id: String(t.id), role: t.role, text: oneLine(t.instruction, 160).line }]
      : [],
  );
}
export function criteriaOf(a: SlipMessage): string[] {
  const all = a.gate === "spec" ? (a.data?.acceptanceCriteria as unknown) : null;
  return (Array.isArray(all) ? all : []).flatMap((c) =>
    typeof c?.text === "string" ? [c.text] : [],
  );
}

/** The checks line of a change slip: no round ran, or a round ran with nothing declared to run, or the round's checks follow. */
export const checksNote = (d: ChangeData) =>
  d.rounds === 0
    ? "No checks ran on it."
    : d.checks.length === 0
      ? `Checks, round ${d.rounds}: none declared.`
      : `Checks, round ${d.rounds}:`;

/** One way to answer a slip: `scope` "chat" approves every call of that tool in this chat from now on; `to`: where a
 *  change in a copy goes. */
export type Choice = { label: string; approve: boolean; scope?: "chat"; to?: CopyTo };

/** The choices of a card, in the order of its list. */
export const choices = (a: SlipMessage, edited = false): Choice[] =>
  SLIP[a.kind].choices(a, edited);

/** Whether a no needs words. */
export const reasonRequired = (a: SlipMessage) => SLIP[a.kind].reasonRequired;

/** What the screen reader says when a slip comes to the front: its title, then what waits. */
export const slipSays = (a: SlipMessage, title?: string) =>
  `${slipTitle(a)} - ${SLIP[a.kind].says(a, title)}`;

/** The placeholder of the box a no opens. */
export const reasonHint = (a: SlipMessage) => SLIP[a.kind].hint;

/** One answer of the human: `output` = the spec or plan as edited. */
export type Answer = {
  approved: boolean;
  reason: string;
  output?: object;
  scope?: "chat";
  to?: CopyTo;
};

/** The body of `POST /api/slips/answer` for an answer to a slip. */
export const answerBody = (a: SlipMessage, r: Answer) => ({
  channel: a.channel,
  key: a.key,
  approved: r.approved,
  reason: r.reason || undefined,
  output: r.output,
  scope: r.scope,
  to: r.to,
});
