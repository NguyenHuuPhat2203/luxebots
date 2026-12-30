import type { ChatBridge } from "../../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../../src/server/chat_apps/discord_chat.ts";
import type { ChatOutbox } from "../../src/server/chat_apps/outbox.ts";
import { SlackChat } from "../../src/server/chat_apps/slack_chat.ts";
import { TelegramChat } from "../../src/server/chat_apps/telegram_chat.ts";

type MixinArguments = ReturnType<typeof JSON.parse>[];

type Bridge = abstract new (...args: MixinArguments) => ChatBridge<string | number>;

export interface BridgeProbe {
  outboxIfAny(chat: string): ChatOutbox | undefined;
  box(chat: string): ChatOutbox;
  flushAll(): Promise<void>;
  markAnswered(key: string): void;
  startPumps(): void;
  flush(chat: string, out: ChatOutbox): Promise<void>;
}

function probing<B extends Bridge>(
  Base: B,
): B & (abstract new (...args: MixinArguments) => BridgeProbe) {
  abstract class Probe extends Base {
    outboxIfAny(chat: string): ChatOutbox | undefined {
      return this.outbox.get(chat);
    }
    box(chat: string): ChatOutbox {
      return this.outboxOf(chat);
    }
    async flushAll(): Promise<void> {
      for (const [chat, out] of this.outbox.all()) await this.flush(chat, out);
    }
    markAnswered(key: string): void {
      this.slipBook.markAnswered(key);
    }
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
  remembered(): number {
    return this.slipBook.answered;
  }
}
export class SlackProbe extends probing(SlackChat) {
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
  held(): [number, number] {
    return [this.posted.size, this.slipBook.answered];
  }
}
