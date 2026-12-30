import { SlackError, type WebApi } from "../../integrations/slack_bot.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import type { Json } from "../../std/values.ts";
import { dropOldest } from "./bounded.ts";
import { LiveMessage, type LiveMessagePort, LiveMessages, STOP_BUTTON_ID } from "./live_message.ts";

const STREAM_MAX_MS = 9 * 60 * 1000;
const STREAM_PERMANENT: readonly string[] = [
  "unknown_method",
  "missing_scope",
  "not_allowed_token_type",
];

export interface PlainText {
  readonly type: "plain_text";
  readonly text: string;
}

export function plainText(text: string): PlainText {
  return { type: "plain_text", text };
}

export function withoutChannelPings(text: string): string {
  return text.replaceAll("<!", "&lt;!");
}

const STOP_BLOCKS: Json[] = [
  {
    type: "actions",
    elements: [{ type: "button", text: plainText("Stop"), action_id: STOP_BUTTON_ID }],
  },
];

class LiveSlackMessage extends LiveMessage {
  readonly messageTs: string;
  isStream: boolean;
  readonly startedAt: number;
  stopTs?: string;

  constructor(messageTs: string, text: string, now: number, isStream: boolean) {
    super(text, now);
    this.messageTs = messageTs;
    this.isStream = isStream;
    this.startedAt = now;
  }
}

export interface SlackTarget {
  readonly channel: string;
  readonly thread_ts?: string;
}

export interface SlackOutHost {
  readonly prefix: string;
  api(): WebApi;
  clock(): number;
  team(): Promise<string>;
  fail(kind: "send", text: string): void;
}

export class SlackOut implements LiveMessagePort<LiveSlackMessage> {
  private readonly host: SlackOutHost;
  private readonly messages: LiveMessages<LiveSlackMessage> = new LiveMessages(this);
  private readonly lastSpeaker = new Map<string, string>();
  private isStreamSupported = true;

  constructor(host: SlackOutHost) {
    this.host = host;
  }

  reset(): void {
    this.messages.reset();
    this.lastSpeaker.clear();
    this.isStreamSupported = true;
  }

  spoke(chat: string, user: string): void {
    this.lastSpeaker.delete(chat);
    this.lastSpeaker.set(chat, user);
    dropOldest(this.lastSpeaker);
  }

  clock(): number {
    return this.host.clock();
  }

  fail(kind: "send", text: string): void {
    this.host.fail(kind, text);
  }

  targetOf(chat: string): SlackTarget {
    const rest: string = chat.slice(this.host.prefix.length);
    const colon: number = rest.indexOf(":");
    return colon < 0
      ? { channel: rest }
      : { channel: rest.slice(0, colon), thread_ts: rest.slice(colon + 1) };
  }

  private blocks(text: string, more: Json[] = []): { text: string; blocks: Json[] } {
    const safe: string = withoutChannelPings(text);
    return { text: safe, blocks: [{ type: "markdown", text: safe }, ...more] };
  }

  async post(chat: string, text: string, more?: Json[]): Promise<{ ts: string }> {
    const { channel, thread_ts } = this.targetOf(chat);
    return (await this.host.api().call("chat.postMessage", {
      channel,
      ...(thread_ts ? { thread_ts } : {}),
      ...this.blocks(text, more),
      unfurl_links: false,
      unfurl_media: false,
    })) as { ts: string };
  }

  edit(channel: string, messageTs: string, text: string, more: Json[]): Promise<Json> {
    return this.host
      .api()
      .call("chat.update", { channel, ts: messageTs, ...this.blocks(text, more) });
  }

  ephemeral(channel: string, user: string, text: string, threadTs?: string): Promise<Json> {
    return this.host.api().call("chat.postEphemeral", {
      channel,
      user,
      text,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    });
  }

  finish(chat: string, text: string): Promise<void> {
    return this.messages.finish(chat, withoutChannelPings(text));
  }

  show(chat: string, tail: string, isRunning: boolean): Promise<void> {
    return this.messages.show(chat, withoutChannelPings(tail), isRunning);
  }

  async openLive(chat: string, tail: string, now: number): Promise<LiveSlackMessage> {
    const streamed: LiveSlackMessage | null = await this.tryStartStream(chat, tail, now);
    if (streamed !== null) return streamed;
    const message: { ts: string } = await this.post(chat, tail, STOP_BLOCKS);
    return new LiveSlackMessage(message.ts, tail, now, false);
  }

