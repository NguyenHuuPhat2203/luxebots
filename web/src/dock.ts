// What the dock above the composer and the status line below it are made of: pure, no React and no DOM, so node
// checks it (tests/web_dock.test.ts): which chats run, the per-chat queue of typed messages, the sent lines, the agent's
// checklist and the context numbers. (What runs now, the jobs panel's rows, is `jobrows.ts`.)
import type { ChannelMsg, Chat } from "../../src/wire.ts";
import { resultInput } from "./feed.ts";
import type { Trace } from "./types.ts";

// ---- which chats run -------------------------------------------------------------------------------------------

export type Ended = "done" | "stopped" | "failed";
/** `running`: the chats with a turn at work or waiting in line. `known`: the chats the stream has spoken of (its word
 *  beats a later `GET /api/chats`, which may be older). `ended`: how each chat's last turn ended; `n` counts the ends, so
 *  a reader tells a new end from one it has handled. */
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
 *  and does not any more ended in a way nobody saw: `failed`, so its queue waits for the human instead of sending on. */
export function resync(t: Turns, chats: readonly Chat[]): Turns {
  const running = new Set(chats.filter((c) => c.running).map((c) => c.id));
  const ended = { ...t.ended };
  for (const c of t.running) {
    if (!running.has(c)) ended[c] = { ended: "failed", n: (ended[c]?.n ?? 0) + 1 };
  }
  return { running, known: new Set([...t.known, ...chats.map((c) => c.id)]), ended };
}

// ---- the queue -------------------------------------------------------------------------------------------------

/** An image of a queued message (the composer's `Shot`, as far as the queue cares). */
export type Pic = { media_type: string; data: string; name: string };
/** A message typed while the chat's agent worked. `id` is unique across tabs and is the `client` id the server and
 *  the transcript know it by. */
export type Queued = { id: string; text: string; images: Pic[] };
/** A steer: sent to the server already, shown until the developer has read it (`delivered`). `reached`: a withdraw
 *  found it already with the developer, so it can no longer be taken back. `taking`: a withdraw is on its way, so a
 *  second press does not send another. */
export type Sent = Queued & { reached: boolean; taking: boolean };
/** Why a queue waits for the human: the turn stopped or failed, the server refused a card, or the page loaded a queue
 *  it did not see ending. */
export type Pause = "stopped" | "failed" | "refused" | "reload";
/** `follow`: the follow-ups kept here, one sent for each turn that ends. `steer`: the steers on their way into the
 *  running turn. Only `follow` can be paused, stored, or sent. */
export type Queue = { follow: Queued[]; steer: Sent[]; paused: Pause | null };
export const EMPTY_QUEUE: Queue = { follow: [], steer: [], paused: null };

export const PAUSE_TEXT: Record<Pause, string> = {
  stopped: "Queue paused: the turn stopped.",
  failed: "Queue paused: the turn failed.",
  refused: "Queue paused: the server refused a message.",
  reload: "Queue paused: the page was reloaded.",
};

/** An empty follow-up queue waits for nothing. */
const settle = (q: Queue, follow: Queued[], paused: Pause | null): Queue => ({
  ...q,
  follow,
  paused: follow.length ? paused : null,
});

/** `item` goes last among the follow-ups. A paused queue stays paused. */
export const enqueue = (q: Queue, item: Queued): Queue => ({ ...q, follow: [...q.follow, item] });

export const remove = (q: Queue, id: string): Queue =>
  settle(
    q,
    q.follow.filter((i) => i.id !== id),
    q.paused,
  );

/** The follow-up `id`, taken out of the queue (to send it now, or to edit it); undefined when there is none. */
export const pull = (q: Queue, id: string): [Queued | undefined, Queue] => [
  q.follow.find((i) => i.id === id),
  remove(q, id),
];

/** The human acted on the queue (sent a card, or a new line): it runs again. */
export const resume = (q: Queue): Queue => ({ ...q, paused: null });

/** A turn of the chat ended. `done`: the first follow-up is sent (once; the next one waits for that turn), unless the
 *  queue is paused; a steer still waiting stays, the server runs it as the next turn and says `delivered`. `stopped` or
 *  `failed`: the queue pauses, and the steers go (nobody will read them; the transcript has the lines). */
export function afterEnd(q: Queue, ended: Ended): { queue: Queue; send: Queued | null } {
  if (ended !== "done") return { queue: settle({ ...q, steer: [] }, q.follow, ended), send: null };
  if (q.paused || q.follow.length === 0) return { queue: q, send: null };
  return { queue: settle(q, q.follow.slice(1), null), send: q.follow[0] };
}

/** The server refused a follow-up that had left the queue: it goes back first and the queue waits for the human. */
export const restore = (q: Queue, item: Queued): Queue => ({
  ...q,
  follow: [item, ...q.follow],
  paused: "refused",
});

