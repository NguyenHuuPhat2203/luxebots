import type { RestApi } from "../../integrations/discord.ts";
import type { Json } from "../../std/values.ts";
import { LiveMessage, type LiveMessagePort, LiveMessages, STOP_BUTTON_ID } from "./live_message.ts";

export const COMPONENT = { actionRow: 1, button: 2, textInput: 4 } as const;
export const BUTTON_STYLE = { secondary: 2, success: 3, danger: 4 } as const;
export const TEXT_INPUT_PARAGRAPH = 2;

const STOP_ROW: Json[] = [
  {
    type: COMPONENT.actionRow,
    components: [
      {
        type: COMPONENT.button,
        style: BUTTON_STYLE.secondary,
        label: "Stop",
        custom_id: STOP_BUTTON_ID,
      },
    ],
  },
];
const NO_MENTION = { parse: [] };

class LiveDiscordMessage extends LiveMessage {
  readonly id: string;

  constructor(id: string, text: string, now: number) {
    super(text, now);
    this.id = id;
  }
}

export interface DiscordOutHost {
  readonly prefix: string;
  api(): RestApi;
  clock(): number;
  fail(kind: "send", text: string): void;
}

export class DiscordOut implements LiveMessagePort<LiveDiscordMessage> {
  private readonly host: DiscordOutHost;
  private readonly messages: LiveMessages<LiveDiscordMessage> = new LiveMessages(this);

  constructor(host: DiscordOutHost) {
    this.host = host;
  }

  reset(): void {
    this.messages.reset();
  }

  channel(chat: string): string {
    return chat.slice(this.host.prefix.length);
  }

  clock(): number {
    return this.host.clock();
  }

  fail(kind: "send", text: string): void {
    this.host.fail(kind, text);
  }

  async post(chat: string, content: string, components?: Json[]): Promise<{ id: string }> {
    return (await this.host.api().call("POST", `/channels/${this.channel(chat)}/messages`, {
      body: {
        content,
        allowed_mentions: NO_MENTION,
        ...(components ? { components } : {}),
      },
    })) as { id: string };
  }

  edit(chat: string, id: string, content: string, components: Json[]): Promise<Json | undefined> {
    return this.host.api().call("PATCH", `/channels/${this.channel(chat)}/messages/${id}`, {
      body: { content, allowed_mentions: NO_MENTION, components },
    });
  }

  finish(chat: string, text: string): Promise<void> {
    return this.messages.finish(chat, text);
  }

  show(chat: string, tail: string, isRunning: boolean): Promise<void> {
    return this.messages.show(chat, tail, isRunning);
  }

  async openLive(chat: string, tail: string, now: number): Promise<LiveDiscordMessage> {
    const message: { id: string } = await this.post(chat, tail, STOP_ROW);
    return new LiveDiscordMessage(message.id, tail, now);
  }

  async updateLive(
    chat: string,
    live: LiveDiscordMessage,
    tail: string,
    now: number,
  ): Promise<void> {
    if (!live.isEditDue(tail, now)) return;
    await this.edit(chat, live.id, tail, STOP_ROW);
    live.markSent(tail, now);
  }

  async finishLive(chat: string, live: LiveDiscordMessage, text: string): Promise<void> {
    await this.edit(chat, live.id, text, []);
  }

  async closeLive(chat: string, live: LiveDiscordMessage): Promise<void> {
    await this.edit(chat, live.id, live.text, []);
  }
}
