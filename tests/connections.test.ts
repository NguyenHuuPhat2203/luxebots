import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { GatewayApi, RestApi } from "../src/integrations/discord.ts";
import type { WebApi } from "../src/integrations/slack_bot.ts";
import type { ChatBridge } from "../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { SlackChat } from "../src/server/chat_apps/slack_chat.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import type { Project } from "../src/server/project.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import type { Json } from "../src/std/values.ts";
import { personalApp, temporaryFolder, writeBotFile } from "./support/helpers.ts";

const OWNER = "42";

interface SentMessage {
  chat: string;
  text: string;
}

interface App {
  bridge: ChatBridge<string | number>;
  file: string;
  changed: () => number;
  say: (user: string, who: string, text: string, photo?: boolean) => Promise<void>;
  said: () => SentMessage[];
  chat: (user: string) => string;
}

function hubOf(directory: string, count: { calls: number }): Hub {
  const project = personalApp(directory, new FakeBrain()).project;
  return {
    currentProject: (): Project => project,
    projects: (): Project[] => [project],
    command: async (target: Project, text: string, chat: string): Promise<void> =>
      target.channels.notify(chat, `ran ${text}`),
    knownRepos: (): string[] => [project.repo],
    switchRepo: (): void => {},
    loggedIn: async (): Promise<boolean> => true,
    changed: (): void => {
      count.calls++;
    },
  };
}

function openTelegramApp(
  directory: string,
  saved: Json = { token: "t0k3n", name: "crewbot" },
): App {
  const home = path.join(directory, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "telegram", { allow: [], ...saved });
  const count = { calls: 0 };
  const calls: Json[] = [];
  const bot: BotApi = {
    call: async (method: string, params: Json = {}): Promise<unknown> => {
      if (method === "getMe") return { username: "crewbot" };
      if (method === "sendMessage") calls.push(params);
      return {};
    },
    download: async (): Promise<Uint8Array> => new Uint8Array(),
  };
  const telegram = new TelegramChat(home, hubOf(directory, count), { bot: (): BotApi => bot });
  return {
    bridge: telegram as ChatBridge<string | number>,
    file: path.join(home, "telegram.json"),
    changed: (): number => count.calls,
    say: async (user: string, who: string, text: string, photo: boolean = false): Promise<void> => {
      const [first, ...rest] = who.split(" ");
      await telegram.handle({
        message: {
          chat: { id: Number(user), type: "private" },
          from: { id: Number(user), first_name: first, last_name: rest.join(" ") || undefined },
          ...(text ? { text } : {}),
          ...(photo ? { photo: [{ file_id: "f" }] } : {}),
        },
      });
    },
    said: (): SentMessage[] =>
      calls.map((call: Json) => ({ chat: `telegram:${call.chat_id}`, text: String(call.text) })),
    chat: (user: string): string => `telegram:${user}`,
  };
}

function openDiscordApp(directory: string, saved: Json = { token: "t0k3n", name: "crewbot" }): App {
  const home = path.join(directory, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { allow: [], ...saved });
  const count = { calls: 0 };
  const calls: { channel: string; text: string }[] = [];
  const rest: RestApi = {
    call: async (
      method: string,
      route: string,
      { body = {} }: { body?: Json } = {},
    ): Promise<Json> => {
      if (route === "/users/@me") return { username: "crewbot" };
      if (route === "/applications/@me") return { id: "4242" };
      if (method === "POST" && route.endsWith("/messages")) {
        calls.push({ channel: route.split("/")[2], text: String(body.content) });
      }
      return { id: "m" };
    },
    download: async (): Promise<Uint8Array> => new Uint8Array(),
  };
  const discord = new DiscordChat(home, hubOf(directory, count), {
    rest: (): RestApi => rest,
    gateway: (): GatewayApi => ({ error: "", run: async (): Promise<void> => {} }),
  });
  return {
    bridge: discord as ChatBridge<string | number>,
    file: path.join(home, "discord.json"),
    changed: (): number => count.calls,
    say: async (user: string, who: string, text: string, photo: boolean = false): Promise<void> => {
      await discord.event("MESSAGE_CREATE", {
        id: "msg",
        channel_id: user,
        author: { id: user, global_name: who },
        content: text,
        ...(photo ? { attachments: [{ content_type: "image/png", url: "u" }] } : {}),
      });
    },
    said: (): SentMessage[] =>
      calls.map((call) => ({ chat: `discord:${call.channel}`, text: call.text })),
    chat: (user: string): string => `discord:${user}`,
  };
}

