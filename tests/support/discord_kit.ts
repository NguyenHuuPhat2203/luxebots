import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import type { FakeBrain } from "../../src/brains/brain.ts";
import type { GatewayApi, RestApi } from "../../src/integrations/discord.ts";
import type { BridgeTiming } from "../../src/server/chat_apps/chat_bridge.ts";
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
  whenAborted,
  writeBotFile,
} from "./helpers.ts";
import { DiscordProbe } from "./probes.ts";

export interface DiscordComponent {
  readonly type?: number;
  readonly custom_id?: string;
  readonly label?: string;
  readonly style?: number;
  readonly value?: string;
  readonly components?: DiscordComponent[];
}

export interface DiscordButton extends DiscordComponent {
  readonly custom_id: string;
}

export interface DiscordBody {
  readonly content?: string;
  readonly components?: DiscordComponent[];
  readonly allowed_mentions?: unknown;
  readonly type?: number;
  readonly data?: DiscordData;
  readonly recipient_id?: string;
}

export interface DiscordData {
  readonly content?: string;
  readonly flags?: number;
  readonly custom_id?: string;
  readonly title?: string;
  readonly components?: DiscordComponent[];
}

export interface DiscordMessage extends DiscordBody {
  readonly content: string;
}

export interface DiscordAnswer extends DiscordBody {
  readonly type: number;
}

const isComponent: (value: unknown) => value is DiscordComponent = shapeOf<DiscordComponent>({
  type: optional(isNumber),
  custom_id: optional(isText),
  label: optional(isText),
  style: optional(isNumber),
  value: optional(isText),
  components: optional((value: unknown): value is DiscordComponent[] => listOf(isComponent)(value)),
});

const isButton = (value: unknown): value is DiscordButton =>
  isComponent(value) && value.custom_id !== undefined;

const isData = shapeOf<DiscordData>({
  content: optional(isText),
  flags: optional(isNumber),
  custom_id: optional(isText),
  title: optional(isText),
  components: optional(listOf(isComponent)),
});

const bodyFields: { [K in keyof DiscordBody]-?: Guard<DiscordBody[K]> } = {
  content: optional(isText),
  components: optional(listOf(isComponent)),
  allowed_mentions: isAnything,
  type: optional(isNumber),
  data: optional(isData),
  recipient_id: optional(isText),
};
const isBody = shapeOf<DiscordBody>(bodyFields);
const isMessage = shapeOf<DiscordMessage>({ ...bodyFields, content: isText });
const isAnswer = shapeOf<DiscordAnswer>({ ...bodyFields, type: isNumber });

export const OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER: string = "1234567890123456789";

export const BOT: string = "4040";
export const CHANNEL: string = "555";
export const CHAT: string = `discord:${CHANNEL}`;
export const MEMBER: string = "999000";

const THREAD_CHANNEL_TYPE: number = 11;
const TEXT_CHANNEL_TYPE: number = 0;

export class FakeRest implements RestApi {
  calls: [string, string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = [];
  token: string = "";
  postedCount: number = 0;
  dmId: string = "dm9";
  threadId: string = "777";
  threads: Map<string, { owner_id: string; parent_id: string }> = new Map();
  noApp: boolean = false;
  failPosts: boolean = false;
  failChannel: boolean = false;

  make = (token: string): FakeRest => {
    const client: FakeRest = Object.create(this);
    client.token = token;
    return client;
  };

  async call(method: string, path: string, { body = {} }: { body?: Json } = {}): Promise<Json> {
    if (this.failPosts && path.includes("/messages")) {
      throw new SystemFailureError("Discord answered 500 down");
    }
    if (path === "/users/@me" && this.token === "bad") {
      throw new SystemFailureError("Discord answered 401 401: Unauthorized");
    }
    this.calls.push([method, path, body]);
    if (method === "GET" && path.startsWith("/channels/")) return this.channel(path);
    return this.answer(path);
  }

  private channel(path: string): Json {
    if (this.failChannel) throw new SystemFailureError("Discord answered 403 Missing Access");
    const id = path.split("/")[2];
    const thread = this.threads.get(id);
    return thread ? { id, type: THREAD_CHANNEL_TYPE, ...thread } : { id, type: TEXT_CHANNEL_TYPE };
  }

  private answer(path: string): Json {
    if (path === "/users/@me") return { id: BOT, username: "crewbot" };
    if (path.endsWith("/threads")) return { id: this.threadId };
    if (path === "/users/@me/channels") return { id: this.dmId };
    if (path === "/applications/@me") {
      if (this.noApp) {
        throw new SystemFailureError("Discord answered 403 Forbidden");
      }
      return { id: "4242" };
    }
    return { id: `m${++this.postedCount}` };
  }

  async download(url: string, { limit }: { limit?: number } = {}): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  callsTo(method: string, prefix: string): DiscordBody[] {
    return this.calls
      .filter(([name, path]) => name === method && path.startsWith(prefix))
      .map(([, , body]) => checked(body, isBody));
  }

  posts(): DiscordMessage[] {
    return this.calls
      .filter(
        ([method, path]) =>
          method === "POST" && path.includes("/messages") && !path.endsWith("/threads"),
      )
      .map(([, , body]) => checked(body, isMessage));
  }

  answers(): DiscordAnswer[] {
    return this.calls
      .filter(([, path]) => path.includes("/callback"))
      .map(([, , body]) => checked(body, isAnswer));
  }
}

export interface FakeSession extends GatewayApi {
  error: string;
  errorReads: number;
}

export class FakeGateway {
  made: number = 0;
  closed: number = 0;
  feed: ((type: string, data: Json) => Promise<void>) | null = null;
  last: FakeSession | null = null;
  failWith: string = "";
  once: boolean = false;
  intents: number[] = [];

