import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { Inbox } from "../src/inbox.ts";
import type { Hub } from "../src/ui/chat_bridge.ts";
import { appCommands } from "../src/ui/commands/apps.ts";
import { authCommands } from "../src/ui/commands/auth.ts";
import { featureCommands } from "../src/ui/commands/features.ts";
import { inboxCommands, routineCommands } from "../src/ui/commands/inbox.ts";
import { Commands } from "../src/ui/commands/index.ts";
import { memoryCommands } from "../src/ui/commands/memory.ts";
import type { AppCommand, Part } from "../src/ui/commands/part.ts";
import { contextCommands } from "../src/ui/commands/session.ts";
import { setupCommands } from "../src/ui/commands/setup.ts";
import { steerCommands } from "../src/ui/commands/steer.ts";
import { ADMIN, COMMANDS, HELP, refusal } from "../src/ui/commands/table.ts";
import type { BotApi } from "../src/ui/telegram_chat.ts";
import { Users } from "../src/users.ts";
import { chatsOf, companyApp, FakeAuth, personalApp, startServer, tmpDir, WEB } from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";

test("test_refusal_names_every_secret_and_lets_the_rest_through", () => {
  const web = (what: string) => `${what} go in the web UI`;
  for (const via of ["editor", "app"] as const) {
    assert.equal(refusal("/login api sk-ant-x", via), web("/login, /code and keys"));
    assert.equal(refusal("/login subscription", via), web("/login, /code and keys"));
    assert.equal(refusal("/code 123", via), web("/login, /code and keys"));
    assert.equal(refusal("here is my key: sk-ant-x ok", via), web("/login, /code and keys"));
    assert.equal(refusal("/telegram token 1:a", via), web("bot tokens").concat(" (Connections)"));
    assert.equal(refusal("/discord  token abc", via), web("bot tokens").concat(" (Connections)"));
    const slack = web("Slack webhook URLs").concat(" (Settings)");
    assert.equal(refusal(`/inbox slack ${SLACK}`, via), slack);
    assert.equal(refusal(`note ${SLACK}`, via), slack);
    for (const fine of ["/status", "/telegram allow 7", "/discord on", "xin chào", "/logout"]) {
      assert.equal(refusal(fine, via), null, fine);
    }
  }
});

test("test_the_web_ui_is_the_owners_and_is_refused_nothing", () => {
  for (const said of ["/login api sk-ant-x", "/telegram token 1:a", `/inbox slack ${SLACK}`]) {
    assert.equal(refusal(said, "web", ["telegram"]), null, said);
  }
});

test("test_a_chat_app_is_refused_logout_and_the_apps_commands_when_it_names_them", () => {
  const apps = ["telegram", "discord"];
  for (const said of ["/logout", "/telegram on", "/discord allow 7", "/telegram"]) {
    assert.equal(refusal(said, "app", apps), "type it in the web UI", said);
    assert.equal(refusal(said, "editor", apps), null, said);
  }
  for (const fine of ["/status", "/search logout", "/logoutx", "xin chào"]) {
    assert.equal(refusal(fine, "app", apps), null, fine);
  }
  // a bridge asks about secrets before the text is a command: it names no apps
  assert.equal(refusal("/logout", "app"), null);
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
  const brain = new FakeBrain();
  const p = personalApp(dir, brain).project;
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
  const brain = new FakeBrain();
  const { app } = personalApp(dir, brain, chatsOf(brain));
  const server = await startServer(app);
  try {
    assert.deepEqual(await (await fetch(`${server.url}/api/commands`)).json(), COMMANDS);
  } finally {
    await server.close();
  }
  // signed in only, like the other routes
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice", true);
  const company = await startServer(companyApp(users).app);
  try {
    assert.equal((await fetch(`${company.url}/api/commands`)).status, 401);
  } finally {
    await company.close();
  }
});

/** Commands over only the parts a test names, answering into `said`. */
function commands(said: string[], ...parts: Part[]) {
  return new Commands(parts, async (_chat, text) => void said.push(text));
}

test("test_one_message_says_a_command_is_off_on_a_company_server", async () => {
  const said: string[] = [];
  const c = commands(said, inboxCommands(null, []), routineCommands(null), appCommands(new Map()));
  for (const cmd of ["/inbox", "/routine", "/telegram", "/discord"]) await c.run(cmd, WEB);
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
  await commands(web, inboxCommands(make(), [])).run("/inbox mock", WEB);
  assert.ok(web[0].startsWith(bare) && web[0].endsWith("Fetch now in Settings › Connections."));

  const editor: string[] = [];
  await commands(editor, inboxCommands(make(), [])).run("/inbox mock", { ...WEB, via: "editor" });
  assert.ok(editor[0].startsWith(bare) && editor[0].endsWith("Fetch now with /inbox."));
  assert.ok(!editor[0].includes("Settings"));

  const app: string[] = []; // Telegram and Discord chats have no button either
  const apps = ["telegram", "discord"];
  for (const chat of ["telegram:42", "discord:7"]) {
    await commands(app, inboxCommands(make(), apps)).run("/inbox mock", {
      ...WEB,
      chat,
      via: "app",
    });
  }
  assert.ok(app.every((t) => t.startsWith(bare) && t.endsWith("Fetch now with /inbox.")));
  assert.equal(app.length, 2);

  const typed: string[] = []; // the web UI types into an app's chat too: still no button there
  await commands(typed, inboxCommands(make(), apps)).run("/inbox mock", {
    ...WEB,
    chat: "telegram:42",
  });
  assert.ok(typed[0].endsWith("Fetch now with /inbox."));

  const usage: string[] = []; // a refusal to act is no success: no hint
  await commands(usage, inboxCommands(make(), [])).run("/inbox mock extra", WEB);
  assert.ok(usage[0].startsWith("usage:") && !usage[0].includes("Fetch now"));
});

