// What the dock above the composer and the status line below it are made of: pure, no React and no DOM, so node
// checks it (tests/web_dock.test.ts): which chats run, the queue of typed messages (the server's follow-ups with this
// tab's steers), the sent lines, the agent's checklist and the context numbers. (What runs now, the jobs panel's rows,
// is `jobrows.ts`.)
import type {
  ChannelMsg,
  Chat,
  QueueCard,
  QueuedMsg,
  QueuePause,
  QueueView,
} from "../../src/wire.ts";
import { resultInput } from "./feed.ts";
import type { Trace } from "./types.ts";

// ---- which chats run -------------------------------------------------------------------------------------------

export type Ended = "done" | "stopped" | "failed" | "unseen";
/** `running`: the chats with a turn at work or waiting in line. `known`: the chats the stream has spoken of (its word
 *  beats a later `GET /api/chats`, which may be older). `ended`: how each chat's last turn ended (`unseen`: the stream
 *  dropped meanwhile, see `resync`); `n` counts the ends, so a reader tells a new end from one it has handled. */
export type Turns = {
  running: ReadonlySet<string>;
  known: ReadonlySet<string>;
  ended: Readonly<Record<string, { ended: Ended; n: number }>>;
};
export const NO_TURNS: Turns = { running: new Set(), known: new Set(), ended: {} };

/** `turn` messages applied in order; anything else in the batch is ignored. */
export function applyTurns(t: Turns, batch: readonly ChannelMsg[]): Turns {
  let out = t;
  for (const m of batch) {
    if (m.type !== "turn") continue;
    const running = new Set(out.running);
    const ended = { ...out.ended };
    if (m.running) running.add(m.feature_id);
    else {
      running.delete(m.feature_id);
      ended[m.feature_id] = { ended: m.ended ?? "done", n: (ended[m.feature_id]?.n ?? 0) + 1 };
    }
    out = { running, known: new Set(out.known).add(m.feature_id), ended };
  }
  return out;
}

/** `chat` runs a turn from now on, before the server says so: the line just sent starts one. */
export const begin = (t: Turns, chat: string): Turns => ({
  ...t,
  running: new Set(t.running).add(chat),
  known: new Set(t.known).add(chat),
});

/** The server refused what `begin` assumed: `chat` is idle again (no end to report). */
export function abort(t: Turns, chat: string): Turns {
  const running = new Set(t.running);
  running.delete(chat);
  return { ...t, running };
}

/** `GET /api/chats` at load or on a poll: it says which chats run, for the chats the stream has not spoken of yet. */
export function seed(t: Turns, chats: readonly Chat[]): Turns {
  const running = new Set(t.running);
  for (const c of chats) {
    if (t.known.has(c.id)) continue;
    if (c.running) running.add(c.id);
    else running.delete(c.id);
  }
  const same = running.size === t.running.size && [...running].every((c) => t.running.has(c));
  return same ? t : { ...t, running };
}

/** The stream dropped and came back: what it said meanwhile is lost, so the server's list is the truth. A chat that ran
 *  and does not any more ended in a way nobody saw: `unseen` (it may have been done as well as failed). It counts as an
 *  end, so a steer still on its way goes (`endSteers`), but it raises no alert. */
export function resync(t: Turns, chats: readonly Chat[]): Turns {
  const running = new Set(chats.filter((c) => c.running).map((c) => c.id));
  const ended = { ...t.ended };
  for (const c of t.running) {
    if (!running.has(c)) ended[c] = { ended: "unseen", n: (ended[c]?.n ?? 0) + 1 };
  }
  return { running, known: new Set([...t.known, ...chats.map((c) => c.id)]), ended };
}

// ---- the queue -------------------------------------------------------------------------------------------------

/** An image of a message in the composer (its `Shot`, as far as the queue cares). */
export type Pic = { media_type: string; data: string; name: string };
/** A message typed while the chat's agent worked, whole. `id` is unique across tabs and is the `client` id the server
 *  and the transcript know it by. */
export type Queued = { id: string; text: string; images: Pic[] };
/** A steer: sent to the server already, shown until the developer has read it (`delivered`). `reached`: a withdraw
 *  found it already with the developer, so it can no longer be taken back. `taking`: a withdraw is on its way, so a
 *  second press does not send another. */
export type Sent = Queued & { reached: boolean; taking: boolean };
/** Why a queue waits for the human: the turn stopped or failed, or the server restarted with cards in it. */
export type Pause = QueuePause;
/** `follow`: the server's follow-up cards (one sent for each turn that ends; images only counted). `steer`: this tab's
 *  steers on their way into the running turn. Only `follow` can be paused. */
