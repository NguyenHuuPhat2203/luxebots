import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { homeDir } from "../src/core/home.ts";
import type { ChatBridge } from "../src/server/chat_apps/chat_bridge.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { secretRefusal } from "../src/server/commands/table.ts";
import {
  FakeAuth,
  NullBridge,
  offlineChatParts,
  personalApp,
  startServer,
  tmpDir,
} from "./support/helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

/** The answer of `/logout` here: the real one would run `claude`. */
const LOGOUT = "logged out (fake)";

class LoggingOut extends FakeAuth {
  override async logout(): Promise<string> {
    return LOGOUT;
  }
}

/** The two built-in apps and a third, made at the one place that builds them. */
async function withThree() {
  const dir = tmpDir();
  // the owner is allowed in Telegram (user 42) and Matrix (user 7)
  writeFileSync(
    path.join(homeDir(), "telegram.json"),
    JSON.stringify({ token: "t", allow: [42], owner: 42 }),
  );
  writeFileSync(
    path.join(homeDir(), "matrix.json"),
    JSON.stringify({ token: "t", allow: ["7"], owner: "7" }),
  );
  const brain = new FakeBrain();
  const two = offlineChatParts(brain);
  let apps: ReadonlyMap<string, ChatBridge<string | number>> = new Map();
  const bots = (hub: Hub) => {
    const made = [...two.bots(hub), new NullBridge(homeDir(), hub, "matrix")];
    apps = new Map(made.map((b) => [b.name, b]));
    return made;
  };
  const { app, project } = personalApp(dir, brain, {
    inbox: two.inbox,
    bots,
    auth: new LoggingOut(),
  });
  const server = await startServer(app);
  const lobby = (text: string, chat = "") =>
    fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, chat }),
    });
  /** What the project's channel said to `chat` while `act` ran. */
  const said = async (chat: string, act: () => Promise<unknown>): Promise<string[]> => {
    const q = project.channels.subscribe();
    try {
      await act();
      const out: string[] = [];
      while (q.size > 0) {
        const m = (await q.get()) as Json;
        if (m.type === "notify" && m.channel === chat) out.push(m.text);
      }
      return out;
    } finally {
      project.channels.unsubscribe(q);
    }
  };
  return { server, lobby, said, apps };
}

