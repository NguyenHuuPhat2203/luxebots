import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import { FakeBrain } from "../../src/brains/brain.ts";
import { newBrainResult } from "../../src/core/domain.ts";
import type { SocketApi, WebApi } from "../../src/integrations/slack_bot.ts";
import { SlackError } from "../../src/integrations/slack_bot.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import type { Project } from "../../src/server/project.ts";
import { type Handle, sleep, spawn } from "../../src/std/aio.ts";
import { OperatingSystemError } from "../../src/std/compat.ts";
import { personalApp, tmpDir, writeBotFile } from "./helpers.ts";
import { SlackProbe } from "./probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Slack payloads are JSON, read by key
export type Json = Record<string, any>;

export const ME = "U0ME12345";
export const CHANNEL = "D0555";
export const CHAT = `slack:${CHANNEL}`;
export const TOKENS = "xapp-1-A0APP-good xoxb-1-good";
export const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
export const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
export const PLAN = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
};

export const result = (sessionId: string, text: string, structured?: Json) =>
  newBrainResult({ sessionId, text, structured: structured ?? null });

/**
 * Slack's Web API in memory: every call recorded; `auth.test` refuses the bot token "xoxb-bad",
 * `apps.connections.open` the app token "xapp-bad".
 */
export class FakeWeb implements WebApi {
  calls: [string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = [];
  readonly ts = new Map<Json, string>(); // a posted message -> its ts
  token = "";
  n = 0;
  dmId = "D0DM9"; // the channel `conversations.open` opens
  botId = "B1"; // what `auth.test` says the tokens belong to
  botUserId = "U0BOT"; // the bot's own user id (`U…`)
  dmOf: Record<string, string> = {}; // a user's own DM with the bot, when it is not `dmId`
  replies = new Map<string, { user?: string; bot_id?: string }[]>(); // `<channel>:<ts>` -> thread messages
  responses: [string, Json][] = []; // what went to a command's `response_url`
  noApp = false; // `bots.info` fails
  failPosts = false; // every message call fails
  failNames = false; // `users.info` fails
  failReplies = false; // `conversations.replies` fails
  streaming = false; // when true, `chat.startStream` succeeds and returns a `ts`
  failStream = ""; // when set, `chat.startStream` throws a SlackError with this code
  failDelete = false; // `chat.delete` fails

  /** A client for `token`: a new object over the same record, as `new Web(token)` is. */
  make = (token: string): FakeWeb => {
    const client: FakeWeb = Object.create(this);
    client.token = token;
    return client;
  };

  async call(method: string, params: Json = {}): Promise<Json> {
    if (this.failPosts && method.startsWith("chat."))
      throw new OperatingSystemError("Slack answered 500 down");
    if (method === "auth.test" && this.token === "xoxb-bad") {
      throw new OperatingSystemError("Slack answered invalid_auth");
    }
    if (method === "apps.connections.open" && this.token === "xapp-bad") {
      throw new OperatingSystemError("Slack answered invalid_auth");
    }
    this.calls.push([method, params]);
    switch (method) {
      case "auth.test":
        return {
          ok: true,
          user: "crewbot",
          user_id: this.botUserId,
          bot_id: this.botId,
          team_id: "T1",
        };
      case "apps.connections.open":
        return { ok: true, url: "wss://x" };
      case "bots.info":
        if (this.noApp) throw new OperatingSystemError("Slack answered bot_not_found");
        return { ok: true, bot: { app_id: "A1" } };
      case "users.info":
        if (this.failNames) throw new OperatingSystemError("Slack answered missing_scope");
        return { ok: true, user: { real_name: `name of ${params.user}` } };
      case "conversations.open":
        return { ok: true, channel: { id: this.dmOf[params.users] ?? this.dmId } };
      case "conversations.replies":
        if (this.failReplies) throw new OperatingSystemError("Slack answered channel_not_found");
        return {
          ok: true,
          messages: (this.replies.get(`${params.channel}:${params.ts}`) ?? []).slice(
            0,
            params.limit,
          ),
        };
      case "chat.startStream":
        if (!params.thread_ts) {
          throw new SlackError("invalid_thread_ts", "Slack answered invalid_thread_ts"); // a DM has none
        }
        if (this.failStream) {
          throw new SlackError(this.failStream, `Slack answered ${this.failStream}`);
        }
        if (!this.streaming)
          throw new SlackError("unknown_method", "Slack answered unknown_method");
        return { ok: true, ts: `s${++this.n}`, channel: params.channel };
      case "chat.postMessage": {
        const ts = `t${++this.n}`;
        this.ts.set(params, ts);
        return { ok: true, ts, channel: params.channel };
      }
      case "chat.delete":
        if (this.failDelete)
          throw new SlackError("cant_delete_message", "Slack answered cant_delete_message");
        return { ok: true };
      default:
        return { ok: true };
    }
  }

  async download(url: string, _signal?: AbortSignal, limit?: number): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  async respond(url: string, body: Json): Promise<void> {
    this.responses.push([url, body]);
  }

  /** The params of every call to `method`. */
  to(method: string): Json[] {
    return this.calls.filter(([m]) => m === method).map(([, p]) => p);
  }

  posts(): Json[] {
    return this.to("chat.postMessage");
  }
  updates(): Json[] {
    return this.to("chat.update");
  }
  ephemerals(): Json[] {
    return this.to("chat.postEphemeral");
  }
  /** The text of every message posted, in order. */
  said(): string {
    return this.posts()
      .map((m) => m.text as string)
      .join("\n");
  }
}

/** A Socket Mode session as the fake drives it: its `error` can be set, as the real one sets its own. */
export interface Session extends SocketApi {
  error: string;
}

/** A socket that opens nothing: `feed` plays envelopes as Slack would, `run` ends on abort. */
export class FakeSocket {
  made = 0;
  closed = 0;
  appTokens: string[] = [];
  feed: ((type: string, payload: Json) => Json | undefined) | null = null;
  last: Session | null = null; // the session made last
  failWith = "";