/** `Send next`. While the chat's turn runs the card is not told into it: the queue only runs again, and sends the
 *  card when that turn ends. Otherwise the first card is taken out to be sent now. */
export function sendNext(q: Queue, busy: boolean): { queue: Queue; send: Queued | null } {
  const first = q.follow[0];
  if (busy || !first) return { queue: resume(q), send: null };
  return { queue: resume(remove(q, first.id)), send: first };
}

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

/** What Alt+Up takes back: the last follow-up, else the last steer that can still be withdrawn and is not being. */
export function lastQueued(q: Queue): { kind: "follow" | "steer"; item: Queued } | null {
  const follow = q.follow.at(-1);
  if (follow) return { kind: "follow", item: follow };
  const steer = q.steer.findLast((s) => !s.reached && !s.taking);
  return steer ? { kind: "steer", item: steer } : null;
}

/** Esc stopped the turn: `snap` is the queue as it stood when Stop was pressed (a turn end may have emptied the live
 *  one meanwhile), `back` what the server gave back. The messages for the composer are the steers of `back` (their
 *  images from `snap`, which the server never has), then every follow-up; `queue` is `q` without them. */
export function giveBack(
  q: Queue,
  snap: Queue,
  back: readonly { id: string; text: string }[],
): { queue: Queue; drafts: Queued[] } {
  const drafts: Queued[] = [
    ...back.map((b) => ({
      id: b.id,
      text: b.text,
      images: snap.steer.find((s) => s.id === b.id)?.images ?? [],
    })),
    ...snap.follow,
  ];
  const gone = new Set(drafts.map((d) => d.id));
  return {
    queue: settle(
      { ...q, steer: q.steer.filter((s) => !gone.has(s.id)) },
      q.follow.filter((f) => !gone.has(f.id)),
      q.paused,
    ),
    drafts,
  };
}

/** Messages as one composer draft: texts joined by a blank line, images together. */
export const gather = (drafts: readonly Queued[]) => ({
  text: drafts
    .map((d) => d.text)
    .filter(Boolean)
    .join("\n\n"),
  images: drafts.flatMap((d) => d.images),
});

const queueKey = (chat: string) => `queue:${chat}`;

const isPic = (p: unknown): p is Pic =>
  !!p &&
  typeof p === "object" &&
  typeof (p as Pic).media_type === "string" &&
  typeof (p as Pic).data === "string" &&
  typeof (p as Pic).name === "string";

/** The cards a stored queue holds: what is not a card is dropped, and anything unreadable is no queue. */
export function readItems(raw: string | null): Queued[] {
  let rows: unknown;
  try {
    rows = raw === null ? [] : JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r: Partial<Queued> | null) =>
    r && typeof r.id === "string" && typeof r.text === "string" && Array.isArray(r.images)
      ? [{ id: r.id, text: r.text, images: r.images.filter(isPic) }]
      : [],
  );
}

type Reading = Pick<Storage, "length" | "key" | "getItem">;
type Writing = Pick<Storage, "setItem" | "removeItem">;

/** Every chat's stored follow-ups. The page did not see how the last turn ended, so each waits for the human. What
 *  `queue:<chat>` held before steering existed is the same list of cards waiting for their turn: it loads as follow-ups. */
export function loadQueues(store: Reading): Record<string, Queue> {
  const out: Record<string, Queue> = {};
  const head = queueKey("");
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(head)) continue;
    const follow = readItems(store.getItem(key));
    if (follow.length) out[key.slice(head.length)] = { follow, steer: [], paused: "reload" };
  }
  return out;
}

/** The follow-ups kept for the next load (a steer is sent already: the transcript has it). A full store is no error:
 *  the queue lives on in memory. */
export function saveQueue(store: Writing, chat: string, q: Queue): void {
  try {
    if (q.follow.length) store.setItem(queueKey(chat), JSON.stringify(q.follow));
    else store.removeItem(queueKey(chat));
  } catch {
    // ponytail: quota exceeded keeps the queue in memory only; images make this the usual cause
  }
}

const CLAIM = "queue-sent:";
const CLAIM_MS = 60_000;

/** Whether this tab may send the card `id`: two tabs of one server both hear a turn end, and the first to claim sends.
 *  A store that cannot write claims nothing and lets the send go. Claims older than a minute are swept. */
export function claim(store: Reading & Writing, id: string, now = Date.now()): boolean {
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(CLAIM) && now - Number(store.getItem(key)) > CLAIM_MS)
        store.removeItem(key);
    }
    if (store.getItem(CLAIM + id) !== null) return false;
    store.setItem(CLAIM + id, String(now));
  } catch {
    // an unwritable store cannot coordinate tabs
  }
  return true;
}

/** The claim of `id` taken back: its send was refused, so the card may be sent again. */
export function release(store: Writing, id: string): void {
  try {
    store.removeItem(CLAIM + id);
  } catch {
    // nothing to take back from an unwritable store
  }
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
