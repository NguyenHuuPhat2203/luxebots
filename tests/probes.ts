import type { ChatBridge, Out } from "../src/ui/chat_bridge.ts";
import { DiscordChat } from "../src/ui/discord_chat.ts";
import { SlackChat } from "../src/ui/slack_chat.ts";
import { TelegramChat } from "../src/ui/telegram_chat.ts";

// biome-ignore lint/suspicious/noExplicitAny: a TypeScript mixin's constructor takes any[]
type Bridge = abstract new (...args: any[]) => ChatBridge<string | number>;

/** Reaches the outbox the subclasses see, which a test needs to drive a flush by hand. */
function probing<B extends Bridge>(Base: B) {
  abstract class Probe extends Base {
    peek(chat: string): Out | undefined {
      return this.outs.get(chat);
    }
    /** The chat's outbox, made when it has none. */
    box(chat: string): Out {
      return this.out(chat);
    }
    async flushAll(): Promise<void> {
      for (const [chat, out] of [...this.outs]) await this.flush(chat, out);
    }
    /** `follow` and `flush` are the bridge's own: a test reaches them here. */
    override follow(): void {
      super.follow();
    }
    override async flush(chat: string, out: Out): Promise<void> {
      await super.flush(chat, out);
    }
  }
  return Probe;
}

export class TelegramProbe extends probing(TelegramChat) {}
export class DiscordProbe extends probing(DiscordChat) {
  /** How many answered keys the bridge remembers. */
  remembered(): number {
    return this.taken.size;
  }
  /** A sent slip was withdrawn or answered elsewhere. */
  markRetired(key: string): void {
    this.retired(key);
  }
}
export class SlackProbe extends probing(SlackChat) {
  /** Waits for the work every envelope started (the ack went out first). */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
  /** How many slips' messages and answered keys the bridge holds. */
  held(): [number, number] {
    return [this.posted.size, this.taken.size];
  }
  markDecided(key: string): void {
    this.decided(key);
  }
}
