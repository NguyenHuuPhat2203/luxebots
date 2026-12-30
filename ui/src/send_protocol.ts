// What happens when the human sends, steers, queues, takes back or stops: pure, no React and no DOM, so node checks it
// (tests/ui/send_protocol.test.ts). The page's side effects reach it as `Ports`. A line that is no command starts a turn when
// none runs, so the chat is busy from now on, before the server says so (`begin`); a refusal takes that back.
import type { QueuedMessage, StopBody, WithdrawBody } from "../../src/core/wire.ts";
import { type CallResult, lobbyBody, type DeliveryMode } from "./api.ts";
import { canSend, type Draft, type Pic } from "./composer.ts";
import { lastQueued, type Queue, type Queued, queuedOf } from "./dock.ts";
import type { Mode, TaskLocation } from "./types.ts";

/** What the protocol changes in the queues (`useQueues` gives them). */
export type QueueOps = {
  /** what the chat's queue holds now, not the render's copy */
  now: (chat: string) => Queue;
  steer: (chat: string, item: Queued) => void;
  dropSteer: (chat: string, id: string) => void;
  reached: (chat: string, id: string) => void;
  taking: (chat: string, id: string) => void;
  released: (chat: string, id: string) => void;
  giveBack: (
    chat: string,
    snap: Queue,
    back: readonly QueuedMessage[],
    follow: readonly QueuedMessage[],
  ) => Queued[];
};

/** Everything outside the protocol: the server, the turns, the chat's notes, the composer, the clock's ids. */
export type Ports = {
  post: <T>(url: string, body: unknown) => Promise<CallResult<T>>;
  /** the model and effort every line carries, and who a new task goes to and where it works */
  pick: { model: string; effort: string; mode?: Mode; place?: TaskLocation };
  /** `chat` runs a turn from now on; false when it ran already */
  begin: (chat: string) => boolean;
  abort: (chat: string) => void;
  /** a line only this page sees, in `chat` */
  notify: (chat: string, text: string) => void;
  queue: QueueOps;
  /** messages back into the composer, before whatever is typed there */
  give: (drafts: readonly Queued[]) => void;
  /** the steers `ids` came back to the composer */
  markBack: (ids: readonly string[]) => void;
  /** a steer's request, by its id: taking it back waits for it to land (a withdraw that runs first would find nothing) */
  inflight: Map<string, Promise<boolean>>;
  newId: () => string;
};

/** A line to the lobby; `sending` says how it reaches a chat whose developer works. Whether the server took it. */
export async function deliver(
  p: Ports,
  chat: string,
  text: string,
  images: readonly Pic[],
  sending: DeliveryMode = {},
): Promise<boolean> {
  const began = !text.startsWith("/") && p.begin(chat);
  const r = await p.post("/api/lobby", lobbyBody(text, chat, p.pick, images, sending));
  if (!r.ok) {
    if (began) p.abort(chat);
    p.notify(chat, r.error);
  }
  return r.ok;
}

/** A message into the running turn: its card shows at once; refused, the page has said why and the text goes back to the composer. */
export function steer(p: Ports, chat: string, m: Queued): void {
  p.queue.steer(chat, m);
  const sent = deliver(p, chat, m.text, m.images, { kind: "steer", id: m.id });
  p.inflight.set(m.id, sent);
  void sent.then((ok) => {
    p.inflight.delete(m.id);
    if (ok) return;
    p.queue.dropSteer(chat, m.id);
    p.give([m]);
  });
}

/** Enter: a command goes at once, a line starts a turn when none runs and steers the one that does. A line the server
 *  refused (nobody signed in, the team is off) goes back to the composer. */
export function sendDraft(p: Ports, chat: string, d: Draft, turnRuns: boolean): void {
  if (!canSend(d.text, d.images.length)) return;
  if (d.text.startsWith("/")) void deliver(p, chat, d.text, d.images);
  else if (!turnRuns)
    void deliver(p, chat, d.text, d.images).then((ok) => {
      if (!ok) p.give([{ id: p.newId(), text: d.text, images: d.images }]);
    });
  else steer(p, chat, { id: p.newId(), text: d.text, images: d.images });
}

/** Ctrl+Enter: while a turn runs the server keeps the follow-up and sends it when the turn ends; refused (not logged in,
 *  an image too big), `deliver` has said why and the text goes back to the composer. With no turn it is a plain send. */
export function followUp(p: Ports, chat: string, d: Draft, turnRuns: boolean): void {
  if (!canSend(d.text, d.images.length)) return;
  if (!turnRuns || d.text.startsWith("/")) {
    sendDraft(p, chat, d, turnRuns);
    return;
  }
  const m = { id: p.newId(), text: d.text, images: d.images };
  void deliver(p, chat, m.text, m.images, { kind: "follow_up", id: m.id }).then((ok) => {
    if (!ok) p.give([m]);
  });
}

/** A follow-up, whole, out of the server's queue (Edit, Delete, Alt+Up, Steer now): null when it left already (it was
 *  sent, or another tab took it). */
export async function takeCard(p: Ports, chat: string, id: string): Promise<Queued | null> {
  const r = await p.post<{ item: QueuedMessage | null }>("/api/queue/take", { chat, id });
  if (!r.ok) {
    p.notify(chat, r.error);
    return null;
  }
  return r.body.item && queuedOf(r.body.item);
}

/** A steer back into the composer, if the developer has not got it (a withdraw wins only then). It waits for the steer's
 *  own request to land first, and a second press while the withdraw is on its way does nothing (`taking`). */
export async function takeBack(p: Ports, chat: string, m: Queued): Promise<void> {
  const card = p.queue.now(chat).steer.find((s) => s.id === m.id);
  if (!card || card.taking) return;
  p.queue.taking(chat, m.id);
  if ((await p.inflight.get(m.id)) === false) return; // refused: it came back already
  const r = await p.post<WithdrawBody>("/api/lobby/withdraw", { chat, id: m.id });
  if (!r.ok) {
    p.queue.released(chat, m.id);
    return p.notify(chat, r.error);
  }
  if (r.body.removed) {
    p.queue.dropSteer(chat, m.id);
    p.markBack([m.id]);
    p.give([m]);
  } else {
    p.queue.reached(chat, m.id);
    p.notify(chat, "That message is already with the developer: it can no longer be taken back.");
  }
}

/** Alt+Up: the last queued message back into the composer (a steer by a withdraw, a follow-up out of the server's queue). */
export async function dequeue(p: Ports, chat: string): Promise<void> {
  const last = lastQueued(p.queue.now(chat));
  if (!last) return;
  if (last.kind === "steer") return takeBack(p, chat, last.item);
  const m = await takeCard(p, chat, last.id);
  if (m) p.give([m]);
}

/** Send next: the server runs the chat's queue again, and sends its first card when no turn runs. */
export async function sendNext(p: Ports, chat: string): Promise<void> {
  const r = await p.post("/api/queue/next", { chat });
  if (!r.ok) p.notify(chat, r.error);
}

/** Esc: the chat's turns stop and every queued message comes back to the composer. */
export async function stop(p: Ports, chat: string): Promise<void> {
  const snap = p.queue.now(chat); // before the server answers: the steers' images are only here
  const r = await p.post<StopBody>("/api/lobby/stop", { chat });
  if (!r.ok) return p.notify(chat, r.error);
  p.markBack(r.body.back.map((b) => b.id));
  p.give(p.queue.giveBack(chat, snap, r.body.back, r.body.followUps));
}
