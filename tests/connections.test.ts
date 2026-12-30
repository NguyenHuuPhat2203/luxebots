import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { RestApi } from "../src/integrations/discord.ts";
import type { ChatBridge } from "../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { personalApp, tmpDir, writeBotFile } from "./support/helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: Bot API and Discord payloads are JSON, read by key
type Json = Record<string, any>;

const OWNER = "42";

/** One app under test: a bridge, a way to send as a user, and what the bot said, in order. */
interface App {
  bridge: ChatBridge<string | number>;
  file: string;
  changed: () => number;
  say: (user: string, who: string, text: string, photo?: boolean) => Promise<void>;
  said: () => { chat: string; text: string }[]; // every message the bot sent, with its chat
  chat: (user: string) => string;
}

function hubOf(dir: string, count: { n: number }): Hub {
  const p = personalApp(dir, new FakeBrain()).project;
  return {
    current: () => p,
    projects: () => [p],
    command: async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`),
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {
      count.n++;
    },
  };
}

function telegram(dir: string, saved: Json = { token: "t0k3n", name: "crewbot" }): App {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "telegram", { allow: [], ...saved });
  const count = { n: 0 };
  const calls: Json[] = [];
  const bot: BotApi = {
    call: async (method, _wait, params = {}) => {
      if (method === "getMe") return { username: "crewbot" };
      if (method === "sendMessage") calls.push(params);
      return {};
    },
    download: async () => new Uint8Array(),
  };
  const tg = new TelegramChat(home, hubOf(dir, count), { bot: () => bot });
  return {
    bridge: tg as ChatBridge<string | number>,
    file: path.join(home, "telegram.json"),
    changed: () => count.n,
    say: async (user, who, text, photo = false) => {
      const [first, ...rest] = who.split(" ");
      await tg.handle({
        message: {
          chat: { id: Number(user), type: "private" },
          from: { id: Number(user), first_name: first, last_name: rest.join(" ") || undefined },
          ...(text ? { text } : {}),
          ...(photo ? { photo: [{ file_id: "f" }] } : {}),
        },
      });
    },
    said: () => calls.map((c) => ({ chat: `telegram:${c.chat_id}`, text: String(c.text) })),
    chat: (user) => `telegram:${user}`,
  };
}

function discord(dir: string, saved: Json = { token: "t0k3n", name: "crewbot" }): App {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { allow: [], ...saved });
  const count = { n: 0 };
  const calls: { channel: string; text: string }[] = [];
  const rest: RestApi = {
    call: async (method, p, body: Json = {}) => {
      if (p === "/users/@me") return { username: "crewbot" };
      if (p === "/applications/@me") return { id: "4242" };
      if (method === "POST" && p.endsWith("/messages")) {
        calls.push({ channel: p.split("/")[2], text: String(body.content) });
      }
      return { id: "m" };
    },
    download: async () => new Uint8Array(),
  };
  const dc = new DiscordChat(home, hubOf(dir, count), {
    rest: () => rest,
    gateway: () => ({ error: "", run: async () => {} }),
  });
  return {
    bridge: dc as ChatBridge<string | number>,
    file: path.join(home, "discord.json"),
    changed: () => count.n,
    say: async (user, who, text, photo = false) => {
      await dc.event("MESSAGE_CREATE", {
        id: "msg",
        channel_id: user,
        author: { id: user, global_name: who },
        content: text,
        ...(photo ? { attachments: [{ content_type: "image/png", url: "u" }] } : {}),
      });
    },
    said: () => calls.map((c) => ({ chat: `discord:${c.channel}`, text: c.text })),
    chat: (user) => `discord:${user}`,
  };
}

const APPS: [string, (dir: string, saved?: Json) => App][] = [
  ["telegram", telegram],
  ["discord", discord],
];

test("test_a_stranger_becomes_one_request_that_is_cut_capped_kept_over_a_restart_and_ignored_or_asked_again", async () => {
  for (const [name, make] of APPS) {
    {
      // one request and one answer
      const app = make(tmpDir());
      await app.say("999", "Ann Lee", "  let me in  ");
      await app.say("999", "Ann Lee", "again");
      assert.equal(app.said().length, 1, name);
      assert.ok(app.said()[0].text.startsWith("luxebots: I asked the owner of this bot"), name);
      const s = app.bridge.status();
      assert.equal(s.requests.length, 1, name);
      const { id, name: who, text, at } = s.requests[0];
      assert.deepEqual(
        { id, name: who, text },
        { id: "999", name: "Ann Lee", text: "let me in" },
        name,
      );
      assert.ok(Math.abs(at - Date.now() / 1000) < 5, name);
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
      // a request text is cut, and a photo has a stand-in; Vietnamese text and names pass whole
      const app = make(tmpDir());
      await app.say("1", "A", "x".repeat(300));
      await app.say("2", "B", "", true);
      await app.say("3", "Nguyễn Văn Á", "xin chào, tôi cần giúp");
      const [a, b, c] = app.bridge.status().requests;
      assert.equal(a.text.length, 200, name);
      assert.equal(b.text, "(a photo)", name);
      assert.deepEqual([c.name, c.text], ["Nguyễn Văn Á", "xin chào, tôi cần giúp"], name);
    }
    {
      // only twenty requests are kept, the oldest goes
      const app = make(tmpDir());
      for (let i = 1; i <= 22; i++) await app.say(String(100 + i), `P${i}`, "hi");
      const ids = app.bridge.status().requests.map((r) => r.id);
      assert.equal(ids.length, 20, name);
      assert.equal(ids[0], "103", name);
      assert.equal(ids[19], "122", name);
    }
    {
      // ignore drops the request, says nothing, and it is not made again
      const app = make(tmpDir());
      await app.say("999", "Ann Lee", "hi");
      assert.equal(app.said().length, 1, name);
      const said = await app.bridge.command("ignore 999");
      assert.ok(said.includes("Ann Lee"), name);
      assert.deepEqual(app.bridge.status().requests, [], name);
      await app.say("999", "Ann Lee", "hello?");
      assert.deepEqual(app.bridge.status().requests, [], name);
      assert.equal(app.said().length, 1, name); // silent
      assert.ok((await app.bridge.command("ignore 5")).includes("no request"), name);
    }
    {
      // a waiting request survives a restart without a second one; an ignored one is not made again
      const dir = tmpDir();
      const one = make(dir);
      await one.say("999", "Ann Lee", "hi");
      await one.say("888", "Bo Li", "hi");
      const file = () => JSON.parse(readFileSync(one.file, "utf-8"));
      const two = make(dir, file());
      await two.say("999", "Ann Lee", "hi again");
      assert.equal(two.bridge.status().requests.length, 2, name);
      assert.equal(two.said().length, 0, name);
      await two.bridge.command("ignore 888");
      await two.say("888", "Bo Li", "hello?");
      assert.deepEqual(
        two.bridge.status().requests.map((r) => r.id),
        ["999"],
        name,
      );
      assert.equal(two.said().length, 0, name);
    }
    {
      // a removed user who writes again is a new request
      const app = make(tmpDir());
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
      // allow keeps the name, drops the request, greets the chat without promising gates; the owner is greeted as such
      const app = make(tmpDir());
      await app.say("999", "Ann Lee", "hi");
      const before = app.changed();
      await app.bridge.command("allow 999");
      const s = app.bridge.status();
      assert.deepEqual(s.requests, [], name);
      assert.deepEqual(s.allow, [{ id: "999", name: "Ann Lee" }], name); // an id as a string, whatever the app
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
        owned.allow.map((u) => u.id),
        ["999", "888"],
        name,
      );
      assert.equal(app.said().at(-1)?.chat, app.chat("888"), name);
      assert.ok(app.said().at(-1)?.text.includes("you're the owner of this bot"), name);
      assert.equal(String(JSON.parse(readFileSync(app.file, "utf-8")).owner), "888", name);

      // deny forgets the name too
      await app.bridge.command("deny 999");
      assert.deepEqual(
        app.bridge.status().allow.map((u) => u.id),
        ["888"],
        name,
      );
      assert.deepEqual(JSON.parse(readFileSync(app.file, "utf-8")).names, { 888: "Bo Li" }, name);
    }
    {
      // allow by hand greets nobody; an allowed user without a name gets it written down once
      const app = make(tmpDir());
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
      await app.say(OWNER, "Renamed", "/stop"); // a name already known stays
      assert.equal(app.bridge.status().allow[1].name, "Owner Person", name);
    }
  }
});

test("test_disconnect_forgets_the_token_and_the_requests_keeps_the_users_and_the_status_never_holds_the_token", async () => {
  for (const [name, make] of APPS) {
    {
      // disconnect forgets the token and the waiting requests, keeps the users; a new token brings the bot back
      const app = make(tmpDir());
      await app.say("999", "Ann Lee", "hi");
      await app.bridge.command("allow 999");
      await app.say("777", "Waiting", "hi");
      const said = await app.bridge.command("disconnect");
      assert.ok(said.endsWith("disconnected; its users stay for the next token"), name);
      const s = app.bridge.status();
      assert.equal(s.connected, false, name);
      assert.equal(s.on, false, name);
      assert.equal(s.name, "", name);
      assert.equal(s.link, "", name);
      assert.deepEqual(s.allow, [{ id: "999", name: "Ann Lee" }], name);
      assert.deepEqual(s.requests, [], name);
      const saved = JSON.parse(readFileSync(app.file, "utf-8"));
      assert.ok(!("token" in saved), name); // never in the bot's file
      assert.deepEqual(saved.requests, [], name);
      const store = Secrets.in(path.dirname(app.file));
      assert.equal(store.get(`${name}.token`), null, name); // dropped from the store
      assert.deepEqual(saved.allow.map(String), ["999"], name);
      assert.ok((await app.bridge.command("")).includes("no bot yet"), name);
      // a new token brings the bot back for the same users
      await app.bridge.command("token 1:new");
      assert.equal(store.get(`${name}.token`), "1:new", name);
      assert.equal(app.bridge.status().connected, true, name);
      assert.equal(app.bridge.status().on, true, name);
      assert.equal(app.bridge.status().allow.length, 1, name);
    }
    {
      // the token reply says what happens now; the status never holds the token
      const app = make(tmpDir());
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
  // telegram: an old config (name, no link) gets its link
  const tgApp = telegram(tmpDir());
  assert.equal(tgApp.bridge.status().link, "https://t.me/crewbot");
  await tgApp.bridge.command("token 1:new");
  assert.equal(tgApp.bridge.status().link, "https://t.me/crewbot");

  // discord: the link is the invite
  const dcApp = discord(tmpDir());
  assert.equal(dcApp.bridge.status().link, ""); // old config
  const said = await dcApp.bridge.command("token 1:new");
  const invite =
    "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920";
  assert.equal(dcApp.bridge.status().link, invite);
  assert.ok(said.includes(`Invite link: ${invite}`) && said.includes("send it a message"));
  assert.equal(JSON.parse(readFileSync(dcApp.file, "utf-8")).link, invite);

  // a bad token leaves the bot as it was
  {
    const dir = tmpDir();
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const bot: BotApi = {
      call: async () => {
        throw new OperatingSystemError("Telegram answered 401 Unauthorized");
      },
      download: async () => new Uint8Array(),
    };
    const tg = new TelegramChat(home, hubOf(dir, { n: 0 }), { bot: () => bot });
    assert.ok((await tg.command("token bad")).startsWith("token refused"));
    assert.equal(tg.status().connected, false);
  }

  // a greeting that cannot be sent is recorded, not thrown
  {
    const dir = tmpDir();
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const bot: BotApi = {
      call: async (method) => {
        if (method === "sendMessage")
          throw new OperatingSystemError("Telegram answered 403 Forbidden");
        return { username: "crewbot" };
      },
      download: async () => new Uint8Array(),
    };
    writeBotFile(home, "telegram", { token: "t", name: "crewbot" });
    const tg = new TelegramChat(home, hubOf(dir, { n: 0 }), { bot: () => bot });
    await tg.handle({
      message: { chat: { id: 9, type: "private" }, from: { id: 9, first_name: "Ann" }, text: "hi" },
    });
    await tg.command("allow 9");
    assert.deepEqual(tg.status().allow, [{ id: "9", name: "Ann" }]);
    assert.ok(tg.status().error.startsWith("send: "));
  }
});
