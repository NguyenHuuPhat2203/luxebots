import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { RestApi } from "../src/integrations/discord.ts";
import { OSError } from "../src/std/compat.ts";
import type { ChatBridge } from "../src/ui/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../src/ui/chat_apps/discord_chat.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../src/ui/chat_apps/telegram_chat.ts";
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

for (const [name, make] of APPS) {
  test(`test_${name}_a_stranger_becomes_one_request_and_gets_one_answer`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "  let me in  ");
    await app.say("999", "Ann Lee", "again");
    assert.equal(app.said().length, 1);
    assert.ok(app.said()[0].text.startsWith("luxebots: I asked the owner of this bot"));
    const s = app.bridge.status();
    assert.equal(s.requests.length, 1);
    const { id, name: who, text, at } = s.requests[0];
    assert.deepEqual({ id, name: who, text }, { id: "999", name: "Ann Lee", text: "let me in" });
    assert.ok(Math.abs(at - Date.now() / 1000) < 5);
    const saved = JSON.parse(readFileSync(app.file, "utf-8"));
    assert.equal(saved.requests[0].chat, app.chat("999"));
    assert.ok(app.changed() >= 1);
    const said = await app.bridge.command("");
    assert.ok(
      said.includes("waiting: Ann Lee (999)") &&
        said.includes(`/${name} allow <id> or ignore <id>`),
    );
  });

  test(`test_${name}_a_request_text_is_cut_and_a_photo_has_a_stand_in`, async () => {
    const app = make(tmpDir());
    await app.say("1", "A", "x".repeat(300));
    await app.say("2", "B", "", true);
    const [a, b] = app.bridge.status().requests;
    assert.equal(a.text.length, 200);
    assert.equal(b.text, "(a photo)");
  });

  test(`test_${name}_only_twenty_requests_are_kept_the_oldest_goes`, async () => {
    const app = make(tmpDir());
    for (let i = 1; i <= 22; i++) await app.say(String(100 + i), `P${i}`, "hi");
    const ids = app.bridge.status().requests.map((r) => r.id);
    assert.equal(ids.length, 20);
    assert.equal(ids[0], "103");
    assert.equal(ids[19], "122");
  });

  test(`test_${name}_allow_keeps_the_name_drops_the_request_and_greets_the_chat`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    const before = app.changed();
    await app.bridge.command("allow 999");
    const s = app.bridge.status();
    assert.deepEqual(s.requests, []);
    assert.deepEqual(s.allow, [{ id: "999", name: "Ann Lee" }]); // an id as a string, whatever the app
    assert.ok(app.changed() > before);
    const greeting = app.said().at(-1);
    assert.equal(greeting?.chat, app.chat("999"));
    assert.ok(greeting?.text.includes("Write what you need"));
    const saved = JSON.parse(readFileSync(app.file, "utf-8"));
    assert.deepEqual(saved.names, { 999: "Ann Lee" });
    assert.deepEqual(saved.requests, []);
  });

  test(`test_${name}_allow_greets_without_promising_gates_and_owner_greets_the_owner`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    await app.bridge.command("allow 999");
    assert.ok(!app.said().at(-1)?.text.includes("Approve"));
    assert.ok(app.said().at(-1)?.text.includes("waits for the owner of this bot"));

    await app.say("888", "Bo Li", "hi");
    await app.bridge.command("owner 888");
    const s = app.bridge.status();
    assert.equal(s.owner, "888");
    assert.deepEqual(s.requests, []);
    assert.deepEqual(
      s.allow.map((u) => u.id),
      ["999", "888"],
    );
    assert.equal(app.said().at(-1)?.chat, app.chat("888"));
    assert.ok(app.said().at(-1)?.text.includes("you're the owner of this bot"));
    const saved = JSON.parse(readFileSync(app.file, "utf-8"));
    assert.equal(String(saved.owner), "888");
  });

  test(`test_${name}_allow_by_hand_greets_nobody`, async () => {
    const app = make(tmpDir());
    await app.bridge.command("allow 7");
    assert.equal(app.said().length, 0);
    assert.deepEqual(app.bridge.status().allow, [{ id: "7", name: "" }]);
  });

  test(`test_${name}_ignore_drops_the_request_says_nothing_and_it_is_not_made_again`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    assert.equal(app.said().length, 1);
    const said = await app.bridge.command("ignore 999");
    assert.ok(said.includes("Ann Lee"));
    assert.deepEqual(app.bridge.status().requests, []);
    await app.say("999", "Ann Lee", "hello?");
    assert.deepEqual(app.bridge.status().requests, []);
    assert.equal(app.said().length, 1); // silent
    assert.ok((await app.bridge.command("ignore 5")).includes("no request"));
  });

  test(`test_${name}_a_waiting_request_survives_a_restart_without_a_second_one`, async () => {
    const dir = tmpDir();
    const one = make(dir);
    await one.say("999", "Ann Lee", "hi");
    const two = make(dir, JSON.parse(readFileSync(one.file, "utf-8")));
    await two.say("999", "Ann Lee", "hi again");
    assert.equal(two.bridge.status().requests.length, 1);
    assert.equal(two.said().length, 0);
  });

  test(`test_${name}_an_allowed_user_without_a_name_gets_it_written_down`, async () => {
    const app = make(tmpDir());
    await app.bridge.command(`allow ${OWNER}`);
    assert.deepEqual(app.bridge.status().allow, [{ id: OWNER, name: "" }]);
    await app.say(OWNER, "Owner Person", "/stop");
    assert.deepEqual(app.bridge.status().allow, [{ id: OWNER, name: "Owner Person" }]);
    await app.say(OWNER, "Renamed", "/stop"); // a name already known stays
    assert.equal(app.bridge.status().allow[0].name, "Owner Person");
  });

  test(`test_${name}_deny_forgets_the_name_too`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    await app.bridge.command("allow 999");
    await app.bridge.command("deny 999");
    assert.deepEqual(app.bridge.status().allow, []);
    assert.deepEqual(JSON.parse(readFileSync(app.file, "utf-8")).names, {});
  });

  test(`test_${name}_disconnect_forgets_the_token_and_keeps_the_users`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    await app.bridge.command("allow 999");
    const said = await app.bridge.command("disconnect");
    assert.ok(said.endsWith("disconnected; its users stay for the next token"));
    const s = app.bridge.status();
    assert.equal(s.connected, false);
    assert.equal(s.on, false);
    assert.equal(s.name, "");
    assert.equal(s.link, "");
    assert.deepEqual(s.allow, [{ id: "999", name: "Ann Lee" }]);
    const saved = JSON.parse(readFileSync(app.file, "utf-8"));
    assert.ok(!("token" in saved)); // never in the bot's file
    const store = Secrets.in(path.dirname(app.file));
    assert.equal(store.get(`${name}.token`), null); // dropped from the store
    assert.deepEqual(saved.allow.map(String), ["999"]);
    assert.ok((await app.bridge.command("")).includes("no bot yet"));
    // a new token brings the bot back for the same users
    await app.bridge.command("token 1:new");
    assert.equal(store.get(`${name}.token`), "1:new");
    assert.equal(app.bridge.status().connected, true);
    assert.equal(app.bridge.status().on, true);
    assert.equal(app.bridge.status().allow.length, 1);
  });

  test(`test_${name}_status_never_holds_the_token`, async () => {
    const dir = tmpDir();
    const app = make(dir);
    await app.bridge.command("token 777:secret-value");
    await app.say("999", "Ann Lee", "hi");
    const out = JSON.stringify(app.bridge.status());
    assert.ok(!out.includes("secret-value") && !out.includes("t0k3n") && !out.includes("token"));
    assert.deepEqual(Object.keys(app.bridge.status()).sort(), [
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
    ]);
    assert.ok(!JSON.stringify(app.bridge.status().requests).includes("chat"));
  });

  test(`test_${name}_usage_lists_ignore_and_disconnect`, async () => {
    const app = make(tmpDir());
    const usage = await app.bridge.command("nonsense");
    assert.ok(usage.includes("ignore <user id>") && usage.includes("disconnect"));
  });
}