  make = (
    _token: string,
    onEvent: (type: string, data: Json) => Promise<void>,
    intents: number,
  ): FakeSession => {
    this.made++;
    this.feed = onEvent;
    this.intents.push(intents);
    let error = "";
    const session: FakeSession = {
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
          if (this.once) this.failWith = "";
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

export interface DiscordBridgeOptions extends BridgeTiming {
  readonly dir: string;
  readonly project: Project;
  readonly allow: string[];
  readonly clock?: () => number;
  readonly owner?: string | null;
}

export interface DiscordRig {
  readonly bridge: DiscordProbe;
  readonly rest: FakeRest;
  readonly gateway: FakeGateway;
}

function ownerAmong(allow: string[]): string | null {
  return allow.includes(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER)
    ? OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER
    : null;
}

export function discordBridge({
  dir,
  project,
  allow,
  owner = ownerAmong(allow),
  ...dependencies
}: DiscordBridgeOptions): DiscordRig {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { token: "t0k3n", allow, owner });
  const rest = new FakeRest();
  const gateway = new FakeGateway();
  const transports = { rest: rest.make, gateway: gateway.make, ...dependencies };
  return { bridge: new DiscordProbe(home, fakeHub(project), transports), rest, gateway };
}

export function restarted(dir: string, project: Project): Pick<DiscordRig, "bridge" | "rest"> {
  const rest = new FakeRest();
  const bridge = new DiscordProbe(path.join(dir, "home"), fakeHub(project), {
    rest: rest.make,
    gateway: new FakeGateway().make,
  });
  return { bridge, rest };
}

export async function watched(session: FakeSession | null): Promise<void> {
  if (session === null) throw new Error("no gateway session was opened");
  const before = session.errorReads;
  await eventually("the watch looked at the session twice", () => session.errorReads >= before + 2);
}

export const directMessage = (user: string, content: string, extra: Json = {}): Json => ({
  id: "msg",
  channel_id: CHANNEL,
  author: { id: user },
  content,
  ...extra,
});

export async function settle(bridge: DiscordProbe): Promise<void> {
  await bridge.drained();
  await bridge.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

export const said = (channel: string, user: string, content: string, extra: Json = {}): Json => ({
  id: `q-${content.length}`,
  channel_id: channel,
  guild_id: "g1",
  author: { id: user, username: `u${user}` },
  content,
  ...extra,
});

export interface SentSlip {
  text: string;
  buttons: { label: string; style: number; id: string }[];
}

export function slipButtons(rest: FakeRest): DiscordButton[] {
  const slip = [...rest.posts()]
    .reverse()
    .find((message) => message.components?.[0]?.components?.[0]?.custom_id?.startsWith("a"));
  return checked(slip?.components?.[0]?.components, listOf(isButton));
}

export const slipsOf = (rest: FakeRest): SentSlip[] =>
  rest.posts().flatMap((message) => {
    const buttons = message.components?.[0]?.components ?? [];
    if (!buttons[0]?.custom_id) return [];
    const sent = buttons.map(({ label = "", style = 0, custom_id = "" }) => ({
      label,
      style,
      id: custom_id,
    }));
    return [{ text: message.content, buttons: sent }];
  });

export const clicking = (custom_id: string): Json => ({
  id: "i1",
  token: "tok",
  type: 3,
  channel_id: CHANNEL,
  user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
  message: { id: "7", content: "slip" },
  data: { custom_id },
});

export const sentText = (rest: FakeRest): string =>
  rest
    .posts()
    .map((message) => message.content)
    .join("\n");

export interface LentTurns {
  seats: unknown[];
  asked: () => number;
}

export function lending(project: Project, turns: TaskHandle<void>[]): LentTurns {
  const seats: unknown[] = [];
  mock.method(project.lobby, "say", (_text: string, options?: { seat?: string }) => {
    seats.push(options?.seat ?? null);
    return turns.shift() ?? startTask(async () => {});
  });
  return { seats, asked: () => seats.length };
}

export const mentioned = (channel: string, user: string): Json =>
  said(channel, user, `<@${BOT}> a question`, { mentions: [{ id: BOT }] });

export const png = (url: string, size?: number): Json => ({ url, content_type: "image/png", size });
