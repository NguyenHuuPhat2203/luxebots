import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { ChatBridge, type Hub } from "../src/ui/chat_bridge.ts";
import { refusal } from "../src/ui/commands.ts";
import { buildProject } from "../src/ui/project.ts";
import { createApp, type MakeChats } from "../src/ui/server.ts";
import { type BotApi, TelegramChat } from "../src/ui/telegram_chat.ts";
import { chatsFor, FakeAuth, startServer, tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

/** A third chat app: the transport does nothing, the base class does all the rest. */
class Matrix extends ChatBridge<string> {
  protected readonly noBot = "no bot";
  constructor(root: string, hub: Hub) {
    super(root, hub, "matrix");
  }
  protected readonly hello = null;
  protected get connected(): boolean {
    return true;
  }
  protected async serve(): Promise<void> {}
  protected async sendText(): Promise<void> {}
  protected split(text: string): string[] {
    return [text];
  }
  protected async writing(): Promise<void> {}
  protected async sendSlip(): Promise<void> {}
  protected reportChat(user: string): string {
    return `matrix:${user}`;
  }
  protected parseUser(text: string): string | null {
    return text || null;
  }
  protected async connect(): Promise<{ name: string; link: string }> {
    return { name: "bot", link: "" };
  }
  protected drop(): void {}
  /** One message of the owner, as a transport would hand it to `receive`. */
  async hear(text: string): Promise<void> {
    await this.receive({
      user: "7",
      who: "Owner",
      chat: "matrix:9",
      text,
      images: async () => [],
      reply: async () => {},
    });
  }
}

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
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  // the owner is allowed in Telegram (user 42) and Matrix (user 7)
  writeFileSync(path.join(home, "telegram.json"), JSON.stringify({ token: "t", allow: [42] }));
  writeFileSync(path.join(home, "matrix.json"), JSON.stringify({ token: "t", allow: ["7"] }));
  const brain = new FakeBrain();
  const project = buildProject(repo, brain, home);
  let apps: ReadonlyMap<string, ChatBridge<string | number>> = new Map();
  const chats: MakeChats = (hub, note) => {
    const two = chatsFor(home, brain)(hub, note);
    apps = new Map([...two.apps, ["matrix", new Matrix(home, hub)]]);
    return { ...two, apps };
  };
  const server = await startServer(createApp(project, new LoggingOut(), brain, home, null, chats));
  const lobby = (text: string, chat = "") =>
    fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, chat }),
    });
  /** What the project's channel said to `chat` while `act` ran. */
  const said = async (chat: string, act: () => Promise<unknown>): Promise<string[]> => {
    const q = project.channel.subscribe();
    try {
      await act();
      const out: string[] = [];
      while (q.size > 0) {
        const m = (await q.get()) as Json;
        if (m.type === "notify" && m.feature_id === chat) out.push(m.text);
      }
      return out;
    } finally {
      project.channel.unsubscribe(q);
    }
  };
  return { server, lobby, said, apps };
}

test("test_a_third_app_is_listed_in_connections_and_in_the_palette", async () => {
  const { server } = await withThree();
  try {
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
  } finally {
    await server.close();
  }
});

test("test_a_third_apps_command_answers_in_the_chat_it_was_typed_in", async () => {
  const { server, lobby, said } = await withThree();
  try {
    const got = await said("web:7", () => lobby("/matrix", "web:7"));
    assert.equal(got.length, 1);
    assert.ok(got[0].startsWith("Matrix @"), got[0]);
  } finally {
    await server.close();
  }
});

test("test_a_chat_app_bridge_refuses_logout_and_any_apps_command_typed_in_its_chat", async () => {
  const { server, apps, said } = await withThree();
  try {
    const telegram = apps.get("telegram") as TelegramChat;
    const matrix = apps.get("matrix") as Matrix;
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
    const got = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.deepEqual(got.discord.allow, []);
    assert.deepEqual(
      got.telegram.allow.map((p: Json) => p.id),
      ["42"],
    );
  } finally {
    await server.close();
  }
});

test("test_web_input_into_an_app_chat_runs_the_command", async () => {
  const { server, lobby, said } = await withThree();
  try {
    // the sidebar lists app chats like any other: what the web types there is the owner's
    assert.deepEqual(await said("telegram:123", () => lobby("/logout", "telegram:123")), [LOGOUT]);
    await lobby("/discord allow 42", "telegram:123");
    const got = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.deepEqual(
      got.discord.allow.map((p: Json) => p.id),
      ["42"],
    );
    const web = await said("", () => lobby("/matrix"));
    assert.ok(web[0].startsWith("Matrix @"), web[0]);
  } finally {
    await server.close();
  }
});

test("test_a_bot_token_for_a_third_app_is_refused_in_the_editor", async () => {
  const { server } = await withThree();
  try {
    const r = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stream: false,
        messages: [{ role: "user", content: "/matrix token 123:abc" }],
      }),
    });
    assert.equal(r.status, 400);
    assert.ok(
      ((await r.json()) as Json).error.startsWith(
        "luxebots: bot tokens go in the web UI (Connections), not the editor.",
      ),
    );
  } finally {
    await server.close();
  }
});

test("test_the_token_refusal_names_apps_not_commands", () => {
  for (const said of ["/telegram token 1:a", "/discord  token x", "/matrix token x", "/zz token"]) {
    assert.equal(refusal(said), "bot tokens go in the web UI (Connections)", said);
  }
  for (const said of ["/search token", "/learn token rotation", "/memory token", "/flow token x"]) {
    assert.equal(refusal(said), null, said);
  }
});

test("test_search_token_from_the_editor_runs_the_search", async () => {
  const { server } = await withThree();
  try {
    const ask = async (content: string) =>
      fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stream: false, messages: [{ role: "user", content }] }),
      });
    const ok = await ask("/search token");
    assert.equal(ok.status, 200);
    assert.ok(JSON.stringify(await ok.json()).includes('/search \\"token\\": nothing'));
    assert.equal((await ask("/matrix token x")).status, 400);
    assert.equal((await ask("/telegram token x")).status, 400);
  } finally {
    await server.close();
  }
});

test("test_a_chat_app_chat_only_loses_the_commands_that_take_a_bot_token", async () => {
  const dir = tmpDir();
  const home = path.join(dir, "home");
  mkdirSync(path.join(dir, "repo"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "telegram.json"), JSON.stringify({ token: "t", allow: [42] }));
  const p = buildProject(path.join(dir, "repo"), new FakeBrain(), home);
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
  const tg = new TelegramChat(home, hub, () => bot);
  const said = (text: string) =>
    tg.handle({ message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text } });
  await said("/learn token rotation");
  await said("/telegram token 1:a");
  await said("/matrix token x");
  await said("/search token");
  assert.deepEqual(ran, ["/learn token rotation", "/search token"]);
});
