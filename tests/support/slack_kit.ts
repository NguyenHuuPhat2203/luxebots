import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import { FakeBrain } from "../../src/brains/brain.ts";
import { SlackError, type SocketApi, type WebApi } from "../../src/integrations/slack_bot.ts";
import type { BridgeTiming } from "../../src/server/chat_apps/chat_bridge.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import type { Project } from "../../src/server/project.ts";
import { startTask, type TaskHandle } from "../../src/std/aio.ts";
import { SystemFailureError } from "../../src/std/errors.ts";
import type { Json } from "../../src/std/values.ts";
import {
  checked,
  eventually,
  fakeHub,
  type Guard,
  isAnything,
  isNumber,
  isText,
  listOf,
  optional,
  personalApp,
  shapeOf,
  temporaryFolder,
  whenAborted,
  writeBotFile,
} from "./helpers.ts";
import { SlackProbe } from "./probes.ts";
import { ROUTE, result } from "./scripts.ts";

export interface SlackText {
  readonly type?: string;
  readonly text: string;
}

export interface SlackElement {
  readonly type?: string;
  readonly text?: SlackText;
  readonly action_id?: string;
  readonly style?: string;
}

export interface SlackButton extends SlackElement {
  readonly text: SlackText;
  readonly action_id: string;
}

export interface SlackBlock {
  readonly type: string;
  readonly text?: unknown;
  readonly elements?: SlackElement[];
  readonly block_id?: string;
  readonly label?: SlackText;
  readonly element?: unknown;
}

export interface SlackView {
  readonly type: string;
  readonly callback_id: string;
  readonly private_metadata: string;
  readonly title: SlackText;
  readonly blocks: SlackBlock[];
}

export interface SlackParams {
  readonly channel?: string;
  readonly user?: string;
  readonly users?: string;
  readonly text?: string;
  readonly ts?: string;
  readonly thread_ts?: string;
  readonly blocks?: SlackBlock[];
  readonly limit?: number;
  readonly markdown_text?: string;
  readonly trigger_id?: string;
  readonly view?: SlackView;
}

export interface SlackMessage extends SlackParams {
  readonly channel: string;
  readonly text: string;
}

const isSlackText = shapeOf<SlackText>({ type: optional(isText), text: isText });
const isElement = shapeOf<SlackElement>({
  type: optional(isText),
  text: optional(isSlackText),
  action_id: optional(isText),
  style: optional(isText),
});
const isButton = shapeOf<SlackButton>({
  type: optional(isText),
  text: isSlackText,
  action_id: isText,
  style: optional(isText),
});
const isBlock = shapeOf<SlackBlock>({
  type: isText,
  text: isAnything,
  elements: optional(listOf(isElement)),
  block_id: optional(isText),
  label: optional(isSlackText),
  element: isAnything,
});
const isView = shapeOf<SlackView>({
  type: isText,
  callback_id: isText,
  private_metadata: isText,
  title: isSlackText,
  blocks: listOf(isBlock),
});
const parameterFields: { [K in keyof SlackParams]-?: Guard<SlackParams[K]> } = {
  channel: optional(isText),
  user: optional(isText),
  users: optional(isText),
  text: optional(isText),
  ts: optional(isText),
  thread_ts: optional(isText),
  blocks: optional(listOf(isBlock)),
  limit: optional(isNumber),
  markdown_text: optional(isText),
  trigger_id: optional(isText),
  view: optional(isView),
};
const isParams = shapeOf<SlackParams>(parameterFields);
const isMessage = shapeOf<SlackMessage>({ ...parameterFields, channel: isText, text: isText });

export const OWNER_ID: string = "U0ME12345";

