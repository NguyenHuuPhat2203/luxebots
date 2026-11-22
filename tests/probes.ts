import type { Out } from "../src/ui/chat_bridge.ts";
import { DiscordChat } from "../src/ui/discord_chat.ts";
import { TelegramChat } from "../src/ui/telegram_chat.ts";

/** Reaches the outbox the subclasses see, which a test needs to drive a flush by hand. */
export class TelegramProbe extends TelegramChat {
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
}

export class DiscordProbe extends DiscordChat {
  peek(chat: string): Out | undefined {
    return this.outs.get(chat);
  }
  box(chat: string): Out {
    return this.out(chat);
  }
  async flushAll(): Promise<void> {
    for (const [chat, out] of [...this.outs]) await this.flush(chat, out);
  }
}