test("test_telegram_link_comes_with_the_token_and_an_old_config_gets_it", async () => {
  const app = telegram(tmpDir());
  assert.equal(app.bridge.status().link, "https://t.me/crewbot"); // an old config: name, no link
  await app.bridge.command("token 1:new");
  assert.equal(app.bridge.status().link, "https://t.me/crewbot");
});

test("test_discord_link_is_the_invite_and_empty_when_the_application_call_fails", async () => {
  const dir = tmpDir();
  const app = discord(dir);
  assert.equal(app.bridge.status().link, ""); // old config
  const said = await app.bridge.command("token 1:new");
  const invite =
    "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920";
  assert.equal(app.bridge.status().link, invite);
  assert.ok(said.includes(`Invite link: ${invite}`) && said.includes("send it a message"));
  assert.equal(JSON.parse(readFileSync(app.file, "utf-8")).link, invite);
});

test("test_a_bad_token_leaves_the_bot_as_it_was", async () => {
  const dir = tmpDir();
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const bot: BotApi = {
    call: async () => {
      throw new OSError("Telegram answered 401 Unauthorized");
    },
    download: async () => new Uint8Array(),
  };
  const tg = new TelegramChat(home, hubOf(dir, { n: 0 }), { bot: () => bot });
  assert.ok((await tg.command("token bad")).startsWith("token refused"));
  assert.equal(tg.status().connected, false);
});

