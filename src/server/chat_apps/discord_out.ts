/** What Discord's bridge says out: messages and edits in a channel, and a running turn's live message (one message, edited in place, with a Stop button). */

import type { RestApi } from "../../integrations/discord.ts";
import { errorText, isOSError, type Json } from "../../std/compat.ts";
import { LiveMessage } from "./live_message.ts";

const STOP = [{ type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: "stop" }] }];
const NO_MENTION = { parse: [] };

/** The message a running turn is shown in. */
class Live extends LiveMessage {
  readonly id: string;

  constructor(id: string, text: string, now: number) {
    super(text, now);
    this.id = id;
  }
}

/** What `DiscordOut` needs of the bridge it speaks for. */
export interface DiscordOutHost {
  /** `discord:`, the chats' prefix */
  readonly prefix: string;
  api(): RestApi;
  clock(): number;
  fail(kind: "send", text: string): void;
}

export class DiscordOut {
  private readonly host: DiscordOutHost;
  private readonly lives = new Map<string, Live>();

  constructor(host: DiscordOutHost) {
    this.host = host;
  }

  /** A new bot, or none: nothing that was shown is live any more. */
  reset(): void {
    this.lives.clear();
  }

  /** The channel a chat is. */
  channel(chat: string): string {
    return chat.slice(this.host.prefix.length);
  }

  async post(channel: string, content: string, components?: Json[]): Promise<{ id: string }> {
    return (await this.host.api().call("POST", `/channels/${channel}/messages`, {
      content,
      allowed_mentions: NO_MENTION,
      ...(components ? { components } : {}),
    })) as { id: string };
  }

  edit(
    channel: string,
    id: string,
    content: string,
    components: Json[],
  ): Promise<Json | undefined> {
    return this.host.api().call("PATCH", `/channels/${channel}/messages/${id}`, {
      content,
      allowed_mentions: NO_MENTION,
      components,
    });
  }

  /** The text edits the live message into it (no button) and the live message is forgotten. */
  async finish(chat: string, text: string): Promise<void> {
    const live = this.lives.get(chat);
    this.lives.delete(chat);
    if (live !== undefined) {
      try {
        await this.edit(this.channel(chat), live.id, text, []);
        return;
      } catch (e) {
        if (!isOSError(e)) throw e;
        // the live message is gone: a new one
      }
    }
    await this.post(this.channel(chat), text);
  }

  /** What a running turn shows while it is written: `tail` is its unfinished end; `running` false: it ended. */
  async show(chat: string, tail: string, running: boolean): Promise<void> {
    const live = this.lives.get(chat);
    const now = this.host.clock();
    try {
      if (running && tail !== "") {
        if (live === undefined) {
          const m = await this.post(this.channel(chat), tail, STOP);
          this.lives.set(chat, new Live(m.id, tail, now));
        } else if (live.due(tail, now)) {
          await this.edit(this.channel(chat), live.id, tail, STOP);
          live.sent(tail, now);
        }
      } else if (live !== undefined) {
        // nothing left to show (the turn ended, or a slip is next): the message as it stands
        this.lives.delete(chat);
        await this.edit(this.channel(chat), live.id, live.text, []);
      }
    } catch (e) {
      // a preview: the messages themselves come later
      if (!isOSError(e)) throw e;
      this.host.fail("send", errorText(e));
    }
  }
}
