import type {
  ChannelMessage,
  ChatListing,
  QueueCard,
  QueuedMessage,
  QueuePause,
  QueueView,
  TurnEnding,
} from "../../src/core/wire.ts";
import { type Todo, todosOf } from "./blocks.ts";
import { DEVELOPER } from "./chat_list.ts";
import type { Pic } from "./composer.ts";
import { resultInput } from "./feed.ts";
import { tokens } from "./format.ts";
import type { TraceMessage } from "./types.ts";

export type Ended = TurnEnding | "unseen";
export type ChatTurnStates = {
  running: ReadonlySet<string>;
  known: ReadonlySet<string>;
  ended: Readonly<Record<string, { ended: Ended; n: number }>>;
};
export const NO_TURNS: ChatTurnStates = { running: new Set(), known: new Set(), ended: {} };

type TurnMessage = Extract<ChannelMessage, { type: "turn" }>;
type Endings = Record<string, { ended: Ended; n: number }>;

const nextEnding = (endings: Endings, chat: string, ended: Ended): { ended: Ended; n: number } => ({
  ended,
  n: (endings[chat]?.n ?? 0) + 1,
});

function applyTurn(states: ChatTurnStates, message: TurnMessage): ChatTurnStates {
  const running: Set<string> = new Set(states.running);
  const ended: Endings = { ...states.ended };
  if (message.running) running.add(message.channel);
  else {
    running.delete(message.channel);
    ended[message.channel] = nextEnding(ended, message.channel, message.ended ?? "done");
  }
  return { running, known: new Set(states.known).add(message.channel), ended };
}

export function applyTurns(
  states: ChatTurnStates,
  batch: readonly ChannelMessage[],
): ChatTurnStates {
  let next: ChatTurnStates = states;
  for (const message of batch) if (message.type === "turn") next = applyTurn(next, message);
  return next;
}

export const beginTurn = (states: ChatTurnStates, chat: string): ChatTurnStates => ({
  ...states,
  running: new Set(states.running).add(chat),
  known: new Set(states.known).add(chat),
});

export function abortTurn(states: ChatTurnStates, chat: string): ChatTurnStates {
  const running: Set<string> = new Set(states.running);
  running.delete(chat);
  return { ...states, running };
}

export function seedTurns(states: ChatTurnStates, chats: readonly ChatListing[]): ChatTurnStates {
  const running: Set<string> = new Set(states.running);
  for (const chat of chats) {
    if (states.known.has(chat.id)) continue;
    if (chat.running) running.add(chat.id);
    else running.delete(chat.id);
  }
  const isSame: boolean =
    running.size === states.running.size && [...running].every((id) => states.running.has(id));
  return isSame ? states : { ...states, running };
}

export function resyncTurns(states: ChatTurnStates, chats: readonly ChatListing[]): ChatTurnStates {
  const running: Set<string> = new Set(chats.filter((chat) => chat.running).map((chat) => chat.id));
  const ended: Endings = { ...states.ended };
  for (const id of states.running) {
    if (!running.has(id)) ended[id] = nextEnding(ended, id, "unseen");
  }
  return { running, known: new Set([...states.known, ...chats.map((chat) => chat.id)]), ended };
}

export type Queued = { id: string; text: string; images: Pic[] };
export type Sent = Queued & { reached: boolean; taking: boolean };
export type Pause = QueuePause;
export type Queue = { follow: QueueCard[]; steer: Sent[]; paused: Pause | null };
export const EMPTY_QUEUE: Queue = { follow: [], steer: [], paused: null };

export const PAUSE_TEXT: Record<Pause, string> = {
  stopped: "Queue paused: the turn stopped.",
  failed: "Queue paused: the turn failed.",
  restart: "Queue paused: the server restarted.",
};

export const shownQueue = (local: Queue | undefined, view: QueueView | undefined): Queue => ({
  follow: view?.cards ?? [],
  steer: local?.steer ?? [],
  paused: view?.paused ?? null,
});

export function mergeQueues(
  fresh: Readonly<Record<string, QueueView>>,
  current: Readonly<Record<string, QueueView>>,
  newer: ReadonlySet<string>,
): Record<string, QueueView> {
  const merged: Record<string, QueueView> = { ...fresh };
  for (const chat of newer) {
    if (current[chat]) merged[chat] = current[chat];
    else delete merged[chat];
  }
  return merged;
}

export function applyQueue(
  views: Readonly<Record<string, QueueView>>,
  message: Extract<ChannelMessage, { type: "queue" }>,
): Record<string, QueueView> {
  const { [message.channel]: previous, ...rest } = views;
  return message.cards.length
    ? { ...rest, [message.channel]: { cards: message.cards, paused: message.paused } }
    : rest;
}

export const queuedOf = (message: QueuedMessage): Queued => ({
  id: message.id,
  text: message.text,
  images: message.images.map((image) => ({ ...image, name: image.name ?? "image" })),
});

export const endSteers = (queue: Queue, ended: Ended): Queue =>
  ended === "done" || queue.steer.length === 0 ? queue : { ...queue, steer: [] };

export const sendSteer = (queue: Queue, item: Queued): Queue => ({
  ...queue,
  steer: [...queue.steer, { ...item, reached: false, taking: false }],
});