const APPS: [string, (directory: string, saved?: Json) => App][] = [
  ["telegram", openTelegramApp],
  ["discord", openDiscordApp],
];

test("test_a_stranger_becomes_one_request_that_is_cut_capped_kept_over_a_restart_and_ignored_or_asked_again", async () => {
  for (const [name, make] of APPS) {
    {
      const app = make(temporaryFolder());
      await app.say("999", "Ann Lee", "  let me in  ");
      await app.say("999", "Ann Lee", "again");
      assert.equal(app.said().length, 1, name);
      assert.ok(app.said()[0].text.startsWith("luxebots: I asked the owner of this bot"), name);
      const status = app.bridge.status();
      assert.equal(status.requests.length, 1, name);
      const { id, name: who, text, at: askedAt } = status.requests[0];
      assert.deepEqual(
        { id, name: who, text },
        { id: "999", name: "Ann Lee", text: "let me in" },
        name,
      );
      assert.ok(Math.abs(askedAt - Date.now() / 1000) < 5, name);
      const saved = JSON.parse(readFileSync(app.file, "utf-8"));
      assert.equal(saved.requests[0].chat, app.chat("999"), name);
      assert.ok(app.changed() >= 1, name);
      const said = await app.bridge.command("");
      assert.ok(
        said.includes("waiting: Ann Lee (999)") &&
          said.includes(`/${name} allow <id> or ignore <id>`),
        name,
      );
      const usage = await app.bridge.command("nonsense");
      assert.ok(usage.includes("ignore <user id>") && usage.includes("disconnect"), name);
    }
    {
      const app = make(temporaryFolder());
      await app.say("1", "A", "x".repeat(300));
      await app.say("2", "B", "", true);
      await app.say("3", "Nguyễn Văn Á", "xin chào, tôi cần giúp");
      const [long, photo, vietnamese] = app.bridge.status().requests;
      assert.equal(long.text.length, 200, name);
      assert.equal(photo.text, "(a photo)", name);
      assert.deepEqual(
        [vietnamese.name, vietnamese.text],
        ["Nguyễn Văn Á", "xin chào, tôi cần giúp"],
        name,
      );
    }
    {
      const app = make(temporaryFolder());
      for (let i = 1; i <= 22; i++) await app.say(String(100 + i), `P${i}`, "hi");
      const ids = app.bridge.status().requests.map((request) => request.id);
      assert.equal(ids.length, 20, name);
      assert.equal(ids[0], "103", name);
      assert.equal(ids[19], "122", name);
    }
    {
      const app = make(temporaryFolder());
      await app.say("999", "Ann Lee", "hi");
      assert.equal(app.said().length, 1, name);
      const said = await app.bridge.command("ignore 999");
      assert.ok(said.includes("Ann Lee"), name);
      assert.deepEqual(app.bridge.status().requests, [], name);
      await app.say("999", "Ann Lee", "hello?");
      assert.deepEqual(app.bridge.status().requests, [], name);
      assert.equal(app.said().length, 1, name);
      assert.ok((await app.bridge.command("ignore 5")).includes("no request"), name);
    }
    {
      const directory = temporaryFolder();
      const one = make(directory);
      await one.say("999", "Ann Lee", "hi");
      await one.say("888", "Bo Li", "hi");
      const file = (): Json => JSON.parse(readFileSync(one.file, "utf-8"));
      const two = make(directory, file());
      await two.say("999", "Ann Lee", "hi again");
      assert.equal(two.bridge.status().requests.length, 2, name);
      assert.equal(two.said().length, 0, name);
      await two.bridge.command("ignore 888");
      await two.say("888", "Bo Li", "hello?");
      assert.deepEqual(
        two.bridge.status().requests.map((request) => request.id),
        ["999"],
        name,
      );
      assert.equal(two.said().length, 0, name);
    }
    {
      const app = make(temporaryFolder());
      await app.say("999", "Ann Lee", "hi");
      await app.bridge.command("allow 999");
      await app.bridge.command("deny 999");
      const before = app.said().length;
      await app.say("999", "Ann Lee", "back");
      assert.equal(app.bridge.status().requests.length, 1, name);
      assert.equal(app.said().length, before + 1, name);
      assert.ok(app.said().at(-1)?.text.startsWith("luxebots: I asked the owner"), name);
    }
  }
});

