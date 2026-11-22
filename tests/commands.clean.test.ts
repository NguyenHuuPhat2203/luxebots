import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sleep } from "../src/aio.ts";
import type { ClaudeAuth } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import type { Context } from "../src/context.ts";
import { Inbox } from "../src/inbox.ts";
import type { Orchestrator } from "../src/orchestrator/service.ts";
import type { Roster } from "../src/roster.ts";
import type { Settings } from "../src/settings.ts";
import type { Hub } from "../src/ui/chat_bridge.ts";
import { ADMIN, COMMANDS, Commands, HELP, refusal } from "../src/ui/commands.ts";
import { buildProject } from "../src/ui/project.ts";
import { createApp } from "../src/ui/server.ts";
import type { BotApi } from "../src/ui/telegram_chat.ts";
import { Users } from "../src/users.ts";
import { chatsFor, FakeAuth, startServer, tmpDir } from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";

test("test_refusal_names_every_secret_and_lets_the_rest_through", () => {
  const web = (what: string) => `${what} go in the web UI`;
  assert.equal(refusal("/login api sk-ant-x"), web("/login, /code and keys"));
  assert.equal(refusal("/login subscription"), web("/login, /code and keys"));
  assert.equal(refusal("/code 123"), web("/login, /code and keys"));
  assert.equal(refusal("here is my key: sk-ant-x ok"), web("/login, /code and keys"));
  assert.equal(refusal("/telegram token 1:a"), web("bot tokens").concat(" (Connections)"));
  assert.equal(refusal("/discord  token abc"), web("bot tokens").concat(" (Connections)"));
  assert.equal(refusal(`/inbox slack ${SLACK}`), web("Slack webhook URLs").concat(" (Settings)"));
  assert.equal(refusal(`note ${SLACK}`), web("Slack webhook URLs").concat(" (Settings)"));
  for (const fine of ["/status", "/telegram allow 7", "/discord on", "xin chào", "/logout"]) {
    assert.equal(refusal(fine), null, fine);
  }
});

const ME = 42;

class FakeBot implements BotApi {
  calls: [string, Record<string, unknown>][] = [];
  async call(method: string, _wait = 30, params: Record<string, unknown> = {}) {
    this.calls.push([method, params]);
    if (method === "getUpdates") await sleep(10);
    return method === "getUpdates" ? [] : { message_id: this.calls.length };
  }
  async download(): Promise<Uint8Array> {
    return new Uint8Array();
  }
  sent(): string[] {
    return this.calls.filter(([m]) => m === "sendMessage").map(([, p]) => String(p.text));
  }
}

test("test_a_key_or_slack_url_typed_in_a_chat_app_is_refused_and_never_kept", async () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, "repo"), { recursive: true });
  const brain = new FakeBrain();
  const p = buildProject(path.join(dir, "repo"), brain, path.join(dir, "home"));
  const home = path.join(dir, "tg");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "telegram.json"), JSON.stringify({ token: "t0k3n", allow: [ME] }));
  const ran: string[] = [];
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: async (_p, text) => void ran.push(text),
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const bot = new FakeBot();
  const tg = new TelegramProbe(home, hub, () => bot);
  const typed = ["my key sk-ant-SECRETKEY", `/inbox slack ${SLACK}`, `use ${SLACK} please`];
  for (const text of typed) {
    await tg.handle({ message: { chat: { id: ME, type: "private" }, from: { id: ME }, text } });
  }
  assert.deepEqual(ran, []); // no command ran
  assert.equal(brain.requests.length, 0); // no agent read it
  await sleep(50);
  await tg.flushAll();
  // the three refusals may share one message; each is there
  assert.equal(bot.sent().join("\n").split("go in the web UI").length - 1, typed.length);
  const kept = JSON.stringify(p.log.load(`telegram:${ME}`));
  assert.ok(!kept.includes("SECRETKEY") && !kept.includes("SECRETSECRET"), kept);
});

test("test_help_is_built_from_the_table_and_the_table_is_served", async () => {
  for (const [name, , about] of COMMANDS) {
    assert.ok(HELP.includes(name) && about !== "", name);
  }
  assert.ok(COMMANDS.some(([n]) => n === "/code")); // the palette used to lack it
  assert.ok(ADMIN.every((cmd) => COMMANDS.some(([n]) => n === cmd)));

  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const home = path.join(dir, "home");
  const brain = new FakeBrain();
  const project = buildProject(repo, brain, home);
  const server = await startServer(
    createApp(project, new FakeAuth(), brain, home, null, chatsFor(home, brain)),
  );
  try {
    assert.deepEqual(await (await fetch(`${server.url}/api/commands`)).json(), COMMANDS);
  } finally {
    await server.close();
  }
  // signed in only, like the other routes
  const root = path.join(tmpDir(), "home");
  const users = new Users(path.join(root, "users.json"));
  users.add("alice", true);
  const company = await startServer(createApp(null, new FakeAuth(), new FakeBrain(), root, users));
  try {
    assert.equal((await fetch(`${company.url}/api/commands`)).status, 401);
  } finally {
    await company.close();
  }
});

/** Commands over nothing but what the lines under test touch. */
function commands(said: string[], opts: { inbox?: Inbox | null; editor?: boolean } = {}) {
  return new Commands(
    null as unknown as ClaudeAuth,
    null as unknown as Settings,
    null as unknown as Roster,
    null,
    null as unknown as Context,
    null as unknown as Orchestrator,
    async (_chat, text) => void said.push(text),
    () => {},
    opts,
  );
}

test("test_one_message_says_a_command_is_off_on_a_company_server", async () => {
  const said: string[] = [];
  const c = commands(said);
  for (const cmd of ["/inbox", "/routine", "/telegram", "/discord"]) await c.run(cmd);
  assert.deepEqual(
    said,
    ["/inbox", "/routine", "/telegram", "/discord"].map(
      (cmd) => `${cmd} is not available on a company server yet`,
    ),
  );
});

test("test_the_inbox_states_facts_and_commands_add_where_to_fetch", async () => {
  const root = tmpDir();
  const make = () => new Inbox(root, new FakeBrain(), () => {}, null);
  const bare = await make().command("mock");
  assert.ok(!bare.includes("Settings") && !bare.includes("VS Code") && !bare.includes("Fetch now"));

  const web: string[] = [];
  await commands(web, { inbox: make() }).run("/inbox mock");
  assert.ok(web[0].startsWith(bare) && web[0].endsWith("Fetch now in Settings › Connections."));

  const editor: string[] = [];
  await commands(editor, { inbox: make(), editor: true }).run("/inbox mock");
  assert.ok(editor[0].startsWith(bare) && editor[0].endsWith("Fetch now with /inbox."));
  assert.ok(!editor[0].includes("Settings"));

  const app: string[] = []; // Telegram and Discord chats have no button either
  for (const chat of ["telegram:42", "discord:7"]) {
    await commands(app, { inbox: make() }).run("/inbox mock", chat);
  }
  assert.ok(app.every((t) => t.startsWith(bare) && t.endsWith("Fetch now with /inbox.")));
  assert.equal(app.length, 2);

  const usage: string[] = []; // a refusal to act is no success: no hint
  await commands(usage, { inbox: make() }).run("/inbox mock extra");
  assert.ok(usage[0].startsWith("usage:") && !usage[0].includes("Fetch now"));
});
