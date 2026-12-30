import type { QueuedMessage, StopBody, WithdrawBody, Mode } from "../../src/core/wire.ts";
import { type CallResult, type DeliveryMode, lobbyBody } from "./api.ts";
import { canSend, type Draft, type Pic } from "./composer.ts";
import { lastQueued, type Queue, type Queued, queuedOf } from "./dock.ts";
import type { TaskLocation } from "./types.ts";

export type QueueOperations = {
  now: (chat: string) => Queue;
  steer: (chat: string, item: Queued) => void;
  dropSteer: (chat: string, id: string) => void;
  reached: (chat: string, id: string) => void;
  taking: (chat: string, id: string) => void;
  released: (chat: string, id: string) => void;
  giveBack: (
    chat: string,
    queueBeforeStop: Queue,
    back: readonly QueuedMessage[],
    follow: readonly QueuedMessage[],
  ) => Queued[];
};

export type SendDependencies = {
  post: <T>(url: string, body: unknown) => Promise<CallResult<T>>;
  pick: { model: string; effort: string; mode?: Mode; place?: TaskLocation };
  begin: (chat: string) => boolean;
  abort: (chat: string) => void;
  notify: (chat: string, text: string) => void;
  queue: QueueOperations;
  give: (drafts: readonly Queued[]) => void;
  markBack: (ids: readonly string[]) => void;
  inflight: Map<string, Promise<boolean>>;
  newId: () => string;
};

export async function deliver(
  ports: SendDependencies,
  chat: string,
  text: string,
  images: readonly Pic[],
  sending: DeliveryMode = {},
): Promise<boolean> {
  const began = !text.startsWith("/") && ports.begin(chat);
  const reply = await ports.post("/api/lobby", lobbyBody(text, chat, ports.pick, images, sending));
  if (!reply.ok) {
    if (began) ports.abort(chat);
    ports.notify(chat, reply.error);
  }
  return reply.ok;
}

export function steer(ports: SendDependencies, chat: string, message: Queued): void {
  ports.queue.steer(chat, message);
  const sent = deliver(ports, chat, message.text, message.images, {
    mode: "steer",
    id: message.id,
  });
  ports.inflight.set(message.id, sent);
  void sent.then((isTaken) => {
    ports.inflight.delete(message.id);
    if (isTaken) return;
    ports.queue.dropSteer(chat, message.id);
    ports.give([message]);
  });
}

const queuedDraft = (ports: SendDependencies, draft: Draft): Queued => ({
  id: ports.newId(),
  text: draft.text,
  images: draft.images,
});

export function sendDraft(
  ports: SendDependencies,
  chat: string,
  draft: Draft,
  turnRuns: boolean,
): void {
  if (!canSend(draft.text, draft.images.length)) return;
  if (draft.text.startsWith("/")) void deliver(ports, chat, draft.text, draft.images);
  else if (!turnRuns)
    void deliver(ports, chat, draft.text, draft.images).then((isTaken) => {
      if (!isTaken) ports.give([queuedDraft(ports, draft)]);
    });
  else steer(ports, chat, queuedDraft(ports, draft));
}

export function followUp(
  ports: SendDependencies,
  chat: string,
  draft: Draft,
  turnRuns: boolean,
): void {
  if (!canSend(draft.text, draft.images.length)) return;
  if (!turnRuns || draft.text.startsWith("/")) {
    sendDraft(ports, chat, draft, turnRuns);
    return;
  }
  const message = queuedDraft(ports, draft);
  const mode: DeliveryMode = { mode: "follow_up", id: message.id };
  void deliver(ports, chat, message.text, message.images, mode).then((isTaken) => {
    if (!isTaken) ports.give([message]);
  });
}

export async function takeCard(
  ports: SendDependencies,
  chat: string,
  id: string,
): Promise<Queued | null> {
  const reply = await ports.post<{ item: QueuedMessage | null }>("/api/queue/take", { chat, id });
  if (!reply.ok) {
    ports.notify(chat, reply.error);
    return null;
  }
  return reply.body.item && queuedOf(reply.body.item);
}

export async function takeBack(
  ports: SendDependencies,
  chat: string,
  message: Queued,
): Promise<void> {
  const card = ports.queue.now(chat).steer.find((steered) => steered.id === message.id);
  if (!card || card.taking) return;
  ports.queue.taking(chat, message.id);
  if ((await ports.inflight.get(message.id)) === false) return;
  const reply = await ports.post<WithdrawBody>("/api/lobby/withdraw", { chat, id: message.id });
  if (!reply.ok) {
    ports.queue.released(chat, message.id);
    ports.notify(chat, reply.error);
  } else if (reply.body.removed) {
    ports.queue.dropSteer(chat, message.id);
    ports.markBack([message.id]);
    ports.give([message]);
  } else {
    ports.queue.reached(chat, message.id);
    ports.notify(
      chat,
      "That message is already with the developer: it can no longer be taken back.",
    );
  }
}

export async function dequeue(ports: SendDependencies, chat: string): Promise<void> {
  const last = lastQueued(ports.queue.now(chat));
  if (!last) return;
  if (last.kind === "steer") return takeBack(ports, chat, last.item);
  const message = await takeCard(ports, chat, last.id);
  if (message) ports.give([message]);
}

export async function sendNext(ports: SendDependencies, chat: string): Promise<void> {
  const reply = await ports.post("/api/queue/next", { chat });
  if (!reply.ok) ports.notify(chat, reply.error);
}

export async function stop(ports: SendDependencies, chat: string): Promise<void> {
  const queueBeforeStop = ports.queue.now(chat);
  const reply = await ports.post<StopBody>("/api/lobby/stop", { chat });
  if (!reply.ok) return ports.notify(chat, reply.error);
  ports.markBack(reply.body.back.map((item) => item.id));
  ports.give(ports.queue.giveBack(chat, queueBeforeStop, reply.body.back, reply.body.followUps));
}