test("test_allow_keeps_the_name_greets_the_chat_makes_an_owner_and_deny_forgets_the_name", async () => {
  for (const [name, make] of APPS) {
    {
      const app = make(temporaryFolder());
      await app.say("999", "Ann Lee", "hi");
      const before = app.changed();
      await app.bridge.command("allow 999");
      const status = app.bridge.status();
      assert.deepEqual(status.requests, [], name);
      assert.deepEqual(status.allow, [{ id: "999", name: "Ann Lee" }], name);
      assert.ok(app.changed() > before, name);
      const greeting = app.said().at(-1);
      assert.equal(greeting?.chat, app.chat("999"), name);
      assert.ok(greeting?.text.includes("Write what you need"), name);
      assert.ok(!greeting?.text.includes("Approve"), name);
      assert.ok(greeting?.text.includes("waits for the owner of this bot"), name);
      const saved = JSON.parse(readFileSync(app.file, "utf-8"));
      assert.deepEqual(saved.names, { 999: "Ann Lee" }, name);
      assert.deepEqual(saved.requests, [], name);

      await app.say("888", "Bo Li", "hi");
      await app.bridge.command("owner 888");
      const owned = app.bridge.status();
      assert.equal(owned.owner, "888", name);
      assert.deepEqual(owned.requests, [], name);
      assert.deepEqual(
        owned.allow.map((user) => user.id),
        ["999", "888"],
        name,
      );
      assert.equal(app.said().at(-1)?.chat, app.chat("888"), name);
      assert.ok(app.said().at(-1)?.text.includes("you're the owner of this bot"), name);
      assert.equal(String(JSON.parse(readFileSync(app.file, "utf-8")).owner), "888", name);

      await app.bridge.command("deny 999");
      assert.deepEqual(
        app.bridge.status().allow.map((user) => user.id),
        ["888"],
        name,
      );
      assert.deepEqual(JSON.parse(readFileSync(app.file, "utf-8")).names, { 888: "Bo Li" }, name);
    }
    {
      const app = make(temporaryFolder());
      await app.bridge.command("allow 7");
      assert.equal(app.said().length, 0, name);
      assert.deepEqual(app.bridge.status().allow, [{ id: "7", name: "" }], name);
      await app.bridge.command(`allow ${OWNER}`);
      assert.deepEqual(
        app.bridge.status().allow,
        [
          { id: "7", name: "" },
          { id: OWNER, name: "" },
        ],
        name,
      );
      await app.say(OWNER, "Owner Person", "/stop");
      assert.equal(app.bridge.status().allow[1].name, "Owner Person", name);
      await app.say(OWNER, "Renamed", "/stop");
      assert.equal(app.bridge.status().allow[1].name, "Owner Person", name);
    }
  }
});

test("test_disconnect_forgets_the_token_and_the_requests_keeps_the_users_and_the_status_never_holds_the_token", async () => {
  for (const [name, make] of APPS) {
    {
      const app = make(temporaryFolder());
      await app.say("999", "Ann Lee", "hi");
      await app.bridge.command("allow 999");
      await app.say("777", "Waiting", "hi");
      const said = await app.bridge.command("disconnect");
      assert.ok(said.endsWith("disconnected; its users stay for the next token"), name);
      const status = app.bridge.status();
      assert.equal(status.connected, false, name);
      assert.equal(status.on, false, name);
      assert.equal(status.name, "", name);
      assert.equal(status.link, "", name);
      assert.deepEqual(status.allow, [{ id: "999", name: "Ann Lee" }], name);
      assert.deepEqual(status.requests, [], name);
      const saved = JSON.parse(readFileSync(app.file, "utf-8"));
      assert.ok(!("token" in saved), name);
      assert.deepEqual(saved.requests, [], name);
      const store = Secrets.inHome(path.dirname(app.file));
      assert.equal(store.get(`${name}.token`), null, name);
      assert.deepEqual(saved.allow.map(String), ["999"], name);
      assert.ok((await app.bridge.command("")).includes("no bot yet"), name);
      await app.bridge.command("token 1:new");
      assert.equal(store.get(`${name}.token`), "1:new", name);
      assert.equal(app.bridge.status().connected, true, name);
      assert.equal(app.bridge.status().on, true, name);
      assert.equal(app.bridge.status().allow.length, 1, name);
    }
    {
      const app = make(temporaryFolder());
      const said = await app.bridge.command("token 777:secret-value");
      assert.ok(said.includes("under Connections") && said.includes(`/${name} allow <id>`), name);
      assert.ok(!said.includes("answers with your id") && !said.includes("VS Code"), name);
      await app.say("999", "Ann Lee", "hi");
      const out = JSON.stringify(app.bridge.status());
      assert.ok(
        !out.includes("secret-value") && !out.includes("t0k3n") && !out.includes("token"),
        name,
      );
      assert.deepEqual(
        Object.keys(app.bridge.status()).sort(),
        [
          "allow",
          "app",
          "connected",
          "error",
          "label",
          "link",
          "name",
          "on",
          "owner",
          "reports",
          "requests",
        ],
        name,
      );
      assert.ok(!JSON.stringify(app.bridge.status().requests).includes("chat"), name);
      await app.bridge.command("disconnect");
      const none = await app.bridge.command("");
      assert.ok(none.includes("Connections") && !none.includes("VS Code"), name);
    }
  }
});