export type Queue = { follow: QueueCard[]; steer: Sent[]; paused: Pause | null };
export const EMPTY_QUEUE: Queue = { follow: [], steer: [], paused: null };

export const PAUSE_TEXT: Record<Pause, string> = {
  stopped: "Queue paused: the turn stopped.",
  failed: "Queue paused: the turn failed.",
  restart: "Queue paused: the server restarted.",
};

/** The queue a tab shows: the server's follow-ups and pause (`view`, shared by every tab) with this tab's `local` steers. */
export const shownQueue = (local: Queue | undefined, view: QueueView | undefined): Queue => ({
  follow: view?.follow ?? [],
  steer: local?.steer ?? [],
  paused: view?.paused ?? null,
});

/** `GET /api/queues` answered: the server's views, except those of the chats `newer` (a `queue` message came after the
 *  request started), which stay as `current` has them: the message is later than the list. */
export function mergeQueues(
  fresh: Readonly<Record<string, QueueView>>,
  current: Readonly<Record<string, QueueView>>,
  newer: ReadonlySet<string>,
): Record<string, QueueView> {
  const out = { ...fresh };
  for (const chat of newer) {
    if (current[chat]) out[chat] = current[chat];
    else delete out[chat];
  }
  return out;
}

/** A `queue` message of the stream: it replaces that chat's view; a queue with no card and no pause is none. */
export function applyQueue(
  views: Readonly<Record<string, QueueView>>,
  m: Extract<ChannelMsg, { type: "queue" }>,
): Record<string, QueueView> {
  const { [m.feature_id]: _old, ...rest } = views;
  return m.follow.length
    ? { ...rest, [m.feature_id]: { follow: m.follow, paused: m.paused } }
    : rest;
}

/** A follow-up the server gave back whole, as a message for the composer (an image keeps no name on the wire). */
export const queuedOf = (m: QueuedMsg): Queued => ({
  id: m.id,
  text: m.text,
  images: m.images.map((i) => ({ ...i, name: "image" })),
});

/** A turn of the chat ended. `done`: a steer still waiting stays, the server runs it as the next turn and says
 *  `delivered`. `stopped`, `failed` or `unseen` (an end missed while the stream was down): the steers go (nobody will
 *  read them; the transcript has the lines). */
export const endSteers = (q: Queue, ended: Ended): Queue =>
  ended === "done" || q.steer.length === 0 ? q : { ...q, steer: [] };

// A steer is shown from the moment it is sent. The developer reading it (`delivered`) ends that; so does taking it
// back (a withdraw that won, or Esc) and the server refusing it.

/** `item` was sent as a steer. */
export const sendSteer = (q: Queue, item: Queued): Queue => ({
  ...q,
  steer: [...q.steer, { ...item, reached: false, taking: false }],
});

/** The steers `read` says the developer has read are no longer waiting. */
export const dropRead = (q: Queue, read: (id: string) => boolean): Queue =>
  q.steer.some((s) => read(s.id)) ? { ...q, steer: q.steer.filter((s) => !read(s.id)) } : q;

export const dropSteer = (q: Queue, id: string): Queue => ({
  ...q,
  steer: q.steer.filter((s) => s.id !== id),
});

/** A withdraw found the steer `id` already with the developer. */
export const reached = (q: Queue, id: string): Queue => ({
  ...q,
  steer: q.steer.map((s) => (s.id === id ? { ...s, reached: true, taking: false } : s)),
});

/** A withdraw of the steer `id` is on its way (`taking`), or failed to get an answer (not). */
export const taking = (q: Queue, id: string, on: boolean): Queue => ({
  ...q,
  steer: q.steer.map((s) => (s.id === id ? { ...s, taking: on } : s)),
});

/** What Alt+Up takes back: the last follow-up (by id: the server gives it back whole), else the last steer that can
 *  still be withdrawn and is not being. */
export function lastQueued(
  q: Queue,
): { kind: "follow"; id: string } | { kind: "steer"; item: Queued } | null {
  const follow = q.follow.at(-1);
  if (follow) return { kind: "follow", id: follow.id };
  const steer = q.steer.findLast((s) => !s.reached && !s.taking);
  return steer ? { kind: "steer", item: steer } : null;
}

/** Esc stopped the turn: `snap` is the queue as it stood when Stop was pressed, `back` what the server gave back of the
 *  steers and `follow` of the follow-ups, both whole. The messages for the composer are the steers of `back` (their
 *  images the server's, else the ones of this tab's own card in `snap`), then every follow-up; `queue` is `q` without
 *  the steers. */
