/** What Slack's bridge says out: messages and edits in a chat's channel or thread, and a running turn's live message (a native stream, else a message edited in place). */
import { SlackError, type WebApi } from "../../integrations/slack_bot.ts";
import { errorText, isOSError, type Json } from "../../std/compat.ts";
import { trim } from "./bounded.ts";
import { LiveMessage } from "./live_message.ts";

const STREAM_MAX_MS = 9 * 60 * 1000; // close native streams before Slack's 10-minute cap
const STREAM_PERMANENT = new Set(["unknown_method", "missing_scope", "not_allowed_token_type"]);

export const text = (t: string) => ({ type: "plain_text", text: t });
/** Slack's special mentions (`<!channel>`, `<!here>`, `<!everyone>`, `<!subteam^…>`) written out, so a reply cannot ping a channel. */
export const plain = (t: string) => t.replaceAll("<!", "&lt;!");
const STOP = [
  { type: "actions", elements: [{ type: "button", text: text("Stop"), action_id: "stop" }] },
];

/** The message a running turn is shown in, and whether it uses native streaming. */
class Live extends LiveMessage {
  readonly ts: string;
  stream: boolean;
  readonly startedAt: number;
  stop?: string; // a stream's Stop button, a message of its own (a stream's message takes no blocks): its ts

  constructor(ts: string, text: string, now: number, stream: boolean) {
    super(text, now);
    this.ts = ts;
    this.stream = stream;
    this.startedAt = now;
  }
}

/** What `SlackOut` needs of the bridge it speaks for. */
export interface SlackOutHost {
  /** `slack:`, the chats' prefix */
  readonly prefix: string;
  api(): WebApi;
  clock(): number;
  /** the workspace team id, once known ("" when it cannot be found: a stream then goes without a recipient) */
  team(): Promise<string>;
  fail(kind: "send", text: string): void;
}

export class SlackOut {
  private readonly host: SlackOutHost;
  private readonly lives = new Map<string, Live>();
  private readonly lastSpeaker = new Map<string, string>(); // chat -> last user who spoke (for stream recipient)
  private streamSupported = true; // cleared when Slack permanently refuses `chat.startStream`

  constructor(host: SlackOutHost) {
    this.host = host;
  }

  /** A new bot, or none: nothing that was shown is live any more. */
  reset(): void {
    this.lives.clear();
    this.lastSpeaker.clear();
    this.streamSupported = true;
  }

  /** `user` spoke last in `chat`: a stream is shown to them. */
  spoke(chat: string, user: string): void {
    this.lastSpeaker.delete(chat); // the newest speaker last, so the oldest go first when `MAX_CACHE` is passed
    this.lastSpeaker.set(chat, user);
    trim(this.lastSpeaker);
  }

  /** Splits `slack:<channel>` or `slack:<channel>:<thread_ts>` into target channel and optional thread_ts. */
  targetOf(chat: string): { channel: string; thread_ts?: string } {
    const rest = chat.slice(this.host.prefix.length);
    const i = rest.indexOf(":");
    return i < 0 ? { channel: rest } : { channel: rest.slice(0, i), thread_ts: rest.slice(i + 1) };
  }

  /** `said` as a markdown block (and as the notification text), with `more` blocks after it. */
  private blocks(said: string, more: Json[] = []): { text: string; blocks: Json[] } {
    const safe = plain(said);
    return { text: safe, blocks: [{ type: "markdown", text: safe }, ...more] };
  }

  async post(chat: string, said: string, more?: Json[]): Promise<{ ts: string }> {
    const { channel, thread_ts } = this.targetOf(chat);
    return (await this.host.api().call("chat.postMessage", {
      channel,
      ...(thread_ts ? { thread_ts } : {}),
      ...this.blocks(said, more),
      unfurl_links: false,
      unfurl_media: false,
    })) as { ts: string };
  }

  edit(channel: string, ts: string, said: string, more: Json[]): Promise<Json> {
    return this.host.api().call("chat.update", { channel, ts, ...this.blocks(said, more) });
  }

  /** A message only `user` sees. */
  ephemeral(channel: string, user: string, said: string, threadTs?: string): Promise<Json> {
    return this.host.api().call("chat.postEphemeral", {
      channel,
      user,
      text: said,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    });
  }

