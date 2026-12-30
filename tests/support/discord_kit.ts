import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import type { FakeBrain } from "../../src/brains/brain.ts";
import type { GatewayApi, RestApi } from "../../src/integrations/discord.ts";
import type { Project } from "../../src/server/project.ts";
import { sleep, startTask, type TaskHandle } from "../../src/std/aio.ts";
import { SystemFailureError } from "../../src/std/compat.ts";
import { fakeHub, type Json, personalApp, whenAborted, writeBotFile } from "./helpers.ts";
import { DiscordProbe } from "./probes.ts";

export type { Json } from "./helpers.ts";
export { PLAN, ROUTE, result, SPEC } from "./scripts.ts";

const OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER: string = "1234567890123456789";

export { OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER as ME };
export const BOT: string = "4040";
export const CHANNEL: string = "555";
export const CHAT: string = `discord:${CHANNEL}`;
export const MEMBER: string = "999000";

const FOLLOWERS_TAKE_MS: number = 50;
const THREAD_CHANNEL_TYPE: number = 11;
const TEXT_CHANNEL_TYPE: number = 0;
const CALLS_TO = "to";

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

  [CALLS_TO](method: string, prefix: string): Json[] {
    return this.calls
      .filter(([name, path]) => name === method && path.startsWith(prefix))
      .map(([, , body]) => body);
  }

  posts(): Json[] {
    return this.calls
      .filter(
        ([method, path]) =>
          method === "POST" && path.includes("/messages") && !path.endsWith("/threads"),
      )
      .map(([, , body]) => body);
  }

  answers(): Json[] {
    return this.calls.filter(([, path]) => path.includes("/callback")).map(([, , body]) => body);
  }
}

export interface FakeSession extends GatewayApi {
  error: string;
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
    const session: FakeSession = {
      error: "",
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

export function bridge(
  dir: string,
  project: Project,
  allow: string[],
  clock?: () => number,
  owner: string | null = allow.includes(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER)
    ? OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER
    : null,
): [DiscordProbe, FakeRest, FakeGateway] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { token: "t0k3n", allow, owner });
  const rest = new FakeRest();
  const gateway = new FakeGateway();
  const transports = { rest: rest.make, gateway: gateway.make, clock };
  return [new DiscordProbe(home, fakeHub(project), transports), rest, gateway];
}

export function restarted(dir: string, project: Project): [DiscordProbe, FakeRest] {
  const rest = new FakeRest();
  const restartedBridge = new DiscordProbe(path.join(dir, "home"), fakeHub(project), {
    rest: rest.make,
    gateway: new FakeGateway().make,
  });
  return [restartedBridge, rest];
}

const directMessage = (user: string, content: string, extra: Json = {}): Json => ({
  id: "msg",
  channel_id: CHANNEL,
  author: { id: user },
  content,
  ...extra,
});

export { directMessage as dm };

export async function settle(discordBridge: DiscordProbe): Promise<void> {
  await sleep(FOLLOWERS_TAKE_MS);
  await discordBridge.flushAll();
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

export const slipsOf = (rest: FakeRest): SentSlip[] =>
  rest
    .posts()
    .filter((message) => message.components?.[0]?.components?.[0]?.custom_id)
    .map((message) => ({
      text: message.content as string,
      buttons: message.components[0].components.map((button: Json) => ({
        label: button.label as string,
        style: button.style as number,
        id: button.custom_id as string,
      })),
    }));

export const clicking = (custom_id: string): Json => ({
  id: "i1",
  token: "tok",
  type: 3,
  channel_id: CHANNEL,
  user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
  message: { id: "7", content: "slip" },
  data: { custom_id },
});

const sentText = (rest: FakeRest): string =>
  rest
    .posts()
    .map((message) => message.content as string)
    .join("\n");

export { sentText as text };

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