export const CHANNEL: string = "D0555";
export const CHAT: string = `slack:${CHANNEL}`;
export const TOKENS: string = "xapp-1-A0APP-good xoxb-1-good";
export const MEMBER: string = "U0MEMBER1";
export const MEMBER_DM: string = "D0MEM";
export const WORK_CHANNEL: string = "C0CHAN1";
export const GUEST: string = "U0GUEST9";
export const MENTION: string = "<@U0BOT> how does auth work?";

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
  readonly timestampOfPost: Map<unknown, string> = new Map<unknown, string>();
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

  private readonly answerers: Record<string, (params: SlackParams) => Json> = {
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
    "users.info": (params: SlackParams): Json => {
      if (this.failNames) throw slackRefusal("missing_scope");
      return { ok: true, user: { real_name: `name of ${params.user}` } };
    },
    "conversations.open": (params: SlackParams): Json => ({
      ok: true,
      channel: { id: this.dmOf[params.users ?? ""] ?? this.dmId },
    }),
    "conversations.replies": (params: SlackParams): Json => this.threadReplies(params),
  };

  async call(method: string, params: Json = {}): Promise<Json> {
    this.refuseIfTold(method);
    this.calls.push([method, params]);
    if (method.startsWith("chat.")) return this.chat(method, params);
    return this.answerers[method]?.(checked(params, isParams)) ?? { ok: true };
  }

  private refuseIfTold(method: string): void {
    if (this.failPosts && method.startsWith("chat.")) throw slackRefusal("500 down");
    const badToken =
      (method === "auth.test" && this.token === "xoxb-bad") ||
      (method === "apps.connections.open" && this.token === "xapp-bad");
    if (badToken) throw slackRefusal("invalid_auth");
  }

  private threadReplies(params: SlackParams): Json {
    if (this.failReplies) throw slackRefusal("channel_not_found");
    const thread = this.replies.get(`${params.channel}:${params.ts}`) ?? [];
    return { ok: true, messages: thread.slice(0, params.limit) };
  }

  private chat(method: string, params: Json): Json {
    if (method === "chat.startStream") return this.startStream(params);
    if (method === "chat.postMessage") {
      const timestamp = `t${++this.postedCount}`;
      this.timestampOfPost.set(params, timestamp);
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

  async download(url: string, { limit }: { limit?: number } = {}): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  async respond(url: string, body: Json): Promise<void> {
    this.responses.push([url, body]);
  }

  callsTo(method: string): SlackParams[] {
    return this.paramsOf(method).map((params) => checked(params, isParams));
  }

  private paramsOf(method: string): Json[] {
    return this.calls.filter(([name]) => name === method).map(([, params]) => params);
  }

  private messagesOf(method: string): SlackMessage[] {
    return this.paramsOf(method).map((params) => checked(params, isMessage));
  }

  posts(): SlackMessage[] {
    return this.messagesOf("chat.postMessage");
  }
  updates(): SlackMessage[] {
    return this.messagesOf("chat.update");
  }
  ephemerals(): SlackMessage[] {
    return this.messagesOf("chat.postEphemeral");
  }
  said(): string {
    return this.posts()
      .map((message) => message.text)
      .join("\n");
  }
}

export interface FakeSocketSession extends SocketApi {
  error: string;
  errorReads: number;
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
    let error = "";
    const session: FakeSocketSession = {
      get error(): string {
        session.errorReads++;
        return error;
      },
      set error(text: string) {
        error = text;
      },
      errorReads: 0,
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

export interface SlackChannelOptions extends BridgeTiming {
  readonly clock?: () => number;
  readonly command?: Hub["command"];
  readonly tokens?: string;
  readonly owner?: string | null;
}

export interface SlackBridgeOptions extends SlackChannelOptions {
  readonly dir: string;
  readonly project: Project;
  readonly allow: string[];
}

export interface SlackRig {
  readonly bridge: SlackProbe;
  readonly web: FakeWeb;
  readonly socket: FakeSocket;
}

export function slackBridge({
  dir,
  project,
  allow,
  command,
  tokens = TOKENS,
  owner = allow.includes(OWNER_ID) ? OWNER_ID : null,
  ...dependencies
}: SlackBridgeOptions): SlackRig {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "slack", { token: tokens, allow, owner });
  const web = new FakeWeb();
  const socket = new FakeSocket();
  const transports = { web: web.make, socket: socket.make, ...dependencies };
  return { bridge: new SlackProbe(home, fakeHub(project, command), transports), web, socket };
}

export async function watched(session: FakeSocketSession | null): Promise<void> {
  if (session === null) throw new Error("no socket session was opened");
  const before = session.errorReads;
  await eventually("the watch looked at the session twice", () => session.errorReads >= before + 2);
}

export const directMessage = (user: string, text: string, extra: Json = {}): Json => ({
  event: { type: "message", channel_type: "im", channel: CHANNEL, user, text, ...extra },
});

export async function feed(
  bridge: SlackProbe,
  type: string,
  payload: Json,
): Promise<Json | undefined> {
  const acknowledgement = bridge.event(type, payload);
  await bridge.settled();
  return acknowledgement;
}

export async function settle(bridge: SlackProbe): Promise<void> {
  await bridge.drained();
  await bridge.flushAll();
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

export function slipButtons(web: FakeWeb): SlackButton[] {
  const slip = [...web.posts()]
    .reverse()
    .find((message) => message.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return checked(slip?.blocks?.[1]?.elements, listOf(isButton));
}

export interface SentSlip {
  text: string;
  buttons: { label: string; style: string | undefined; id: string }[];
}

export const slipsOf = (web: FakeWeb): SentSlip[] =>
  web.posts().flatMap((message) => {
    const buttons = message.blocks?.[1]?.elements ?? [];
    if (!buttons[0]?.action_id) return [];
    const sent = buttons.map(({ text, style, action_id = "" }) => ({
      label: text?.text ?? "",
      style,
      id: action_id,
    }));
    return [{ text: message.text, buttons: sent }];
  });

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

export interface GuestChannel {
  readonly project: Project;
  readonly bridge: SlackProbe;
  readonly web: FakeWeb;
}

export function guestChannel(answers: string[], options: SlackChannelOptions = {}): GuestChannel {
  const dir = temporaryFolder();
  const brain = new FakeBrain(
    ...answers.flatMap((answer, turn) => [
      result(`s-r${turn}`, "", ROUTE),
      result(`s-d${turn}`, answer),
    ]),
  );
  const project = repoProject(dir, brain);
  const { bridge, web } = slackBridge({ dir, project, allow: [OWNER_ID], ...options });
  bridge.startPumps();
  return { project, bridge, web };
}

export async function answered(bridge: SlackProbe, chat: string): Promise<void> {
  await bridge.outboxIfAny(chat)?.turn?.promise;
  await settle(bridge);
}
