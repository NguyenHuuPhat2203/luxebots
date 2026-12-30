import type { ChatBridge } from "../../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../../src/server/chat_apps/discord_chat.ts";
import type { ChatOutbox } from "../../src/server/chat_apps/outbox.ts";
import { SlackChat } from "../../src/server/chat_apps/slack_chat.ts";
import { TelegramChat } from "../../src/server/chat_apps/telegram_chat.ts";

// biome-ignore lint/suspicious/noExplicitAny: a TypeScript mixin's constructor takes any[]
type Bridge = abstract new (...args: any[]) => ChatBridge<string | number>;

/** Reaches the outbox the subclasses see, which a test needs to drive a flush by hand. */
function probing<B extends Bridge>(Base: B) {
  abstract class Probe extends Base {
    peek(chat: string): ChatOutbox | undefined {
      return this.outbox.get(chat);
    }
    /** The chat's outbox, made when it has none. */
    box(chat: string): ChatOutbox {
      return this.out(chat);
    }
    async flushAll(): Promise<void> {
      for (const [chat, out] of this.outbox.all()) await this.flush(chat, out);
    }
    /** A sent slip was answered, withdrawn or answered elsewhere. */
    markAnswered(key: string): void {
      this.book.markAnswered(key);
    }
    /** `startPumps` and `flush` are the bridge's own: a test reaches them here. */
    override startPumps(): void {
      super.startPumps();
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
  }
  return Probe;
}

export class TelegramProbe extends probing(TelegramChat) {}
export class DiscordProbe extends probing(DiscordChat) {
  /** How many answered keys the bridge remembers. */
  remembered(): number {
    return this.book.answered;
  }
}
export class SlackProbe extends probing(SlackChat) {
  /** Waits for the work every envelope started (the ack went out first). */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
  /** How many slips' messages and answered keys the bridge holds. */
  held(): [number, number] {
    return [this.posted.size, this.book.answered];
  }
}