  /**
   * Starts a Slack native stream (`chat.startStream`) for `chat` if supported; returns null when
   * streaming is unavailable or rejected so the caller falls back to `chat.postMessage` + `chat.update`.
   * Only a thread streams (a DM has no `thread_ts`, which Slack requires), and a streamed turn gets
   * its own Stop message in the thread.
   */
  private async tryStartStream(chat: string, tail: string, now: number): Promise<Live | null> {
    const { channel, thread_ts } = this.targetOf(chat);
    if (!(this.streamSupported && thread_ts)) return null;
    const params: Json = { channel, thread_ts, markdown_text: tail };
    const recipient = this.lastSpeaker.get(chat);
    if (recipient) {
      const team = await this.host.team();
      if (team) {
        params.recipient_user_id = recipient;
        params.recipient_team_id = team;
      }
    }
    let res: { ts?: string };
    try {
      res = (await this.host.api().call("chat.startStream", params)) as typeof res;
    } catch (e) {
      if (!isOSError(e)) throw e;
      if (e instanceof SlackError && STREAM_PERMANENT.has(e.code)) this.streamSupported = false;
      return null;
    }
    if (typeof res.ts !== "string" || res.ts === "") return null;
    const live = new Live(res.ts, tail, now, true);
    try {
      live.stop = (await this.post(chat, "Working…", STOP)).ts;
    } catch (e) {
      if (!isOSError(e)) throw e;
      this.host.fail("send", errorText(e)); // the stream runs without its button
    }
    return live;
  }

  /** Closes an active native stream, appending `rest` if any, and takes its Stop message off. */
  private async stopStream(chat: string, live: Live, rest = ""): Promise<void> {
    const { channel } = this.targetOf(chat);
    try {
      await this.host.api().call("chat.stopStream", {
        channel,
        ts: live.ts,
        ...(rest ? { markdown_text: rest } : {}),
      });
    } finally {
      await this.dropStop(chat, live);
    }
  }

  /** The Stop message of a stream that ended: deleted, or its button taken off when Slack will not delete it. */
  private async dropStop(chat: string, live: Live): Promise<void> {
    const ts = live.stop;
    if (ts === undefined) return;
    live.stop = undefined;
    const { channel } = this.targetOf(chat);
    try {
      await this.host.api().call("chat.delete", { channel, ts });
    } catch (e) {
      if (!isOSError(e)) throw e;
      try {
        await this.edit(channel, ts, "Finished.", []);
      } catch (again) {
        if (!isOSError(again)) throw again;
      }
    }
  }

  /** The text finalizes the live message (closing the stream or editing without the Stop button). */
  async finish(chat: string, raw: string): Promise<void> {
    const said = plain(raw);
    const live = this.lives.get(chat);
    this.lives.delete(chat);
    if (live !== undefined) {
      const { channel } = this.targetOf(chat);
      try {
        if (live.stream) {
          if (said.startsWith(live.text)) {
            await this.stopStream(chat, live, said.slice(live.text.length));
            return;
          }
          await this.stopStream(chat, live);
          await this.edit(channel, live.ts, said, []);
          return;
        }
        await this.edit(channel, live.ts, said, []);
        return;
      } catch (e) {
        if (!isOSError(e)) throw e;
        // the live message is gone: post a fresh one
      }
    }
    await this.post(chat, said);
  }

  /** What a running turn shows while it is written: `raw` is its unfinished tail; `running` false: it ended. */
  async show(chat: string, raw: string, running: boolean): Promise<void> {
    const tail = plain(raw);
    const live = this.lives.get(chat);
    const now = this.host.clock();
    const { channel } = this.targetOf(chat);
    try {
      if (running && tail !== "") {
        if (live === undefined) {
          const streamed = await this.tryStartStream(chat, tail, now);
          if (streamed !== null) {
            this.lives.set(chat, streamed);
          } else {
            const m = await this.post(chat, tail, STOP);
            this.lives.set(chat, new Live(m.ts, tail, now, false));
          }
        } else if (live.stream) {
          if (now - live.startedAt >= STREAM_MAX_MS) {
            // close before Slack's 10-minute stream cap and continue updating the same message (no duplicate)
            await this.stopStream(chat, live);
            live.stream = false;
            await this.edit(channel, live.ts, tail, STOP);
            live.sent(tail, now);
          } else if (live.due(tail, now)) {
            if (tail.startsWith(live.text)) {
              const delta = tail.slice(live.text.length);
              await this.host.api().call("chat.appendStream", {
                channel,
                ts: live.ts,
                markdown_text: delta,
              });
              live.sent(tail, now);
            } else {
              // text shifted (e.g. a link was rewritten): close stream and switch to edit
              await this.stopStream(chat, live);
              live.stream = false;
              await this.edit(channel, live.ts, tail, STOP);
              live.sent(tail, now);
            }
          }
        } else if (live.due(tail, now)) {
          await this.edit(channel, live.ts, tail, STOP);
          live.sent(tail, now);
        }
      } else if (live !== undefined) {
        // nothing left to show (the turn ended, or a slip is next): close the live message as it stands
        this.lives.delete(chat);
        if (live.stream) await this.stopStream(chat, live);
        else await this.edit(channel, live.ts, live.text, []);
      }
    } catch (e) {
      // a preview: the messages themselves come later
      if (!isOSError(e)) throw e;
      this.host.fail("send", errorText(e));
    }
  }
}
