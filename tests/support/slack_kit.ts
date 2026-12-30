import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import { FakeBrain } from "../../src/brains/brain.ts";
import type { SocketApi, WebApi } from "../../src/integrations/slack_bot.ts";
import { SlackError } from "../../src/integrations/slack_bot.ts";
import { OWNER_ANSWERS } from "../../src/server/chat_apps/chat_bridge.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import type { Project } from "../../src/server/project.ts";
import { sleep, startTask, type TaskHandle } from "../../src/std/aio.ts";
import { SystemFailureError } from "../../src/std/compat.ts";
import {
  fakeHub,
  type Json,
  personalApp,
  temporaryFolder,
  whenAborted,
  writeBotFile,
} from "./helpers.ts";
import { SlackProbe } from "./probes.ts";
import { ROUTE, result } from "./scripts.ts";

export type { Json } from "./helpers.ts";
export { PLAN, ROUTE, result, SPEC } from "./scripts.ts";

const OWNER_ID: string = "U0ME12345";

export { OWNER_ID as ME };
export const CHANNEL: string = "D0555";
export const CHAT: string = `slack:${CHANNEL}`;
export const TOKENS: string = "xapp-1-A0APP-good xoxb-1-good";
export const MEMBER: string = "U0MEMBER1";
export const MEMBER_DM: string = "D0MEM";
export const OWNER_ONLY: string = OWNER_ANSWERS;
export const WORK_CHANNEL: string = "C0CHAN1";
export const GUEST: string = "U0GUEST9";
export const MENTION: string = "<@U0BOT> how does auth work?";

const FOLLOWERS_TAKE_MS: number = 50;
const SLACK_TIMESTAMP_FIELD = "ts";
const CALLS_TO = "to";

function slackRefusal(code: string): SystemFailureError {
  return new SystemFailureError(`Slack answered ${code}`);
}

function codedRefusal(code: string): SlackError {
  return new SlackError(code, `Slack answered ${code}`);
}

export class FakeWeb implements WebApi {
  calls: [string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = [];
  readonly [SLACK_TIMESTAMP_FIELD]: Map<Json, string> = new Map<Json, string>();
  token: string = "";
  postedCount: number = 0;
  dmId: string = "D0DM9";
  botId: string = "B1";
  botUserId: string = "U0BOT";
  dmOf: Record<string, string> = {};
  replies: Map<string, { user?: string; bot_id?: string }[]> = new Map();
  responses: [string, Json][] = [];
  noApp: boolean = false;
  failPosts: boolean = false;
  failNames: boolean = false;
  failReplies: boolean = false;
  streaming: boolean = false;
  failStream: string = "";
  failDelete: boolean = false;

  make = (token: string): FakeWeb => {
    const client: FakeWeb = Object.create(this);
    client.token = token;
    return client;
  };

  private readonly answerers: Record<string, (params: Json) => Json> = {
    "auth.test": (): Json => ({
      ok: true,
      user: "crewbot",
      user_id: this.botUserId,
      bot_id: this.botId,
      team_id: "T1",
    }),
    "apps.connections.open": (): Json => ({ ok: true, url: "wss://x" }),
    "bots.info": (): Json => {
      if (this.noApp) throw slackRefusal("bot_not_found");
      return { ok: true, bot: { app_id: "A1" } };
    },
    "users.info": (params: Json): Json => {
      if (this.failNames) throw slackRefusal("missing_scope");
      return { ok: true, user: { real_name: `name of ${params.user}` } };
    },
    "conversations.open": (params: Json): Json => ({
      ok: true,
      channel: { id: this.dmOf[params.users] ?? this.dmId },
    }),
    "conversations.replies": (params: Json): Json => this.threadReplies(params),
  };

  async call(method: string, params: Json = {}): Promise<Json> {
    this.refuseIfTold(method);
    this.calls.push([method, params]);
    if (method.startsWith("chat.")) return this.chat(method, params);
    return this.answerers[method]?.(params) ?? { ok: true };
  }

  private refuseIfTold(method: string): void {
    if (this.failPosts && method.startsWith("chat.")) throw slackRefusal("500 down");
    const badToken =
      (method === "auth.test" && this.token === "xoxb-bad") ||
      (method === "apps.connections.open" && this.token === "xapp-bad");
    if (badToken) throw slackRefusal("invalid_auth");
  }

  private threadReplies(params: Json): Json {
    if (this.failReplies) throw slackRefusal("channel_not_found");
    const thread = this.replies.get(`${params.channel}:${params.ts}`) ?? [];
    return { ok: true, messages: thread.slice(0, params.limit) };
  }

  private chat(method: string, params: Json): Json {
    if (method === "chat.startStream") return this.startStream(params);
    if (method === "chat.postMessage") {
      const timestamp = `t${++this.postedCount}`;
      this.ts.set(params, timestamp);
      return { ok: true, ts: timestamp, channel: params.channel };
    }
    if (method === "chat.delete" && this.failDelete) throw codedRefusal("cant_delete_message");
    return { ok: true };
  }

  private startStream(params: Json): Json {
    if (!params.thread_ts) throw codedRefusal("invalid_thread_ts");
    if (this.failStream) throw codedRefusal(this.failStream);
    if (!this.streaming) throw codedRefusal("unknown_method");
    return { ok: true, ts: `s${++this.postedCount}`, channel: params.channel };
  }

  async download(url: string, _signal?: AbortSignal, limit?: number): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  async respond(url: string, body: Json): Promise<void> {
    this.responses.push([url, body]);
  }

  [CALLS_TO](method: string): Json[] {
    return this.calls.filter(([name]) => name === method).map(([, params]) => params);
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
  said(): string {
    return this.posts()
      .map((message) => message.text as string)
      .join("\n");
  }
}

export interface FakeSocketSession extends SocketApi {
  error: string;
}

export class FakeSocket {
  made: number = 0;
  closed: number = 0;
  appTokens: string[] = [];
  feed: ((type: string, payload: Json) => Json | undefined) | null = null;
  last: FakeSocketSession | null = null;
  failWith: string = "";

  make = (
    token: string,
    onEvent: (type: string, payload: Json) => Json | undefined,
  ): FakeSocketSession => {
    this.made++;
    this.appTokens.push(token);
    this.feed = onEvent;
    const session: FakeSocketSession = {
      error: "",
      run: async (signal: AbortSignal) => {
        if (this.failWith) {
          session.error = this.failWith;
          return;
        }
        await whenAborted(signal);
        this.closed++;
      },
    };
    this.last = session;
    return session;
  };
}

export interface SlackBridgeOptions {
  clock?: () => number;
  command?: Hub["command"];
  tokens?: string;
  owner?: string | null;
}

function ownerAmong(allow: string[], chosen: string | null | undefined): string | null {
  if (chosen !== undefined) return chosen;
  return allow.includes(OWNER_ID) ? OWNER_ID : null;
}

export function bridge(
  dir: string,
  project: Project,
  allow: string[],
  options: SlackBridgeOptions = {},
): [SlackProbe, FakeWeb, FakeSocket] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "slack", {
    token: options.tokens ?? TOKENS,
    allow,
    owner: ownerAmong(allow, options.owner),
  });
  const web = new FakeWeb();
  const socket = new FakeSocket();
  const transports = { web: web.make, socket: socket.make, clock: options.clock };
  return [new SlackProbe(home, fakeHub(project, options.command), transports), web, socket];
}

