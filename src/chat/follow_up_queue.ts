import type { Attachment, AUTO, Effort } from "../core/domain.ts";
import type { PdfSpot, QueuePause, QueueView } from "../core/wire.ts";
import { readJson, writeJson } from "../std/compat.ts";

export interface QueueItem {
  id: string;
  text: string;
  images: Attachment[];
  model: string | null;
  effort: Effort | typeof AUTO | null;
  about?: PdfSpot;
}

export interface QueueHooks {
  busy(chat: string): boolean;
  send(chat: string, item: QueueItem): void;
  changed(chat: string): void;
}

interface ChatQueue {
  items: QueueItem[];
  paused: QueuePause | null;
}

const hasItems = (value: unknown): value is { items: QueueItem[] } =>
  typeof value === "object" && value !== null && "items" in value && Array.isArray(value.items);

export class FollowUpQueue {
  private readonly file: string;
  private readonly hooks: QueueHooks;
  private readonly chats = new Map<string, ChatQueue>();

  constructor(file: string, hooks: QueueHooks) {
    this.file = file;
    this.hooks = hooks;
    for (const [chat, stored] of Object.entries(readJson<Record<string, unknown>>(file, {}))) {
      if (hasItems(stored) && stored.items.length > 0) {
        this.chats.set(chat, { items: stored.items, paused: "restart" });
      }
    }
  }

  add(chat: string, item: QueueItem): void {
    if (this.hooks.busy(chat)) {
      this.queueOf(chat).items.push(item);
      this.commit(chat);
      return;
    }
    this.resume(chat);
    this.hooks.send(chat, item);
  }

  take(chat: string, id: string): QueueItem | null {
    const queue = this.chats.get(chat);
    const index = queue?.items.findIndex((card) => card.id === id) ?? -1;
    if (!queue || index < 0) return null;
    const [item] = queue.items.splice(index, 1);
    this.commit(chat);
    return item ?? null;
  }

  next(chat: string): void {
    const queue = this.chats.get(chat);
    if (!queue) return;
    queue.paused = null;
    const item = this.hooks.busy(chat) ? undefined : queue.items.shift();
    this.commit(chat);
    if (item) this.hooks.send(chat, item);
  }

  resume(chat: string): void {
    const queue = this.chats.get(chat);
    if (!queue?.paused) return;
    queue.paused = null;
    this.commit(chat);
  }

  drain(chat: string): QueueItem[] {
    const queue = this.chats.get(chat);
    if (!queue) return [];
    const items = queue.items;
    queue.items = [];
    this.commit(chat);
    return items;
  }

  ended(chat: string, how: "done" | "stopped" | "failed"): void {
    const queue = this.chats.get(chat);
    if (!queue || queue.items.length === 0) return;
    if (how !== "done") {
      queue.paused = how;
      this.commit(chat);
      return;
    }
    if (queue.paused) return;
    const [item] = queue.items.splice(0, 1);
    this.commit(chat);
    if (item) this.hooks.send(chat, item);
  }

  view(chat: string): QueueView {
    const queue = this.chats.get(chat);
    return {
      cards: (queue?.items ?? []).map((item) => ({
        id: item.id,
        text: item.text,
        images: item.images.length,
        ...(item.about ? { about: item.about } : {}),
      })),
      paused: queue?.paused ?? null,
    };
  }

  all(): Record<string, QueueView> {
    return Object.fromEntries([...this.chats.keys()].map((chat) => [chat, this.view(chat)]));
  }

  private queueOf(chat: string): ChatQueue {
    let queue = this.chats.get(chat);
    if (!queue) {
      queue = { items: [], paused: null };
      this.chats.set(chat, queue);
    }
    return queue;
  }

  private commit(chat: string): void {
    if (this.chats.get(chat)?.items.length === 0) this.chats.delete(chat);
    writeJson(this.file, Object.fromEntries(this.chats));
    this.hooks.changed(chat);
  }
}