  make = (token: string, onEvent: (type: string, payload: Json) => Json | undefined): Session => {
    this.made++;
    this.appTokens.push(token);
    this.feed = onEvent;
    const s: Session = {
      error: "",
      run: async (signal) => {
        if (this.failWith) {
          s.error = this.failWith;
          return;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve());
        await promise;
        this.closed++;
      },
    };
    this.last = s;
    return s;
  };
}

export interface SlackBridgeOptions {
  clock?: () => number;
  command?: Hub["command"];
  tokens?: string;
  owner?: string | null;
}

export function bridge(
  dir: string,
  p: Project,
  allow: string[],
  opts: SlackBridgeOptions = {},
): [SlackProbe, FakeWeb, FakeSocket] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "slack", {
    token: opts.tokens ?? TOKENS,
    allow,
    owner: opts.owner === undefined ? (allow.includes(ME) ? ME : null) : opts.owner,
  });
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: opts.command ?? (async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`)),
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const web = new FakeWeb();
  const socket = new FakeSocket();
  return [
    new SlackProbe(home, hub, { web: web.make, socket: socket.make, clock: opts.clock }),
    web,
    socket,
  ];
}

/** A message in a DM, as an `events_api` envelope carries it. */
export const dm = (user: string, text: string, extra: Json = {}): Json => ({
  event: { type: "message", channel_type: "im", channel: CHANNEL, user, text, ...extra },
});

/** One envelope in, and the work it started done. */
export async function feed(dc: SlackProbe, type: string, payload: Json): Promise<Json | undefined> {
  const ack = dc.event(type, payload);
  await dc.settled();
  return ack;
}

/** Let the followers take what was pushed, then send it. */
export async function settle(dc: SlackProbe): Promise<void> {
  await sleep(50);
  await dc.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

/** A click on a button of the message `7`. */
export const press = (action_id: string, extra: Json = {}): Json => ({
  type: "block_actions",
  user: { id: ME },
  trigger_id: "trig",
  channel: { id: CHANNEL },
  container: { channel_id: CHANNEL, message_ts: "7" },
  message: { ts: "7", text: "slip" },
  actions: [{ action_id }],
  ...extra,
});

/** The Reject modal of the slip `key`, submitted with `value`. */
export const submit = (key: string, value: string, user = ME): Json => ({
  type: "view_submission",
  user: { id: user },
  view: {
    callback_id: `why${key}`,
    private_metadata: CHANNEL,
    state: { values: { why: { why: { type: "plain_text_input", value } } } },
  },
});

/** The buttons of the last slip posted. */
export function slipButtons(rest: FakeWeb): Json[] {
  const m = [...rest.posts()]
    .reverse()
    .find((b) => b.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return (m as Json).blocks[1].elements;
}

/** The slips posted so far: each one's text and its buttons (label, style, id). */
export const slipsOf = (rest: FakeWeb) =>
  rest
    .posts()
    .filter((m) => m.blocks?.[1]?.elements?.[0]?.action_id)
    .map((m) => ({
      text: m.text as string,
      buttons: m.blocks[1].elements.map((b: Json) => ({
        label: b.text.text as string,
        style: b.style as string | undefined,
        id: b.action_id as string,
      })),
    }));

export const MEMBER = "U0MEMBER1";
export const MEMBER_DM = "D0MEM";
export const OWNER_ONLY = "only the owner of this bot answers this, in the web UI";

/** The lobby's `say` answered with `turns`, one for each call; the seats it was asked with. */
export function lending(p: Project, turns: Handle<void>[]): unknown[] {
  const seats: unknown[] = [];
  mock.method(p.lobby, "say", (_text: string, opts?: { seat?: string }) => {
    seats.push(opts?.seat ?? null);
    return turns.shift() ?? spawn(async () => {});
  });
  return seats;
}

export const CHAN = "C0CHAN1";
export const GUEST = "U0GUEST9";

/** A channel message of `GUEST`, in the thread `thread_ts` when it has one. */
export const channelSays = (
  ts: string,
  text: string,
  thread_ts?: string,
  type = "message",
): Json => ({
  event: {
    type,
    channel_type: "channel",
    channel: CHAN,
    user: GUEST,
    ts,
    text,
    ...(thread_ts ? { thread_ts } : {}),
  },
});
export const threadOf = (ts: string) => `slack:${CHAN}:${ts}`;
export const THREAD = threadOf("2100.1");

/** A bridge on a project whose brain answers each of `answers` in turn (a route, then a reply). */
export function guestChannel(
  answers: string[],
  opts: SlackBridgeOptions = {},
): [Project, SlackProbe, FakeWeb] {
  const dir = tmpDir();
  const brain = new FakeBrain(
    ...answers.flatMap((a, i) => [result(`s-r${i}`, "", ROUTE), result(`s-d${i}`, a)]),
  );
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME], opts);
  dc.startPumps();
  return [p, dc, rest];
}

/** The turn of `chat` finished and what it wrote sent. */
export async function answered(dc: SlackProbe, chat: string): Promise<void> {
  await dc.peek(chat)?.turn?.promise;
  await settle(dc);
}

export const MENTION = "<@U0BOT> how does auth work?";
