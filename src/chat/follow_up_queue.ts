/**
 * The follow-ups a human queued in a chat while its developer worked, kept by the server: one card is sent for each
 * turn that ends `done`, with no tab needed. The queue pauses when a turn stops or fails (the human decides what runs
 * next), and after a restart (the turn that was running is gone). Saved in a file after every change.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Attachment, AUTO, Effort } from "../core/domain.ts";
import type { PdfSpot, QueuePause, QueueView } from "../core/wire.ts";
import { readJson } from "../std/compat.ts";

/** A follow-up as the human sent it: `id` is the client's own (the transcript's line is known by it). */
export interface QueueItem {
  id: string;
  text: string;
  images: Attachment[];
  /** what the human picked, as the lobby takes it (`SayOptions`) */
  model: string | null;
  effort: Effort | typeof AUTO | null;
  /** the part of a PDF it asks about */
  about?: PdfSpot;
}

/** What the queue asks of its owner: whether a chat's turn runs, to send a card as a turn, and to hear of a change. */
export interface QueueHooks {
  busy(chat: string): boolean;
  send(chat: string, item: QueueItem): void;
  changed(chat: string): void;
}

interface Waiting {
  items: QueueItem[];
  paused: QueuePause | null;
}

export class FollowUpQueue {
  private readonly file: string;
  private readonly hooks: QueueHooks;
  private readonly chats = new Map<string, Waiting>();

  /** A queue the file still holds was not sent: its chat's turn is gone, so it waits for the human (`restart`). */
  constructor(file: string, hooks: QueueHooks) {
    this.file = file;
    this.hooks = hooks;
    for (const [chat, w] of Object.entries(readJson<Record<string, Waiting>>(file, {}))) {
      if (w.items.length > 0) this.chats.set(chat, { items: w.items, paused: "restart" });
    }
  }

  /** A turn runs: `item` goes last. Else the chat's paused queue runs again and `item` is sent now. */
  add(chat: string, item: QueueItem): void {
    if (this.hooks.busy(chat)) {
      this.waiting(chat).items.push(item);
      this.save(chat);
      return;
    }
    const w = this.chats.get(chat);
    if (w?.paused) {
      w.paused = null;
      this.save(chat);
    }
    this.hooks.send(chat, item);
  }

  /** The card `id`, whole, out of the queue; null when there is none. */
  take(chat: string, id: string): QueueItem | null {
    const w = this.chats.get(chat);
    const i = w?.items.findIndex((x) => x.id === id) ?? -1;
    if (!w || i < 0) return null;
    const [item] = w.items.splice(i, 1);
    this.save(chat);
    return item;
  }

  /** Send next: the queue runs again, and when the chat is idle the first card goes now (else after the running turn). */
  next(chat: string): void {
    const w = this.chats.get(chat);
    if (!w) return;
    w.paused = null;
    const item = this.hooks.busy(chat) ? undefined : w.items.shift();
    this.save(chat);
    if (item) this.hooks.send(chat, item);
  }

  /** A human line of their own runs a paused queue again. */
  resume(chat: string): void {
    const w = this.chats.get(chat);
    if (!w?.paused) return;
    w.paused = null;
    this.save(chat);
  }

  /** Every card, whole, and the queue is gone (Stop). */
  drain(chat: string): QueueItem[] {
    const w = this.chats.get(chat);
    if (!w) return [];
    const items = w.items;
    w.items = [];
    this.save(chat);
    return items;
  }

  /** The chat's last turn ended: `done` sends the first card (one for each end) unless paused; else the queue pauses. */
  ended(chat: string, how: "done" | "stopped" | "failed"): void {
    const w = this.chats.get(chat);
    if (!w || w.items.length === 0) return;
    if (how !== "done") {
      w.paused = how;
      this.save(chat);
      return;
    }
    if (w.paused) return;
    const item = w.items.shift() as QueueItem;
    this.save(chat);
    this.hooks.send(chat, item);
  }

  view(chat: string): QueueView {
    const w = this.chats.get(chat);
    return {
      cards: (w?.items ?? []).map((i) => ({
        id: i.id,
        text: i.text,
        images: i.images.length,
        ...(i.about ? { about: i.about } : {}),
      })),
      paused: w?.paused ?? null,
    };
  }

  /** The view of every chat that has cards. */
  all(): Record<string, QueueView> {
    return Object.fromEntries([...this.chats.keys()].map((c) => [c, this.view(c)]));
  }

  private waiting(chat: string): Waiting {
    let w = this.chats.get(chat);
    if (!w) {
      w = { items: [], paused: null };
      this.chats.set(chat, w);
    }
    return w;
  }

  /** An empty queue waits for nothing: it is dropped. Saved, then told. */
  private save(chat: string): void {
    const w = this.chats.get(chat);
    if (w && w.items.length === 0) this.chats.delete(chat);
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.chats)), "utf-8");
    this.hooks.changed(chat);
  }
}