const directMessage = (user: string, text: string, extra: Json = {}): Json => ({
  event: { type: "message", channel_type: "im", channel: CHANNEL, user, text, ...extra },
});

export { directMessage as dm };

export async function feed(
  slackBridge: SlackProbe,
  type: string,
  payload: Json,
): Promise<Json | undefined> {
  const acknowledgement = slackBridge.event(type, payload);
  await slackBridge.settled();
  return acknowledgement;
}

export async function settle(slackBridge: SlackProbe): Promise<void> {
  await sleep(FOLLOWERS_TAKE_MS);
  await slackBridge.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

export const buttonClick = (action_id: string, extra: Json = {}): Json => ({
  type: "block_actions",
  user: { id: OWNER_ID },
  trigger_id: "trig",
  channel: { id: CHANNEL },
  container: { channel_id: CHANNEL, message_ts: "7" },
  message: { ts: "7", text: "slip" },
  actions: [{ action_id }],
  ...extra,
});

export const submit = (key: string, value: string, user: string = OWNER_ID): Json => ({
  type: "view_submission",
  user: { id: user },
  view: {
    callback_id: `why${key}`,
    private_metadata: CHANNEL,
    state: { values: { why: { why: { type: "plain_text_input", value } } } },
  },
});

export function slipButtons(web: FakeWeb): Json[] {
  const slip = [...web.posts()]
    .reverse()
    .find((message) => message.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return (slip as Json).blocks[1].elements;
}

export interface SentSlip {
  text: string;
  buttons: { label: string; style: string | undefined; id: string }[];
}

export const slipsOf = (web: FakeWeb): SentSlip[] =>
  web
    .posts()
    .filter((message) => message.blocks?.[1]?.elements?.[0]?.action_id)
    .map((message) => ({
      text: message.text as string,
      buttons: message.blocks[1].elements.map((button: Json) => ({
        label: button.text.text as string,
        style: button.style as string | undefined,
        id: button.action_id as string,
      })),
    }));

export function answerSayWith(project: Project, turns: TaskHandle<void>[]): unknown[] {
  const seats: unknown[] = [];
  mock.method(project.lobby, "say", (_text: string, options?: { seat?: string }) => {
    seats.push(options?.seat ?? null);
    return turns.shift() ?? startTask(async () => {});
  });
  return seats;
}

export const channelSays = (
  timestamp: string,
  text: string,
  thread_ts?: string,
  type: string = "message",
): Json => ({
  event: {
    type,
    channel_type: "channel",
    channel: WORK_CHANNEL,
    user: GUEST,
    ts: timestamp,
    text,
    ...(thread_ts ? { thread_ts } : {}),
  },
});
export const threadOf = (timestamp: string): string => `slack:${WORK_CHANNEL}:${timestamp}`;
export const THREAD: string = threadOf("2100.1");

export function guestChannel(
  answers: string[],
  options: SlackBridgeOptions = {},
): [Project, SlackProbe, FakeWeb] {
  const dir = temporaryFolder();
  const brain = new FakeBrain(
    ...answers.flatMap((answer, turn) => [
      result(`s-r${turn}`, "", ROUTE),
      result(`s-d${turn}`, answer),
    ]),
  );
  const project = repoProject(dir, brain);
  const [slackBridge, web] = bridge(dir, project, [OWNER_ID], options);
  slackBridge.startPumps();
  return [project, slackBridge, web];
}

export async function answered(slackBridge: SlackProbe, chat: string): Promise<void> {
  await slackBridge.outboxIfAny(chat)?.turn?.promise;
  await settle(slackBridge);
}
