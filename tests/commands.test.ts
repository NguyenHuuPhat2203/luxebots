import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CREW } from "../src/agents/lobby_agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { CODER_ROLES, EFFORTS, newBrainResult, Role } from "../src/core/domain.ts";
import { memoryDir } from "../src/core/home.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Users } from "../src/core/users.ts";
import { Inbox } from "../src/mail/inbox.ts";
import type { OAuth } from "../src/mail/oauth.ts";
import { Memory } from "../src/memory/index.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { BotApi } from "../src/server/chat_apps/telegram_chat.ts";
import { appCommands } from "../src/server/commands/apps.ts";
import { authCommands } from "../src/server/commands/auth.ts";
import { inboxCommand, inboxCommands, routineCommands } from "../src/server/commands/inbox.ts";
import { Commands } from "../src/server/commands/index.ts";
import { memoryCommands } from "../src/server/commands/memory.ts";
import type { AppCommand, Part } from "../src/server/commands/part.ts";
import { ADMIN, appBarred, COMMANDS, HELP, secretRefusal } from "../src/server/commands/table.ts";
import type { Project } from "../src/server/project.ts";
import { sleep } from "../src/std/aio.ts";
import {
  companyApp,
  FakeAuth,
  offlineChatParts,
  personalApp,
  startServer,
  tmpDir,
  WEB_OWNER_CALL,
  withEnv,
  writeBotFile,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { TelegramProbe } from "./support/probes.ts";

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";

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

/** Commands over only the parts a test names, answering into `said`. */
function commands(said: string[], ...parts: Part[]) {
  return new Commands(parts, async (_chat, text) => void said.push(text));
}

/** The names of the commands that are in `COMMANDS` and no part holds, and the other way round. */
function drift(held: string[]): string[] {
  return [
    ...COMMANDS.filter(([name]) => !held.includes(name)).map(([name]) => `${name}: no part`),
    ...held.filter((name) => !COMMANDS.some(([n]) => n === name)).map((n) => `${n}: not listed`),
  ];
}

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

/** What one command line says when typed in the web composer. */
async function typed(p: Project, text: string): Promise<string> {
  const out: string[] = [];
  await p.commands.run(text, { ...WEB_OWNER_CALL, say: async (t) => void out.push(t) });
  return out.join("\n");
}

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

test("test_secrets_and_apps_commands_are_refused_where_they_are_not_the_owners", async () => {
  {
    // secret refusal names every secret and lets the rest through
    freshHome();
    const web = (what: string) => `${what} go in the web UI`;
    for (const via of ["editor", "app"] as const) {
      assert.equal(secretRefusal("/login api sk-ant-x", via), web("/login and keys"));
      assert.equal(secretRefusal("/login subscription", via), web("/login and keys"));
      assert.equal(secretRefusal("here is my key: sk-ant-x ok", via), web("/login and keys"));
      const token = web("bot tokens").concat(" (Connections)");
      assert.equal(secretRefusal("/telegram token 1:a", via), token);
      assert.equal(secretRefusal("/discord  token abc", via), token);
      const slack = web("Slack webhook URLs").concat(" (Settings)");
      assert.equal(secretRefusal(`/inbox slack ${SLACK}`, via), slack);
      assert.equal(secretRefusal(`note ${SLACK}`, via), slack);
      const google = "Gmail client secrets go in the web UI (Settings › Connections)";
      assert.equal(secretRefusal("/inbox gmail a b", via), google);
      assert.equal(secretRefusal("/inbox  gmail", via), google);
      assert.equal(secretRefusal("here is GOCSPX-abc ok", via), google);
      assert.equal(secretRefusal("/inbox outlook a b", via), null); // ids are no secrets
      assert.equal(secretRefusal("/inbox login gmail", via), null);
      for (const fine of ["/status", "/telegram allow 7", "/discord on", "xin chào", "/logout"]) {
        assert.equal(secretRefusal(fine, via), null, fine);
      }
    }
  }
  {
    // the web ui is the owners and is refused nothing
    freshHome();
    const typed = ["/login api sk-ant-x", "/telegram token 1:a", `/inbox slack ${SLACK}`];
    for (const said of [...typed, "/inbox gmail a b", "key GOCSPX-abc"]) {
      assert.equal(secretRefusal(said, "web"), null, said);
    }
  }
  {
    // slack tokens are refused on every path but the web
    freshHome();
    const why = "Slack tokens go in the web UI (Settings)";
    const tokens = ["xoxb-1234-5678-abcdef", "xoxp-1234-5678-abcdef", "xapp-1-A0123-4567-abcdef"];
    for (const via of ["editor", "app"] as const) {
      for (const token of tokens) {
        assert.equal(secretRefusal(`here: ${token}`, via), why, token);
        assert.equal(secretRefusal(token, via), why, token);
      }
      // the command form names the bot token rule first, and is refused either way
      assert.equal(
        secretRefusal(`/slack token ${tokens[2]} ${tokens[0]}`, via),
        "bot tokens go in the web UI (Connections)",
      );
      for (const fine of ["/slack allow U123ABC", "the xoxo of it", "/slack on"]) {
        assert.equal(secretRefusal(fine, via), null, fine);
      }
    }
    for (const token of tokens) assert.equal(secretRefusal(token, "web"), null, token);
  }
  {
    // a chat app is barred logout and the apps commands when it names them
    freshHome();
    const apps = ["telegram", "discord"];
    for (const cmd of ["/logout", "/telegram", "/discord"]) {
      assert.ok(appBarred(cmd, apps), cmd);
    }
    for (const fine of ["/status", "/search", "/logoutx", "/telegramx", "xin", "/matrix"]) {
      assert.ok(!appBarred(fine, apps), fine);
    }
    assert.ok(!appBarred("/telegram", []), "no apps here, none to bar");
  }
  {
    // a key or slack url typed in a chat app is refused and never kept
    freshHome();
    const dir = tmpDir();
    const brain = new FakeBrain();
    const p = personalApp(dir, brain).project;
    const home = path.join(dir, "tg");
    writeBotFile(home, "telegram", { token: "t0k3n", allow: [ME] });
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
    const tg = new TelegramProbe(home, hub, { bot: () => bot });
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
  }
  {
    // a chat app bridge is refused logout and its apps commands where the web and editor run them
    freshHome();
    const said: string[] = [];
    const ran: string[] = [];
    const apps = telegram(ran);
    const c = new Commands(
      [authCommands(new SignedOut()), appCommands(apps)],
      async (_chat, text) => void said.push(text),
      apps,
    );
    const typed = { ...WEB_OWNER_CALL, chat: "telegram:42" };
    await c.run("/logout anthropic", { ...typed, via: "app" });
    await c.run("/telegram allow 7", { ...typed, via: "app" });
    assert.deepEqual(said, [
      "/logout: type it in the web UI (keys stay off Telegram)",
      "/telegram: type it in the web UI (keys stay off Telegram)", // names the command, not its arguments
    ]);
    assert.deepEqual(ran, []);

    said.length = 0;
    for (const via of ["web", "editor"] as const) {
      await c.run("/logout anthropic", { ...typed, via }); // the web UI types into an app's chat too
      await c.run("/telegram on", { ...typed, via });
    }
    await c.run("/logout anthropic", { ...WEB_OWNER_CALL, chat: "web:1", via: "app" }); // not an app's chat: nothing to keep off
    assert.deepEqual(said, [
      "anthropic: signed out",
      "telegram: on",
      "anthropic: signed out",
      "telegram: on",
      "anthropic: signed out",
    ]);
    assert.deepEqual(ran, ["on", "on"]);
  }
});

test("test_help_and_the_table_are_one_place_for_the_commands_of_a_project", async () => {
  {
    // help is built from the table and the table is served
    freshHome();
    for (const [name, , about] of COMMANDS) {
      assert.ok(HELP.includes(name) && about !== "", name);
    }
    assert.ok(ADMIN.every((cmd) => COMMANDS.some(([n]) => n === cmd)));

    const dir = tmpDir();
    const brain = new FakeBrain();
    const { app } = personalApp(dir, brain, offlineChatParts(brain));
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
  }
  {
    // one message says a command is off in an app built without its part
    freshHome();
    const said: string[] = [];
    const c = commands(
      said,
      inboxCommands(null, []),
      routineCommands(null),
      appCommands(new Map()),
    );
    for (const cmd of ["/inbox", "/routine", "/telegram", "/discord"])
      await c.run(cmd, WEB_OWNER_CALL);
    assert.deepEqual(
      said,
      ["/inbox", "/routine", "/telegram", "/discord"].map(
        (cmd) => `${cmd} is not available in this app`,
      ),
    );
  }
  {
    // the commands of a built project are the commands of the table and no other
    freshHome();
    const brain = new FakeBrain();
    const personal = personalApp(tmpDir(), brain, offlineChatParts(brain)).project;
    assert.deepEqual(drift(personal.commands.names()), []);
    const users = new Users(path.join(tmpDir(), "users.json"));
    users.add("alice");
    const company = companyApp(users).projects.for("alice", "/work/app");
    assert.deepEqual(drift(company.commands.names()), []); // the apps' rows answer "not available"
  }
  {
    // a command is in one part only
    freshHome();
    const twice = [authCommands(new FakeAuth()), authCommands(new FakeAuth())];
    assert.throws(() => new Commands(twice, async () => {}), /\/login is in two parts/);
  }
  {
    // commands keep the admin rule the help and the failed line in one place
    freshHome();
    const said: string[] = [];
    class Broken extends FakeAuth {
      override async status(): Promise<Record<string, unknown>> {
        throw new Error("boom");
      }
    }
    const c = new Commands(
      [authCommands(new Broken())],
      async (_chat, text) => void said.push(text),
    );
    await c.run("/status", { ...WEB_OWNER_CALL, admin: false });
    await c.run("/nope", WEB_OWNER_CALL);
    await c.run("/status", WEB_OWNER_CALL);
    assert.deepEqual(said, ["/status is for this server's admin", HELP, "/status failed: boom"]);
  }
});

test("test_the_inbox_and_login_say_where_to_fetch", async () => {
  {
    // the inbox states facts and commands add where to fetch
    freshHome();
    const root = tmpDir();
    const make = () => new Inbox(root, new FakeBrain(), () => {});
    const bare = await inboxCommand(make(), "mock");
    assert.ok(
      !bare.includes("Settings") && !bare.includes("VS Code") && !bare.includes("Fetch now"),
    );

    const web: string[] = [];
    await commands(web, inboxCommands(make(), [])).run("/inbox mock", WEB_OWNER_CALL);
    assert.ok(web[0].startsWith(bare) && web[0].endsWith("Fetch now in Settings › Connections."));

    const editor: string[] = [];
    await commands(editor, inboxCommands(make(), [])).run("/inbox mock", {
      ...WEB_OWNER_CALL,
      via: "editor",
    });
    assert.ok(editor[0].startsWith(bare) && editor[0].endsWith("Fetch now with /inbox."));
    assert.ok(!editor[0].includes("Settings"));

    const app: string[] = []; // Telegram and Discord chats have no button either
    const apps = ["telegram", "discord"];
    for (const chat of ["telegram:42", "discord:7"]) {
      await commands(app, inboxCommands(make(), apps)).run("/inbox mock", {
        ...WEB_OWNER_CALL,
        chat,
        via: "app",
      });
    }
    assert.ok(app.every((t) => t.startsWith(bare) && t.endsWith("Fetch now with /inbox.")));
    assert.equal(app.length, 2);

    const typed: string[] = []; // the web UI types into an app's chat too: still no button there
    await commands(typed, inboxCommands(make(), apps)).run("/inbox mock", {
      ...WEB_OWNER_CALL,
      chat: "telegram:42",
    });
    assert.ok(typed[0].endsWith("Fetch now with /inbox."));

    const usage: string[] = []; // a refusal to act is no success: no hint
    await commands(usage, inboxCommands(make(), [])).run("/inbox mock extra", WEB_OWNER_CALL);
    assert.ok(usage[0].startsWith("usage:") && !usage[0].includes("Fetch now"));
  }
  {
    // a login that signed in says where to fetch and one that did not does not
    freshHome();
    const signIn = () =>
      ({ provider: "Google", login: async () => "me@gmail.com", retire() {} }) as unknown as OAuth;
    const inbox = new Inbox(tmpDir(), new FakeBrain(), () => {}, { signIn });
    await inboxCommand(inbox, "gmail client-id GOCSPX-x");
    const said: string[] = [];
    const run = (line: string) =>
      commands(said, inboxCommands(inbox, [])).run(line, WEB_OWNER_CALL);
    await run("/inbox login gmail");
    assert.ok(said[0].startsWith("inbox: signed in to Google as me@gmail.com"), said[0]);
    assert.ok(said[0].endsWith("Fetch now in Settings › Connections."), said[0]);
    await run("/inbox login outlook"); // no Outlook mailbox: the usage, and no hint
    assert.ok(said[1].startsWith("usage:") && !said[1].includes("Fetch now"), said[1]);
    await run("/inbox setup a b"); // setup is gone
    assert.ok(said[2].startsWith("usage:") && !said[2].includes("Fetch now"), said[2]);
  }
});

test("test_commands_answer_elsewhere_refuse_what_is_unknown_and_act_on_sessions_agents_and_memory", async () => {
  {
    // a call may answer somewhere other than the chat
    freshHome();
    const chat: string[] = [];
    const elsewhere: string[] = [];
    const c = new Commands(
      [authCommands(new SignedOut())],
      async (_chat, text) => void chat.push(text),
    );
    await c.run("/logout anthropic", {
      ...WEB_OWNER_CALL,
      say: async (t) => void elsewhere.push(t),
    });
    assert.deepEqual([chat, elsewhere], [[], ["anthropic: signed out"]]);
  }
  {
    // settings refuses an unknown role a bad effort and openai on a writer
    freshHome();
    const p = personalApp(tmpDir(), new FakeBrain()).project;
    const readers = Object.values(Role)
      .filter((r) => !CODER_ROLES.has(r))
      .join(", ");
    const crew = CREW.map((c) => c.name).join(", ");
    assert.equal(
      await typed(p, "/settings nobody opus"),
      `unknown role nobody; roles: ${Object.values(Role).join(", ")}; subagents: ${crew}`,
    );
    assert.equal(
      await typed(p, "/settings tech-lead opus turbo"),
      `effort must be one of ${EFFORTS.join(", ")}`,
    );
    assert.equal(
      await typed(p, "/settings cache soon"),
      "usage: /settings cache 1h | 5m | default (Claude Code's own choice)",
    );
    // openai and google read and never write: not on a coder role, not on a subagent (which may edit)
    const before = JSON.stringify(p.settings.describe());
    for (const name of [...CODER_ROLES, CREW[0].name]) {
      for (const model of ["openai", "google/gemini-4-neon"]) {
        assert.equal(
          await typed(p, `/settings ${name} ${model}`),
          `${model.split("/")[0]} only reads here, it never writes: one of ${readers}`,
          name,
        );
      }
    }
    assert.equal(JSON.stringify(p.settings.describe()), before); // none of the refusals set anything

    assert.match(await typed(p, "/settings tech-lead openai high"), /tech-lead/);
    assert.deepEqual(p.settings.role("tech-lead"), { model: "openai", effort: "high" });
    await typed(p, "/settings tech-lead anthropic/claude-opus-5-5");
    assert.deepEqual(p.settings.role("tech-lead"), { model: "claude-opus-5-5", effort: null });
    assert.equal(
      await typed(p, "/settings tech-lead default"),
      "tech-lead: back to the composer's model",
    );
    assert.deepEqual(p.settings.role("tech-lead"), { model: null, effort: null });
  }
  {
    // new and compact act on the open sessions and delete wipes a feature
    freshHome();
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE }),
      newBrainResult({ sessionId: "s-dev", text: "sure" }),
      newBrainResult({ sessionId: "s-dev", text: "compacted" }),
    );
    const p = personalApp(tmpDir(), brain).project;
    assert.equal(await typed(p, "/new"), "fresh session for nobody (none open)");
    assert.equal(await typed(p, "/compact"), "no open session");

    await p.lobby.say("hi", { chat: "" }).promise;
    await p.orch.waitIdle();
    assert.match(await typed(p, "/compact"), /^compacting .+…$/);
    await p.orch.waitIdle();
    const fresh = await typed(p, "/new");
    assert.match(fresh, /^fresh session for .+/);
    assert.ok(!fresh.includes("nobody"), fresh);
    assert.equal(await typed(p, "/new"), "fresh session for nobody (none open)"); // nothing is left open

    assert.equal(await typed(p, "/delete"), "usage: /delete <feature id>");
    assert.equal(await typed(p, "/delete abc123"), "abc123: wiped");
  }
  // agents copy a template once and names the templates it has
  await withEnv({ LUXEBOTS_HOME: tmpDir() }, async () => {
    const p = personalApp(tmpDir(), new FakeBrain()).project;
    assert.match(
      await typed(p, "/agents copy nobody"),
      /^\/agents failed: no template nobody; templates: /,
    );
    const copied = await typed(p, "/agents copy software-engineer");
    assert.match(
      copied,
      /^copied to .*software-engineer: edit SOUL\.md \/ BEHAVIOR\.md there; it is live now$/,
    );
    assert.match(
      await typed(p, "/agents copy software-engineer"),
      /^\/agents failed: .* already exists; edit it or delete it first$/,
    );
    assert.match(await typed(p, "/agents"), /^templates: \/agents copy </);
  });
  {
    // memory answers by what it holds a graph a repo both or neither
    freshHome();
    const log = new UiLog();
    const repo = path.join(tmpDir(), "repo");
    const graph = new Memory(path.join(tmpDir(), "memory.db"), null);
    const ask = async (g: Memory | null, where: string | null, arg: string): Promise<string> => {
      const out: string[] = [];
      const run = memoryCommands(log, g, where, [])["/memory"];
      await run(arg, { ...WEB_OWNER_CALL, say: async (t) => void out.push(t) });
      return out.join("\n");
    };
    const ON_SERVER = "the agents' memory is on the server here: read and edit it in the web UI";
    const NOT_HERE = "memory is not available here";
    const NO_FILE = (name: string) => `no memory file '${name}' (/memory lists them)`;
    const NO_FILES = "no memory yet: the agents write it as they learn about this project and you";

    // a graph and a repo
    assert.equal(await ask(graph, repo, "rm nofile.md"), NO_FILE("nofile.md"));
    assert.equal(await ask(graph, repo, "rm"), NO_FILE(""));
    assert.equal(await ask(graph, repo, "forget"), "usage: /memory forget <id> [why]");
    assert.equal(await ask(graph, repo, "keep"), "usage: /memory keep <id>");
    assert.equal(await ask(graph, repo, "apply x"), "usage: /memory apply <n>");
    assert.match(await ask(graph, repo, "export"), /^wrote \d+ pages to /);
    assert.equal(await ask(graph, repo, "anything"), graph.human.show("anything"));
    assert.equal(await ask(graph, repo, ""), graph.human.overview()); // no files yet
    mkdirSync(memoryDir(repo), { recursive: true });
    writeFileSync(path.join(memoryDir(repo), "MEMORY.md"), "# index\n");
    const withFiles = await ask(graph, repo, "");
    assert.ok(withFiles.startsWith(graph.human.overview()), withFiles);
    assert.match(
      withFiles,
      /\nthe auto memory's files \(open one to edit it, or \/memory rm it\):\n- \[MEMORY\.md\]\(file:/,
    );

    // a graph and no repo here (a company server)
    assert.equal(await ask(graph, null, "rm file.md"), ON_SERVER);
    assert.equal(await ask(graph, null, "export"), "the vault is not written on a company server");
    assert.equal(await ask(graph, null, ""), graph.human.overview());
    assert.equal(await ask(graph, null, "anything"), graph.human.show("anything"));

    // a repo and no graph
    assert.equal(await ask(null, repo, "anything"), NOT_HERE);
    assert.equal(await ask(null, repo, "rm 3"), NOT_HERE);
    assert.equal(await ask(null, repo, "rm nofile.md"), NO_FILE("nofile.md"));
    assert.match(
      await ask(null, repo, ""),
      /^the agents' memory of this project:\n- \[MEMORY\.md\]\(file:.*\)\nopen one to edit it, or \/memory rm it$/,
    );
    assert.equal(await ask(null, repo, "rm MEMORY.md"), "deleted MEMORY.md");
    assert.equal(await ask(null, repo, ""), NO_FILES);

    // neither
    assert.equal(await ask(null, null, ""), ON_SERVER);
    assert.equal(await ask(null, null, "rm a.md"), ON_SERVER);
    assert.equal(await ask(null, null, "anything"), NOT_HERE);
  }
});