test("test_a_greeting_that_cannot_be_sent_is_recorded_not_thrown", async () => {
  const dir = tmpDir();
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const bot: BotApi = {
    call: async (method) => {
      if (method === "sendMessage") throw new OSError("Telegram answered 403 Forbidden");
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
});

for (const [name, make] of APPS) {
  test(`test_${name}_a_request_ignored_after_a_restart_is_not_made_again`, async () => {
    const dir = tmpDir();
    const one = make(dir);
    await one.say("999", "Ann Lee", "hi");
    const two = make(dir, JSON.parse(readFileSync(one.file, "utf-8")));
    await two.bridge.command("ignore 999");
    await two.say("999", "Ann Lee", "hello?");
    assert.deepEqual(two.bridge.status().requests, []);
    assert.equal(two.said().length, 0);
  });

  test(`test_${name}_the_token_reply_says_what_happens_now`, async () => {
    const app = make(tmpDir());
    const said = await app.bridge.command("token 1:new");
    assert.ok(said.includes("under Connections") && said.includes(`/${name} allow <id>`));
    assert.ok(!said.includes("answers with your id") && !said.includes("VS Code"));
    await app.bridge.command("disconnect");
    const none = await app.bridge.command("");
    assert.ok(none.includes("Connections") && !none.includes("VS Code"));
  });
}

for (const [name, make] of APPS) {
  test(`test_${name}_disconnect_clears_waiting_requests`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    await app.bridge.command("disconnect");
    assert.deepEqual(app.bridge.status().requests, []);
    assert.deepEqual(JSON.parse(readFileSync(app.file, "utf-8")).requests, []);
  });

  test(`test_${name}_a_removed_user_who_writes_again_is_a_new_request`, async () => {
    const app = make(tmpDir());
    await app.say("999", "Ann Lee", "hi");
    await app.bridge.command("allow 999");
    await app.bridge.command("deny 999");
    const before = app.said().length;
    await app.say("999", "Ann Lee", "back");
    assert.equal(app.bridge.status().requests.length, 1);
    assert.equal(app.said().length, before + 1);
    assert.ok(app.said().at(-1)?.text.startsWith("luxebots: I asked the owner"));
  });
}