test("test_the_parts_between_them_hold_every_command_of_the_table_and_no_other", () => {
  const brain = new FakeBrain();
  const { project: p } = personalApp(tmpDir(), brain, chatsOf(brain));
  const reset = () => {};
  const develop = async (): Promise<void> => {};
  const parts: Part[] = [
    authCommands(new FakeAuth()),
    setupCommands(p.settings, p.roster),
    contextCommands(p.context, reset),
    featureCommands(p.orch, p.context, reset),
    inboxCommands(null, []),
    routineCommands(null),
    steerCommands(p.orch, p.steer, p.memory, develop),
    memoryCommands(p.log, p.memory, null, []),
    appCommands(new Map()),
  ];
  const held = new Set(parts.flatMap((part) => Object.keys(part)));
  for (const [name] of COMMANDS) assert.ok(held.has(name), `no part holds ${name}`);
  for (const name of held)
    assert.ok(
      COMMANDS.some(([n]) => n === name),
      `${name} is not listed`,
    );
  // a command is in one part only
  const twice = [authCommands(new FakeAuth()), authCommands(new FakeAuth())];
  assert.throws(() => new Commands(twice, async () => {}), /\/login is in two parts/);
});

/** A chat app that keeps what it was told. */
function telegram(ran: string[]): ReadonlyMap<string, AppCommand> {
  const app = {
    label: "Telegram",
    command: async (arg: string) => {
      ran.push(arg);
      return `telegram: ${arg}`;
    },
  };
  return new Map([["telegram", app]]);
}

class SignedOut extends FakeAuth {
  override async logout(): Promise<string> {
    return "signed out";
  }
}

test("test_a_chat_app_bridge_is_refused_logout_and_its_apps_commands_where_the_web_and_editor_run_them", async () => {
  const said: string[] = [];
  const ran: string[] = [];
  const apps = telegram(ran);
  const c = new Commands(
    [authCommands(new SignedOut()), appCommands(apps)],
    async (_chat, text) => void said.push(text),
    apps,
  );
  const typed = { ...WEB, chat: "telegram:42" };
  await c.run("/logout", { ...typed, via: "app" });
  await c.run("/telegram allow 7", { ...typed, via: "app" });
  assert.deepEqual(said, [
    "/logout: type it in the web UI (keys stay off Telegram)",
    "/telegram: type it in the web UI (keys stay off Telegram)", // names the command, not its arguments
  ]);
  assert.deepEqual(ran, []);

  said.length = 0;
  for (const via of ["web", "editor"] as const) {
    await c.run("/logout", { ...typed, via }); // the web UI types into an app's chat too
    await c.run("/telegram on", { ...typed, via });
  }
  await c.run("/logout", { ...WEB, chat: "web:1", via: "app" }); // not an app's chat: nothing to keep off
  assert.deepEqual(said, [
    "signed out",
    "telegram: on",
    "signed out",
    "telegram: on",
    "signed out",
  ]);
  assert.deepEqual(ran, ["on", "on"]);
});

test("test_commands_keep_the_admin_rule_the_help_and_the_failed_line_in_one_place", async () => {
  const said: string[] = [];
  class Broken extends FakeAuth {
    override async status(): Promise<Record<string, unknown>> {
      throw new Error("boom");
    }
  }
  const c = new Commands([authCommands(new Broken())], async (_chat, text) => void said.push(text));
  await c.run("/status", { ...WEB, admin: false });
  await c.run("/nope", WEB);
  await c.run("/status", WEB);
  assert.deepEqual(said, ["/status is for this server's admin", HELP, "/status failed: boom"]);
});

test("test_a_call_may_answer_somewhere_other_than_the_chat", async () => {
  const chat: string[] = [];
  const elsewhere: string[] = [];
  const c = new Commands(
    [authCommands(new SignedOut())],
    async (_chat, text) => void chat.push(text),
  );
  await c.run("/logout", { ...WEB, say: async (t) => void elsewhere.push(t) });
  assert.deepEqual([chat, elsewhere], [[], ["signed out"]]);
});