export const dropRead = (queue: Queue, isRead: (id: string) => boolean): Queue =>
  queue.steer.some((sent) => isRead(sent.id))
    ? { ...queue, steer: queue.steer.filter((sent) => !isRead(sent.id)) }
    : queue;

export const dropSteer = (queue: Queue, id: string): Queue => ({
  ...queue,
  steer: queue.steer.filter((sent) => sent.id !== id),
});

const changedSteer = (queue: Queue, id: string, changes: Partial<Sent>): Queue => ({
  ...queue,
  steer: queue.steer.map((sent) => (sent.id === id ? { ...sent, ...changes } : sent)),
});

export const markSteerReached = (queue: Queue, id: string): Queue =>
  changedSteer(queue, id, { reached: true, taking: false });

export const markWithdrawing = (queue: Queue, id: string): Queue =>
  changedSteer(queue, id, { taking: true });

export const markWithdrawFailed = (queue: Queue, id: string): Queue =>
  changedSteer(queue, id, { taking: false });

export function lastQueued(
  queue: Queue,
): { kind: "follow"; id: string } | { kind: "steer"; item: Queued } | null {
  const follow: QueueCard | undefined = queue.follow.at(-1);
  if (follow) return { kind: "follow", id: follow.id };
  const steer: Sent | undefined = queue.steer.findLast((sent) => !(sent.reached || sent.taking));
  return steer ? { kind: "steer", item: steer } : null;
}

export function giveBack(
  queue: Queue,
  snapshot: Queue,
  back: readonly QueuedMessage[],
  follow: readonly QueuedMessage[],
): { queue: Queue; drafts: Queued[] } {
  const returned = (message: QueuedMessage): Queued => {
    const queued: Queued = queuedOf(message);
    if (queued.images.length) return queued;
    return {
      ...queued,
      images: snapshot.steer.find((sent) => sent.id === message.id)?.images ?? [],
    };
  };
  const drafts: Queued[] = [...back.map(returned), ...follow.map(queuedOf)];
  const gone: Set<string> = new Set(drafts.map((draft) => draft.id));
  return { queue: { ...queue, steer: queue.steer.filter((sent) => !gone.has(sent.id)) }, drafts };
}

export const joinDrafts = (drafts: readonly Queued[]): { text: string; images: Pic[] } => ({
  text: drafts
    .map((draft) => draft.text)
    .filter(Boolean)
    .join("\n\n"),
  images: drafts.flatMap((draft) => draft.images),
});

const isOldQueueKey = (key: string): boolean =>
  key.startsWith("queue:") || key.startsWith("queue-sent:");

export function dropOldQueues(store: Pick<Storage, "length" | "key" | "removeItem">): void {
  const oldKeys: string[] = [];
  for (let i: number = 0; i < store.length; i++) {
    const key: string | null = store.key(i);
    if (key !== null && isOldQueueKey(key)) oldKeys.push(key);
  }
  for (const key of oldKeys) store.removeItem(key);
}

const MAX_SENT_LINES: number = 100;

export function sentLines(
  messages: readonly ChannelMessage[],
  chat: string,
  max: number = MAX_SENT_LINES,
): string[] {
  const limit: number = max > 0 ? max : Number.POSITIVE_INFINITY;
  const newestFirst: string[] = [];
  for (let i: number = messages.length - 1; i >= 0 && newestFirst.length < limit; i--) {
    const message: ChannelMessage = messages[i];
    if (message.type !== "human" || message.channel !== chat || !message.text) continue;
    if (newestFirst.at(-1) !== message.text) newestFirst.push(message.text);
  }
  return newestFirst.reverse();
}

export function latestTodos(messages: readonly ChannelMessage[], chat: string): Todo[] | null {
  const call: TraceMessage | undefined = messages.findLast(
    (message): message is TraceMessage =>
      message.type === "trace" &&
      message.channel === chat &&
      message.kind === "tool_use" &&
      message.tool === "TodoWrite" &&
      !message.parent,
  );
  const args: Record<string, unknown> = (call?.input ?? {}) as Record<string, unknown>;
  return Array.isArray(args.todos) ? todosOf(args) : null;
}

export const todosDone = (todos: readonly Todo[]): number =>
  todos.filter((todo) => todo.status === "completed").length;

export const showProgress = (todos: readonly Todo[] | null, running: boolean): boolean =>
  !!todos?.length && (running || todosDone(todos) < todos.length);

export const minutesSeconds = (seconds: number): string => {
  const whole: number = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export type Context = { used: number; window?: number };

export function contextOf(messages: readonly ChannelMessage[], chat: string): Context | null {
  const result: TraceMessage | undefined = messages.findLast(
    (message): message is TraceMessage =>
      message.type === "trace" &&
      message.channel === chat &&
      message.kind === "result" &&
      message.role === DEVELOPER &&
      !message.parent &&
      typeof resultInput(message).contextTokens === "number",
  );
  const { contextTokens: used, contextWindow } = resultInput(result);
  if (used === undefined) return null;
  return { used, window: contextWindow && contextWindow > 0 ? contextWindow : undefined };
}

export const contextPct = (context: Context): number | undefined =>
  context.window ? Math.round((context.used / context.window) * 100) : undefined;

export const contextTip = (context: Context): string =>
  context.window
    ? `${tokens(context.used)} of ${tokens(context.window)} tokens`
    : `${tokens(context.used)} tokens`;

export const repoName = (path: string): string =>
  path.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, "");