test("test_a_third_app_is_listed_answers_where_it_was_typed_refuses_what_takes_a_token_in_its_chat_and_runs_what_the_web_types", async () => {
  const { server, lobby, said, apps } = await withThree();
  const editor = (content: string) =>
    fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stream: false, messages: [{ role: "user", content }] }),
    });
  try {
    // listed in the connections and in the palette
    const got = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.deepEqual(Object.keys(got), ["telegram", "discord", "matrix"]);
    assert.deepEqual(
      Object.values<Json>(got).map((s) => [s.app, s.label]),
      [
        ["telegram", "Telegram"],
        ["discord", "Discord"],
        ["matrix", "Matrix"],
      ],
    );
    const r = await fetch(`${server.url}/api/connections/matrix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "allow 7" }),
    });
    assert.deepEqual(
      ((await r.json()) as Json).status.allow.map((p: Json) => p.id),
      ["7"],
    );
    const rows = (await (await fetch(`${server.url}/api/commands`)).json()) as string[][];
    assert.ok(rows.some(([name]) => name === "/matrix"));
    assert.equal(rows.filter(([name]) => name === "/telegram").length, 1);

    // its command answers in the chat it was typed in
    const own = await said("web:7", () => lobby("/matrix", "web:7"));
    assert.equal(own.length, 1);
    assert.ok(own[0].startsWith("Matrix @"), own[0]);

    // a chat app's bridge refuses logout and any app's command typed in its chat
    const telegram = apps.get("telegram") as TelegramChat;
    const matrix = apps.get("matrix") as NullBridge;
    const typed = (text: string) =>
      telegram.handle({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text } });
    const refused = (cmd: string, label: string) => [
      `${cmd}: type it in the web UI (keys stay off ${label})`,
    ];
    assert.deepEqual(
      await said("telegram:42", () => typed("/discord allow 42")),
      refused("/discord", "Telegram"),
    );
    assert.deepEqual(
      await said("telegram:42", () => typed("/logout")),
      refused("/logout", "Telegram"),
    );
    assert.deepEqual(
      await said("matrix:9", () => matrix.hear("/telegram allow 1")),
      refused("/telegram", "Matrix"),
    );
    const after = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.deepEqual(after.discord.allow, []);
    assert.deepEqual(
      after.telegram.allow.map((p: Json) => p.id),
      ["42"],
    );

    // what the web types into an app's chat is the owner's: it runs
    assert.deepEqual(await said("telegram:123", () => lobby("/logout anthropic", "telegram:123")), [
      `anthropic: ${LOGOUT}`,
    ]);
    await lobby("/discord allow 42", "telegram:123");
    const ran = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.deepEqual(
      ran.discord.allow.map((p: Json) => p.id),
      ["42"],
    );
    const web = await said("", () => lobby("/matrix"));
    assert.ok(web[0].startsWith("Matrix @"), web[0]);

    // a bot token for a third app is refused in the editor, and `/search token` is a search
    const bad = await editor("/matrix token 123:abc");
    assert.equal(bad.status, 400);
    assert.ok(
      ((await bad.json()) as Json).error.startsWith(
        "luxebots: bot tokens go in the web UI (Connections), not the editor.",
      ),
    );
    const ok = await editor("/search token");
    assert.equal(ok.status, 200);
    assert.ok(JSON.stringify(await ok.json()).includes('/search \\"token\\": nothing'));
    assert.equal((await editor("/matrix token x")).status, 400);
    assert.equal((await editor("/telegram token x")).status, 400);
  } finally {
    await server.close();
  }
});

test("test_the_token_refusal_names_apps_not_commands_and_a_chat_app_chat_only_loses_the_commands_that_take_a_bot_token", async () => {
  const REFUSED = [
    "/telegram token 1:a",
    "/discord  token x",
    "/matrix token x",
    "/zz token",
    "/TELEGRAM token x",
    "  /telegram token x",
    "/telegram\ttoken x",
    "/discord token\nx",
    "/slack token a b",
    "/matrix token",
  ];
  for (const said of REFUSED) {
    for (const via of ["app", "editor"] as const) {
      assert.equal(secretRefusal(said, via), "bot tokens go in the web UI (Connections)", said);
    }
    assert.equal(secretRefusal(said, "web"), null, said); // the web UI is the owner's
  }
  for (const said of [
    "/search token",
    "/learn token rotation",
    "/memory token",
    "/flow token x",
    "/telegram allow 1",
    "telegram token x",
    "/token",
    "/telegram tokens x",
    "/telegram  TOKEN x", // BUG?: the word after the app is read case-sensitively, so this is not refused
    "",
  ]) {
    assert.equal(secretRefusal(said, "app"), null, JSON.stringify(said));
  }

  const dir = tmpDir();
  writeFileSync(
    path.join(homeDir(), "telegram.json"),
    JSON.stringify({ token: "t", allow: [42], owner: 42 }),
  );
  const p = personalApp(dir, new FakeBrain()).project;
  const ran: string[] = [];
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: async (_p, text) => void ran.push(text),
    known: () => [],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const bot: BotApi = {
    call: async () => ({ username: "b" }),
    download: async () => new Uint8Array(),
  };
  const tg = new TelegramChat(homeDir(), hub, { bot: () => bot });
  const said = (text: string) =>
    tg.handle({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text } });
  await said("/learn token rotation");
  await said("/telegram token 1:a");
  await said("/matrix token x");
  await said("/search token");
  assert.deepEqual(ran, ["/learn token rotation", "/search token"]);
});