export function giveBack(
  q: Queue,
  snap: Queue,
  back: readonly QueuedMsg[],
  follow: readonly QueuedMsg[],
): { queue: Queue; drafts: Queued[] } {
  const drafts: Queued[] = [
    ...back.map((b) => {
      const m = queuedOf(b);
      return m.images.length
        ? m
        : { ...m, images: snap.steer.find((s) => s.id === b.id)?.images ?? [] };
    }),
    ...follow.map(queuedOf),
  ];
  const gone = new Set(drafts.map((d) => d.id));
  return { queue: { ...q, steer: q.steer.filter((s) => !gone.has(s.id)) }, drafts };
}

/** Messages as one composer draft: texts joined by a blank line, images together. */
export const gather = (drafts: readonly Queued[]) => ({
  text: drafts
    .map((d) => d.text)
    .filter(Boolean)
    .join("\n\n"),
  images: drafts.flatMap((d) => d.images),
});

/** What older pages kept in `localStorage`: a queue per chat (`queue:<chat>`) and the claims of the cards a tab sent
 *  (`queue-sent:<id>`). The server keeps the queue now, so these are never sent: they are removed, once, at load (a
 *  card with images can weigh megabytes of the origin's quota). */
export function dropOldQueues(store: Pick<Storage, "length" | "key" | "removeItem">): void {
  const old: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith("queue:") || key?.startsWith("queue-sent:")) old.push(key);
  }
  for (const key of old) store.removeItem(key);
}

// ---- what the chat shows ---------------------------------------------------------------------------------------

/** The lines the human sent in `chat`, oldest first (Up and Down in the composer): a line repeated back to back is one. */
export function sentLines(msgs: readonly ChannelMsg[], chat: string, max = 100): string[] {
  const out: string[] = [];
  for (const m of msgs) {
    if (m.type === "human" && m.feature_id === chat && m.text && out.at(-1) !== m.text) {
      out.push(m.text);
    }
  }
  return out.slice(-max);
}

export type Todo = {
  content: string;
  activeForm: string;
  status: "pending" | "in_progress" | "completed";
};

/** The checklist of the chat's latest top-level `TodoWrite` call; null when the agent wrote none. */
export function latestTodos(msgs: readonly ChannelMsg[], chat: string): Todo[] | null {
  const call = msgs.findLast(
    (m): m is Trace =>
      m.type === "trace" &&
      m.feature_id === chat &&
      m.kind === "tool_use" &&
      m.tool === "TodoWrite" &&
      !m.parent,
  );
  const list = (call?.input as { todos?: unknown } | null | undefined)?.todos;
  if (!Array.isArray(list)) return null;
  return list.flatMap((t: Partial<Todo> | null) =>
    t && typeof t.content === "string"
      ? [
          {
            content: t.content,
            activeForm: typeof t.activeForm === "string" ? t.activeForm : t.content,
            status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending",
          } satisfies Todo,
        ]
      : [],
  );
}

export const todosDone = (todos: readonly Todo[]) =>
  todos.filter((t) => t.status === "completed").length;

/** Whether the progress panel shows: while the turn runs, or while an item is open; not once all is done and the turn is over. */
export const showProgress = (todos: readonly Todo[] | null, running: boolean) =>
  !!todos?.length && (running || todosDone(todos) < todos.length);

/** Seconds as `m:ss`. */
export const clock = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// ---- the status line -------------------------------------------------------------------------------------------

/** The context the developer's latest run used (`context_tokens`), of the model's `window` when the server knew it. */
export type Context = { used: number; window?: number };

export function contextOf(msgs: readonly ChannelMsg[], chat: string): Context | null {
  const r = msgs.findLast(
    (m): m is Trace =>
      m.type === "trace" &&
      m.feature_id === chat &&
      m.kind === "result" &&
      m.role === "software-engineer" &&
      !m.parent &&
      typeof resultInput(m).context_tokens === "number",
  );
  const used = resultInput(r).context_tokens;
  if (used === undefined) return null;
  const window = resultInput(r).context_window;
  return { used, window: window && window > 0 ? window : undefined };
}

/** The share of the window used, whole percent; undefined when the window is not known. */
export const contextPct = (c: Context) =>
  c.window ? Math.round((c.used / c.window) * 100) : undefined;

/** Tokens as `950`, `1.5k`, `84k`, `1.2M`. */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${Number((n / 1000).toFixed(1))}k`;
  return String(n);
}

/** `84k of 200k tokens`, or `84k tokens` when the window is not known. */
export const contextTip = (c: Context) =>
  c.window ? `${tokens(c.used)} of ${tokens(c.window)} tokens` : `${tokens(c.used)} tokens`;

/** `$0.042`, `$1.20`. */
export const money = (usd: number) => `$${usd.toFixed(usd >= 1 ? 2 : 3)}`;

/** The folder's own name, whichever way the path is written. */
export const repoName = (path: string) => path.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, "");