  async updateLive(chat: string, live: LiveSlackMessage, tail: string, now: number): Promise<void> {
    if (live.isStream && now - live.startedAt >= STREAM_MAX_MS) {
      await this.switchToEdit(chat, live, tail, now);
    } else if (live.isEditDue(tail, now)) {
      await this.extend(chat, live, tail, now);
    }
  }

  private async extend(
    chat: string,
    live: LiveSlackMessage,
    tail: string,
    now: number,
  ): Promise<void> {
    const { channel } = this.targetOf(chat);
    if (!live.isStream) {
      await this.edit(channel, live.messageTs, tail, STOP_BLOCKS);
    } else if (tail.startsWith(live.text)) {
      await this.host.api().call("chat.appendStream", {
        channel,
        ts: live.messageTs,
        markdown_text: tail.slice(live.text.length),
      });
    } else {
      await this.switchToEdit(chat, live, tail, now);
      return;
    }
    live.markSent(tail, now);
  }

  private async switchToEdit(
    chat: string,
    live: LiveSlackMessage,
    tail: string,
    now: number,
  ): Promise<void> {
    await this.stopStream(chat, live);
    live.isStream = false;
    await this.edit(this.targetOf(chat).channel, live.messageTs, tail, STOP_BLOCKS);
    live.markSent(tail, now);
  }

  async finishLive(chat: string, live: LiveSlackMessage, text: string): Promise<void> {
    if (live.isStream) {
      if (text.startsWith(live.text)) {
        await this.stopStream(chat, live, text.slice(live.text.length));
        return;
      }
      await this.stopStream(chat, live);
    }
    await this.edit(this.targetOf(chat).channel, live.messageTs, text, []);
  }

  async closeLive(chat: string, live: LiveSlackMessage): Promise<void> {
    if (live.isStream) await this.stopStream(chat, live);
    else await this.edit(this.targetOf(chat).channel, live.messageTs, live.text, []);
  }

  private async tryStartStream(
    chat: string,
    tail: string,
    now: number,
  ): Promise<LiveSlackMessage | null> {
    const { channel, thread_ts } = this.targetOf(chat);
    if (!(this.isStreamSupported && thread_ts)) return null;
    const params: Json = { channel, thread_ts, markdown_text: tail };
    await this.addRecipient(chat, params);
    const messageTs: string | null = await this.startStream(params);
    if (messageTs === null) return null;
    const live = new LiveSlackMessage(messageTs, tail, now, true);
    try {
      live.stopTs = (await this.post(chat, "Working…", STOP_BLOCKS)).ts;
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      this.host.fail("send", errorText(error));
    }
    return live;
  }

  private async addRecipient(chat: string, params: Json): Promise<void> {
    const recipient: string | undefined = this.lastSpeaker.get(chat);
    if (!recipient) return;
    const team: string = await this.host.team();
    if (!team) return;
    params.recipient_user_id = recipient;
    params.recipient_team_id = team;
  }

  private async startStream(params: Json): Promise<string | null> {
    try {
      const reply = (await this.host.api().call("chat.startStream", params)) as { ts?: string };
      return typeof reply.ts === "string" && reply.ts !== "" ? reply.ts : null;
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      if (error instanceof SlackError && STREAM_PERMANENT.includes(error.code)) {
        this.isStreamSupported = false;
      }
      return null;
    }
  }

  private async stopStream(chat: string, live: LiveSlackMessage, rest = ""): Promise<void> {
    const { channel } = this.targetOf(chat);
    try {
      await this.host.api().call("chat.stopStream", {
        channel,
        ts: live.messageTs,
        ...(rest ? { markdown_text: rest } : {}),
      });
    } finally {
      await this.dropStopMessage(chat, live);
    }
  }

  private async dropStopMessage(chat: string, live: LiveSlackMessage): Promise<void> {
    const messageTs: string | undefined = live.stopTs;
    if (messageTs === undefined) return;
    live.stopTs = undefined;
    const { channel } = this.targetOf(chat);
    try {
      await this.host.api().call("chat.delete", { channel, ts: messageTs });
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      await this.tryRetireStopButton(channel, messageTs);
    }
  }

  private async tryRetireStopButton(channel: string, messageTs: string): Promise<void> {
    try {
      await this.edit(channel, messageTs, "Finished.", []);
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
    }
  }
}
