import { mkdirSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import type { FakeBrain } from "../../src/brains/brain.ts";
import { newBrainResult } from "../../src/core/domain.ts";
import type { GatewayApi, RestApi } from "../../src/integrations/discord.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import type { Project } from "../../src/server/project.ts";
import { type Handle, sleep, spawn } from "../../src/std/aio.ts";
import { OperatingSystemError } from "../../src/std/compat.ts";
import { personalApp, writeBotFile } from "./helpers.ts";
import { DiscordProbe } from "./probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Discord payloads are JSON, read by key
export type Json = Record<string, any>;

export const ME = "1234567890123456789"; // a snowflake: beyond a JS safe integer
export const BOT = "4040"; // the bot's own user id
export const CHANNEL = "555";
export const CHAT = `discord:${CHANNEL}`;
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

/** Discord's REST in memory: every call recorded; `GET /users/@me` refuses the token "bad". */
export class FakeRest implements RestApi {
  calls: [string, string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = []; // what each download was allowed to read
  token = "";
  n = 0;
  dmId = "dm9"; // the channel `POST /users/@me/channels` opens
  threadId = "777"; // the thread a question opens
  threads = new Map<string, { owner_id: string; parent_id: string }>(); // threads Discord knows of
  noApp = false; // `GET /applications/@me` fails
  failPosts = false; // every message call fails
  failChannel = false; // every `GET /channels/<id>` fails

  /** A client for `token`: a new object over the same record, as `new Rest(token)` is. */
  make = (token: string): FakeRest => {
    this.token = token;
    return Object.create(this);
  };

  async call(method: string, path: string, body: Json = {}): Promise<Json> {
    if (this.failPosts && path.includes("/messages")) {
      throw new OperatingSystemError("Discord answered 500 down");
    }
    if (path === "/users/@me" && this.token === "bad") {
      throw new OperatingSystemError("Discord answered 401 401: Unauthorized");
    }
    this.calls.push([method, path, body]);
    if (this.failChannel && method === "GET" && path.startsWith("/channels/")) {
      throw new OperatingSystemError("Discord answered 403 Missing Access");
    }
    if (path === "/users/@me") return { id: BOT, username: "crewbot" };
    if (method === "GET" && path.startsWith("/channels/")) {
      const id = path.split("/")[2];
      const t = this.threads.get(id);
      return t ? { id, type: 11, ...t } : { id, type: 0 };
    }
    if (path.endsWith("/threads")) return { id: this.threadId };
    if (path === "/users/@me/channels") return { id: this.dmId };
    if (path === "/applications/@me") {
      if (this.noApp) throw new OperatingSystemError("Discord answered 403 Forbidden");
      return { id: "4242" };
    }
    return { id: `m${++this.n}` };
  }

  async download(url: string, _signal?: AbortSignal, limit?: number): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  /** The calls to `method path-prefix`, bodies only. */
  to(method: string, prefix: string): Json[] {
    return this.calls.filter(([m, p]) => m === method && p.startsWith(prefix)).map(([, , b]) => b);
  }

  posts(): Json[] {
    return this.calls
      .filter(([m, p]) => m === "POST" && p.includes("/messages") && !p.endsWith("/threads"))
      .map(([, , b]) => b);
  }

  /** The `type` of every interaction callback, in order. */
  answers(): Json[] {
    return this.calls.filter(([, p]) => p.includes("/callback")).map(([, , b]) => b);
  }
}

/** A Gateway session as the fake drives it: its `error` can be set, as the real one sets its own. */
export interface FakeSession extends GatewayApi {
  error: string;
}

/** A Gateway that opens nothing: `feed` plays events as Discord would, `run` ends on abort. */
export class FakeGateway {
  made = 0;
  closed = 0;
  feed: ((type: string, data: Json) => Promise<void>) | null = null;
  last: FakeSession | null = null; // the session made last
  failWith = "";
  once = false; // only the next session fails
  intents: number[] = []; // each session's

  make = (
    _token: string,
    onEvent: (type: string, data: Json) => Promise<void>,
    intents: number,
  ): FakeSession => {
    this.made++;
    this.feed = onEvent;
    this.intents.push(intents);
    const g: FakeSession = {
      error: "",
      run: async (signal) => {
        if (this.failWith) {
          g.error = this.failWith;
          if (this.once) this.failWith = "";
          return;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve());
        await promise;
        this.closed++;
      },
    };
    this.last = g;
    return g;
  };
}

export function bridge(
  dir: string,
  p: Project,
  allow: string[],
  clock?: () => number,
  owner: string | null = allow.includes(ME) ? ME : null,
): [DiscordProbe, FakeRest, FakeGateway] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { token: "t0k3n", allow, owner });
  const rest = new FakeRest();
  const gateway = new FakeGateway();
  return [
    new DiscordProbe(home, hubOf(p), { rest: rest.make, gateway: gateway.make, clock }),
    rest,
    gateway,
  ];
}

