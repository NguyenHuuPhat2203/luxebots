import { DiscordChat } from "../../src/server/chat_apps/discord_chat.ts";
import type { ChatOutbox } from "../../src/server/chat_apps/outbox.ts";
import { SlackChat } from "../../src/server/chat_apps/slack_chat.ts";
import { TelegramChat } from "../../src/server/chat_apps/telegram_chat.ts";

export interface HeldCounts {
  readonly slipMessages: number;
  readonly answeredKeys: number;
}

export class TelegramProbe extends TelegramChat {
  outboxIfAny(chat: string): ChatOutbox | undefined {
    return this.outbox.get(chat);
  }
  override outboxOf(chat: string): ChatOutbox {
    return super.outboxOf(chat);
  }
  async flushAll(): Promise<void> {
    for (const [chat, out] of this.outbox.all()) await this.flush(chat, out);
  }
  override startPumps(): void {
    super.startPumps();
  }
  override async flush(chat: string, out: ChatOutbox): Promise<void> {
    await super.flush(chat, out);
  }
}

export class DiscordProbe extends DiscordChat {
  outboxIfAny(chat: string): ChatOutbox | undefined {
    return this.outbox.get(chat);
  }
  override outboxOf(chat: string): ChatOutbox {
    return super.outboxOf(chat);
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
  remembered(): number {
    return this.slipBook.answered;
  }
}

export class SlackProbe extends SlackChat {
  outboxIfAny(chat: string): ChatOutbox | undefined {
    return this.outbox.get(chat);
  }
  override outboxOf(chat: string): ChatOutbox {
    return super.outboxOf(chat);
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
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
  heldCounts(): HeldCounts {
    return { slipMessages: this.posted.size, answeredKeys: this.slipBook.answered };
  }
}