test("test_the_link_comes_with_the_token_a_bad_token_changes_nothing_and_a_greeting_that_cannot_be_sent_is_recorded", async () => {
  const oldTelegram = openTelegramApp(temporaryFolder());
  assert.equal(oldTelegram.bridge.status().link, "https://t.me/crewbot");
  await oldTelegram.bridge.command("token 1:new");
  assert.equal(oldTelegram.bridge.status().link, "https://t.me/crewbot");

  const oldDiscord = openDiscordApp(temporaryFolder());
  assert.equal(oldDiscord.bridge.status().link, "");
  const said = await oldDiscord.bridge.command("token 1:new");
  const invite =
    "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920";
  assert.equal(oldDiscord.bridge.status().link, invite);
  assert.ok(said.includes(`Invite link: ${invite}`) && said.includes("send it a message"));
  assert.equal(JSON.parse(readFileSync(oldDiscord.file, "utf-8")).link, invite);

  {
    const directory = temporaryFolder();
    const home = path.join(directory, "home");
    mkdirSync(home, { recursive: true });
    const bot: BotApi = {
      call: async (): Promise<unknown> => {
        throw new SystemFailureError("Telegram answered 401 Unauthorized");
      },
      download: async (): Promise<Uint8Array> => new Uint8Array(),
    };
    const telegram = new TelegramChat(home, hubOf(directory, { calls: 0 }), {
      bot: (): BotApi => bot,
    });
    assert.ok((await telegram.command("token bad")).startsWith("token refused"));
    assert.equal(telegram.status().connected, false);
  }

  {
    const directory = temporaryFolder();
    const home = path.join(directory, "home");
    mkdirSync(home, { recursive: true });
    const bot: BotApi = {
      call: async (method: string): Promise<unknown> => {
        if (method === "sendMessage")
          throw new SystemFailureError("Telegram answered 403 Forbidden");
        return { username: "crewbot" };
      },
      download: async (): Promise<Uint8Array> => new Uint8Array(),
    };
    writeBotFile(home, "telegram", { token: "t", name: "crewbot" });
    const telegram = new TelegramChat(home, hubOf(directory, { calls: 0 }), {
      bot: (): BotApi => bot,
    });
    await telegram.handle({
      message: { chat: { id: 9, type: "private" }, from: { id: 9, first_name: "Ann" }, text: "hi" },
    });
    await telegram.command("allow 9");
    assert.deepEqual(telegram.status().allow, [{ id: "9", name: "Ann" }]);
    assert.ok(telegram.status().error.startsWith("send: "));
  }
});

test("test_slack_tokens_typed_in_the_other_order_connect_once", async () => {
  const directory: string = temporaryFolder();
  const home: string = path.join(directory, "home");
  mkdirSync(home, { recursive: true });
  const calls: string[] = [];
  const web: WebApi = {
    call: async (method: string): Promise<Json> => {
      calls.push(method);
      return { ok: true, user: "crewbot", bot_id: "B1" };
    },
    download: async (): Promise<Uint8Array> => new Uint8Array(),
    respond: async (): Promise<void> => {},
  };
  const slack = new SlackChat(home, hubOf(directory, { calls: 0 }), { web: (): WebApi => web });
  await slack.command("token xoxb-1-b xapp-1-a");
  await slack.adopted();
  assert.equal(calls.filter((method) => method === "auth.test").length, 1);
  assert.equal(slack.status().connected, true);
});

test("test_a_broken_bot_file_is_named_in_the_error", () => {
  const home: string = temporaryFolder();
  writeFileSync(path.join(home, "telegram.json"), "{ broken");
  assert.throws(
    (): TelegramChat => new TelegramChat(home, hubOf(temporaryFolder(), { calls: 0 }), {}),
    /telegram\.json/,
  );
});