export const hubOf = (p: Project): Hub => ({
  current: () => p,
  projects: () => [p],
  command: async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`),
  known: () => [p.repo],
  switch: () => {},
  loggedIn: async () => true,
  changed: () => {},
});

/** The same bot after a restart: a new bridge over the files the old one left in `dir`. */
export function restarted(dir: string, p: Project): [DiscordProbe, FakeRest] {
  const rest = new FakeRest();
  const bridge = new DiscordProbe(path.join(dir, "home"), hubOf(p), {
    rest: rest.make,
    gateway: new FakeGateway().make,
  });
  return [bridge, rest];
}

export const dm = (user: string, content: string, extra: Json = {}): Json => ({
  id: "msg",
  channel_id: CHANNEL,
  author: { id: user },
  content,
  ...extra,
});

/** Let the followers take what was pushed, then send it. */
export async function settle(dc: DiscordProbe): Promise<void> {
  await sleep(50);
  await dc.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

/** A message in a server channel, by `user`. */
export const said = (channel: string, user: string, content: string, extra: Json = {}): Json => ({
  id: `q-${content.length}`,
  channel_id: channel,
  guild_id: "g1",
  author: { id: user, username: `u${user}` },
  content,
  ...extra,
});

/** The buttons of the slips posted so far: each slip's text and its buttons (label, style, id). */
export const slipsOf = (rest: FakeRest) =>
  rest
    .posts()
    .filter((m) => m.components?.[0]?.components?.[0]?.custom_id)
    .map((m) => ({
      text: m.content as string,
      buttons: m.components[0].components.map((b: Json) => ({
        label: b.label as string,
        style: b.style as number,
        id: b.custom_id as string,
      })),
    }));

export const clicking = (custom_id: string): Json => ({
  id: "i1",
  token: "tok",
  type: 3,
  channel_id: CHANNEL,
  user: { id: ME },
  message: { id: "7", content: "slip" },
  data: { custom_id },
});

export const posted = (rest: FakeRest): string =>
  rest
    .posts()
    .map((m) => m.content as string)
    .join("\n");

export const MEMBER = "999000";
export const OWNER_ONLY = "only the owner of this bot answers this, in the web UI";
export const text = (rest: FakeRest): string =>
  rest
    .posts()
    .map((m) => m.content as string)
    .join("\n");

/** `say` of the lobby answered with `turns`, one for each call; the seats it was asked with. */
export function lending(
  p: Project,
  turns: Handle<void>[],
): { seats: unknown[]; asked: () => number } {
  const seats: unknown[] = [];
  mock.method(p.lobby, "say", (_text: string, opts?: { seat?: string }) => {
    seats.push(opts?.seat ?? null);
    return turns.shift() ?? spawn(async () => {});
  });
  return { seats, asked: () => seats.length };
}

export const mentioned = (channel: string, user: string): Json =>
  said(channel, user, `<@${BOT}> a question`, { mentions: [{ id: BOT }] });

export const png = (url: string, size?: number): Json => ({ url, content_type: "image/png", size });
