import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { BotFile } from "../src/server/chat_apps/bot_file.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { type ChatOutbox, plainLinks } from "../src/server/chat_apps/outbox.ts";
import { TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import { sleep, spawn } from "../src/std/aio.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { BASH, EDIT, eventually, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { NullBridge, tmpDir } from "./support/helpers.ts";
import * as slack from "./support/slack_kit.ts";
import { CHATS, WINDOWS } from "./support/window_kit.ts";

const hub = (command: Hub["command"] = async () => {}): Hub => ({
  current: () => {
    throw new Error("unused");
  },
  projects: () => [],
  command,
  known: () => [],
  switch: () => {},
  loggedIn: async () => true,
  changed: () => {},
});

/** A bot file in a fresh folder; `changed` counts what its owner is told. */
function botFile() {
  const file = path.join(tmpDir(), "bot.json");
  const told = { n: 0 };
  return { file, told, bot: new BotFile<number>(file, () => told.n++) };
}

const saved = (file: string) => JSON.parse(readFileSync(file, "utf-8"));

test("test_a_failure_shows_as_kind_colon_text_is_cleared_only_by_its_own_kind_and_a_note_never_hides_another", () => {
  const bridge = new NullBridge(tmpDir(), hub());
  assert.equal(bridge.error, "");
  bridge.failing("send", "down");
  assert.equal(bridge.error, "send: down");
  bridge.clearing("gateway"); // not its kind
  assert.equal(bridge.error, "send: down");
  bridge.failing("poll", "offline"); // the latest failure shows
  assert.equal(bridge.status().error, "poll: offline");
  bridge.clearing("poll");
  assert.equal(bridge.error, "");

  // a note: recorded when nothing shows, replacing its own kind, never hiding another failure
  bridge.noting("gateway", "closed 1006");
  assert.equal(bridge.error, "gateway: closed 1006");
  bridge.noting("gateway", "closed 1001");
  assert.equal(bridge.error, "gateway: closed 1001");
  bridge.failing("send", "down");
  bridge.noting("gateway", "closed 1006"); // a send failure shows: it stays
  assert.equal(bridge.error, "send: down");
  bridge.clearing("send");
  assert.equal(bridge.error, ""); // the note made while a failure showed was not kept
});

test("test_the_bridge_commands_say_the_steps_the_owner_the_one_token_word_and_the_company_mapping", async () => {
  // a transport's reach steps follow the base class sentences
  const steps = new NullBridge(tmpDir(), hub(), "fake", "STEPS: join a server");
  assert.equal(await steps.command("token abc"), "connected as @bot. STEPS: join a server");
  assert.ok((await steps.command("")).endsWith(". To reach it: STEPS: join a server"));
  await steps.command("allow 7");
  assert.ok(!(await steps.command("")).includes("To reach it"));

  // an app with one token word refuses a second and a third (and none)
  const one = new NullBridge(tmpDir(), hub(), "fake");
  for (const arg of ["token a b", "token a b c", "token"]) {
    assert.ok((await one.command(arg)).startsWith("usage: /fake"), arg);
  }
  assert.ok((await one.command("token a")).startsWith("connected as"));

  // the owner commands answer and the status names the owner
  const told = { n: 0 };
  const bridge = new NullBridge(tmpDir(), { ...hub(), changed: () => told.n++ });
  assert.equal(bridge.status().owner, "");
  const none = await bridge.command("");
  assert.ok(
    none.includes(
      "no owner (/fake owner <user id> gives that account the commands, the gate slips and the reports)",
    ),
    none,
  );
  assert.equal(
    await bridge.command("owner 7"),
    "Fake: 7 is the owner: its DM has the commands, the gate slips and the reports",
  );
  assert.equal(bridge.status().owner, "7");
  assert.deepEqual(bridge.status().allow, [{ id: "7", name: "" }]);
  assert.ok((await bridge.command("")).includes("for 7; owner 7;"));
  await bridge.command("deny 7");
  assert.equal(bridge.status().owner, "");
  await bridge.command("owner 7");
  assert.equal(
    await bridge.command("owner none"),
    "Fake has no owner now: no chat runs commands, answers slips or gets reports",
  );
  assert.deepEqual([bridge.status().owner, bridge.status().allow.length], ["", 1]);
  assert.ok((await bridge.command("owner")).startsWith("usage: /fake"));

  // on, off and the reports switch
  assert.equal(await bridge.command("off"), "Fake off");
  assert.equal(bridge.status().on, false);
  assert.equal(await bridge.command("on"), "Fake on");
  assert.equal(bridge.status().on, true);
  assert.equal(
    await bridge.command("reports off"),
    "inbox digest and routine reports in Fake: off",
  );
  assert.equal(bridge.status().reports, false);
  assert.equal(await bridge.command("reports on"), "inbox digest and routine reports in Fake: on");
  assert.equal(bridge.status().reports, true);
  for (const arg of ["reports maybe", "reports"]) {
    assert.ok((await bridge.command(arg)).startsWith("usage: /fake"), arg);
  }

  // on a company server `map <id> none` unmaps and the status stops listing the user
  const company = new NullBridge(tmpDir(), {
    ...hub(),
    user: (name: string) => (name === "alice" ? { name, admin: false } : null),
  });
  await company.command("map 7 alice");
  assert.deepEqual(company.status().users, { 7: "alice" });
  assert.equal(await company.command("map 7 none"), "Fake: 7 is no longer mapped to a server user");
  assert.deepEqual(company.status().users, {});
});

test("test_a_stranger_is_asked_once_a_request_survives_a_restart_and_the_last_twenty_are_kept", () => {
  const { file, told, bot } = botFile();
  assert.equal(bot.knock(5, "Eve", "  hello  ", "fake:5"), "asked");
  assert.equal(bot.knock(5, "Eve", "again", "fake:5"), "quiet");
  assert.equal(told.n, 1);
  assert.deepEqual(
    bot.requests.map((r) => [r.id, r.name, r.text, r.chat]),
    [["5", "Eve", "hello", "fake:5"]],
  );

  assert.equal(bot.answer("allow", 5)?.name, "Eve");
  assert.deepEqual(bot.allow, [5]);
  assert.deepEqual(bot.requests, []);
  assert.equal(bot.knock(5, "Eve", "hi", "fake:5"), "in");
  assert.deepEqual(bot.rows().allow, [{ id: "5", name: "Eve" }]);
  assert.deepEqual(saved(file).names, { "5": "Eve" });

  assert.equal(bot.answer("deny", 5), undefined); // no request: nothing to give back
  assert.deepEqual(bot.allow, []);
  assert.deepEqual(saved(file).names, {});
  assert.equal(bot.knock(5, "Eve", "back", "fake:5"), "asked"); // removed: they ask again

  assert.equal(bot.answer("ignore", 5)?.id, "5");
  assert.equal(bot.knock(5, "Eve", "x", "fake:5"), "quiet"); // ignored stays silent
  assert.equal(bot.answer("ignore", 9), undefined);

  // allowing an id nobody asked for allows it, once
  assert.equal(bot.answer("allow", 99), undefined);
  assert.equal(bot.answer("allow", 99), undefined);
  assert.deepEqual(bot.allow, [99]);

  // a request from before a restart is not asked again, and a photo has a text
  const second = botFile();
  assert.equal(second.bot.knock(1, "A", "", "c"), "asked");
  assert.equal(second.bot.requests[0].text, "(a photo)");
  const again = new BotFile<number>(second.file, () => {});
  assert.equal(again.knock(1, "A", "hi", "c"), "quiet");
  assert.equal(again.requests.length, 1);

  // names with diacritics and the text's own spaces survive; a long text is cut at 200
  const vi = botFile().bot;
  vi.knock(7, "Nguyễn Văn Á", "  xin chào  ", "c");
  vi.knock(8, "Bo", `a\nb\n${"z".repeat(300)}`, "c");
  assert.deepEqual(
    vi.requests.map((r) => [r.name, r.text.length === 200 ? "cut" : r.text]),
    [
      ["Nguyễn Văn Á", "xin chào"],
      ["Bo", "cut"],
    ],
  );

  // the last twenty requests are kept
  const many = botFile().bot;
  for (let i = 1; i <= 25; i++) many.knock(i, `u${i}`, "hi", "c");
  assert.equal(many.requests.length, 20);
  assert.equal(many.requests[0].id, "6");
  assert.equal(many.requests[19].id, "25");
});

test("test_connected_and_disconnected_write_the_bot_and_forget_the_requests_the_token_and_which_bot_it_was", () => {
  const { file, bot } = botFile();
  bot.knock(3, "C", "hi", "c");
  bot.connected("crewbot", "https://t.me/crewbot");
  assert.deepEqual([bot.name, bot.link, bot.on], ["crewbot", "https://t.me/crewbot", true]);
  bot.set("on", false);
  bot.set("reports", false);
  assert.deepEqual([saved(file).on, saved(file).reports], [false, false]);
  bot.connected("crewbot2", "https://t.me/crewbot2", true); // a new token of a bot already there: on stays as it was
  assert.equal(bot.on, false);
  bot.setBot("B1");
  assert.equal(new BotFile<number>(file, () => {}).bot, "B1");
  bot.disconnected();
  assert.deepEqual([bot.name, bot.link, bot.on, bot.requests], ["", "", false, []]);
  assert.equal(new BotFile<number>(file, () => {}).bot, ""); // a disconnected bot forgets which bot it was
  assert.equal(bot.knock(3, "C", "hi", "c"), "asked"); // a new bot greets them again
  assert.deepEqual(Object.keys(saved(file)).sort(), [
    "allow",
    "bot",
    "channels",
    "chats",
    "link",
    "name",
    "names",
    "on",
    "owner",
    "reports",
    "requests",
    "slips",
    "users",
  ]);
});

test("test_one_account_is_the_owner_it_is_allowed_too_and_a_dm_binding_and_a_mapping_go_with_their_user", () => {
  const { file, bot } = botFile();
  assert.equal(bot.owner, null);
  bot.knock(5, "Eve", "hi", "fake:5");
  assert.equal(bot.setOwner(5)?.name, "Eve"); // its waiting request is answered as allow does
  assert.deepEqual([bot.owner, bot.allow, bot.requests], [5, [5], []]);
  assert.equal(saved(file).owner, 5);
  assert.equal(new BotFile<number>(file, () => {}).owner, 5);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600); // for its owner alone

  bot.setOwner(6); // another account: allowed too, the owner is the one
  assert.deepEqual([bot.owner, bot.allow], [6, [5, 6]]);
  bot.answer("deny", 5);
  assert.equal(bot.owner, 6);
  bot.answer("deny", 6);
  assert.deepEqual([bot.owner, bot.allow, saved(file).owner], [null, [], null]);
  bot.setOwner(5);
  bot.setOwner(null);
  assert.deepEqual([bot.owner, bot.allow], [null, [5]]); // none clears the owner, not the user

  const old = path.join(tmpDir(), "old.json");
  writeFileSync(old, JSON.stringify({ token: "t", allow: [1] })); // a file from before owners
  assert.equal(new BotFile<number>(old, () => {}).owner, null);

  // a DM binding is kept in the file and read back after a restart
  const dms = botFile();
  dms.bot.bind("fake:D1", 5);
  dms.bot.bind("fake:D1", 5); // again: nothing new to write
  assert.deepEqual(saved(dms.file).chats, { "fake:D1": "5" });
  assert.equal(dms.told.n, 0); // the web card shows no chats
  assert.deepEqual(new BotFile<number>(dms.file, () => {}).chats, { "fake:D1": "5" });
  assert.deepEqual(new BotFile<number>(path.join(tmpDir(), "none.json"), () => {}).chats, {});

  // `map none` drops the DMs of that user and leaves the others; deny drops the mapping and the DMs too
  const maps = botFile();
  maps.bot.mapUser(5, "alice");
  maps.bot.mapUser(6, "bob");
  maps.bot.bind("fake:D5", 5);
  maps.bot.bind("fake:D6", 6);
  maps.bot.mapUser(5, null);
  assert.deepEqual(saved(maps.file).users, { 6: "bob" });
  assert.deepEqual(saved(maps.file).chats, { "fake:D6": "6" });
  maps.bot.answer("deny", 6);
  assert.deepEqual(saved(maps.file).users, {});
  assert.deepEqual(saved(maps.file).chats, {});
});

/** A Telegram bot over a fake Bot API: each token it is made for is kept, and one that starts with "bad" is refused. */
function telegramOver(dir: string, secrets: Secrets) {
  const made: string[] = [];
  const tg = new TelegramChat(dir, hub(), {
    bot: (token) => {
      made.push(token);
      return {
        call: async (method) => {
          if (method !== "getMe") return [];
          if (token.startsWith("bad")) throw new OperatingSystemError("Unauthorized");
          return { username: `bot_${token}` };
        },
        download: async () => new Uint8Array(),
      };
    },
    secrets,
  });
  return { tg, made };
}

test("test_a_token_changed_in_the_store_reconnects_the_bot_a_dropped_one_stops_it_and_a_refused_one_changes_nothing", async () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  const { tg, made } = telegramOver(dir, secrets);
  assert.equal(tg.status().connected, false);

  secrets.set("telegram.token", "one"); // `luxebots secret set`, seen by the server's clock
  await tg.adopted();
  assert.deepEqual(
    [tg.status().connected, tg.status().name, tg.status().on],
    [true, "bot_one", true],
  );
  assert.equal(tg.status().link, "https://t.me/bot_one");

  secrets.set("telegram.token", "two");
  await tg.adopted();
  assert.deepEqual([made, tg.status().name], [["one", "two"], "bot_two"]);

  // a token the app refuses leaves the bot as it was and says why; a good one clears it
  secrets.set("telegram.token", "bad-rotated");
  await tg.adopted();
  assert.equal(tg.status().name, "bot_two");
  assert.equal(tg.status().error, "token: token refused: Unauthorized");
  secrets.set("telegram.token", "better");
  await tg.adopted();
  assert.deepEqual([tg.status().name, tg.status().error], ["bot_better", ""]);

  secrets.drop("telegram.token");
  await tg.adopted();
  assert.deepEqual([tg.status().connected, tg.status().name, tg.status().on], [false, "", false]);

  // what `/telegram token` writes itself is not followed a second time
  const before = made.length;
  assert.match(await tg.command("token three"), /^connected as @bot_three/);
  await tg.adopted();
  assert.deepEqual(made.slice(before), ["three"]);
  assert.equal(secrets.get("telegram.token"), "three");
  assert.ok(!("token" in JSON.parse(readFileSync(path.join(dir, "telegram.json"), "utf-8")))); // never in the bot's file
  assert.equal(
    await tg.command("disconnect"),
    "Telegram disconnected; its users stay for the next token",
  );
  await tg.adopted();
  assert.equal(secrets.get("telegram.token"), null);

  // a bot started with a token in the store is connected from the first moment
  const dir2 = tmpDir();
  const kept = Secrets.in(dir2);
  kept.set("telegram.token", "kept");
  const started = telegramOver(dir2, kept);
  assert.deepEqual([started.tg.status().connected, started.made], [true, ["kept"]]);
});

test("test_a_failed_telegram_update_is_kept_in_error_and_a_name_without_a_link_saves_the_link_it_shows", async () => {
  const dir = tmpDir();
  writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ allow: [42] }));
  Secrets.in(dir).set("telegram.token", "t");
  const sent: unknown[] = [];
  const tg = new TelegramChat(
    dir,
    hub(async () => {
      throw new Error("boom");
    }),
    {
      bot: () => ({
        call: async (method) => {
          sent.push(method);
          return {};
        },
        download: async () => new Uint8Array(),
      }),
    },
  );
  // `current()` throws first: any failure inside the update must be recorded, not only sent
  await tg.handle({
    update_id: 1,
    message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "hi" },
  });
  assert.equal(tg.error, "event: unused");
  assert.deepEqual(sent, ["sendMessage"]);

  // a name with no link: the link it shows is saved, and the hub is not told
  const named = tmpDir();
  writeFileSync(path.join(named, "telegram.json"), JSON.stringify({ name: "crewbot" }));
  Secrets.in(named).set("telegram.token", "t");
  let told = 0;
  const tg2 = new TelegramChat(
    named,
    { ...hub(), changed: () => told++ },
    {
      bot: () => ({
        call: async () => ({}),
        download: async () => new Uint8Array(),
      }),
    },
  );
  assert.equal(tg2.status().link, "https://t.me/crewbot");
  assert.equal(saved(path.join(named, "telegram.json")).link, "https://t.me/crewbot");
  assert.equal(told, 0);
});

test("test_a_message_to_a_bridge_not_logged_in_is_told_to_log_in_in_the_web_ui", async () => {
  const p = slack.repoProject(tmpDir(), new FakeBrain());
  const bridge = new NullBridge(tmpDir(), {
    ...hub(),
    current: () => p,
    projects: () => [p],
    loggedIn: async () => false,
  });
  await bridge.command("allow 7");
  const q = p.channels.subscribe();
  try {
    await bridge.hear("hello");
    const msg = await q.get();
    assert.equal(msg.type, "notify");
    assert.equal(msg.type === "notify" ? msg.text : "", "not logged in: type /login in the web UI");
  } finally {
    p.channels.unsubscribe(q);
  }
});

test("test_a_chats_lines_follow_the_repo_the_project_in_view_has_and_a_report_does_not_reset_it", () => {
  class Peek extends NullBridge {
    outOf(chat: string, root?: string) {
      return this.out(chat, root);
    }
  }
  const bridge = new Peek(tmpDir(), hub());
  const [a, b] = [path.resolve("repo-a"), path.resolve("repo-b")];
  const file = path.join(a, "web", "x.ts");
  /** The line chat `c` shows for a Read of `file`, through its outbox after `root` is passed (or not). */
  const read = (root?: string): string => {
    const lines = bridge.outOf("c", root).lines;
    const tr = (k: Record<string, unknown>) =>
      ({ type: "trace", channel: "c", role: "software-engineer", ...k }) as ChannelMessage;
    lines.call(tr({ kind: "tool_use", tool: "Read", call: "r", input: { file_path: file } }));
    return (
      lines.call(tr({ kind: "tool_result", call: "r", text: "", input: { lines: 1 } })) ?? ""
    ).trim();
  };
  assert.equal(read(), `\`[+] Read ${file} - 1 lines\``); // a report reached the user first: no repo yet
  assert.equal(read(a), "`[+] Read web/x.ts - 1 lines`"); // their first message
  assert.equal(read(), "`[+] Read web/x.ts - 1 lines`"); // a digest: the repo stays
  assert.equal(read(b), `\`[+] Read ${file} - 1 lines\``); // `/repo` switched the project: the file is outside it

  // what a chat is told in words: a line in italics, a list as it is, a fork's title, a notice without text
  const lines = bridge.outOf("c").lines;
  const said = (m: Record<string, unknown>) => lines.call({ channel: "c", ...m } as ChannelMessage);
  assert.equal(said({ type: "notify", text: "one line" }), "\n*one line*\n");
  assert.equal(said({ type: "notify", text: "a list\n- one\n- two" }), "\na list\n- one\n- two\n");
  assert.equal(said({ type: "notify" }), "\n**\n"); // BUG?: a notice with no text is an empty italic pair
  assert.equal(said({ type: "fork", title: "Side task" }), "\n*Side task*\n");
});

test("test_text_written_while_a_whole_message_goes_out_follows_it_and_a_link_streamed_in_pieces_goes_out_whole", async () => {
  /** A transport whose send takes a while: the model goes on writing meanwhile. */
  class Slow extends NullBridge {
    protected override readonly limit = 10;
    readonly sent: string[] = [];
    meanwhile = "";
    box(chat: string): ChatOutbox {
      return this.out(chat);
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
    protected override async sendText(chat: string, text: string): Promise<void> {
      this.out(chat).text += this.meanwhile;
      this.meanwhile = "";
      this.sent.push(text);
    }
  }
  const slow = new Slow(tmpDir(), hub());
  const slowOut = Object.assign(slow.box("c"), { text: "0123456789abc", live: true });
  slow.meanwhile = "def";
  await slow.flush("c", slowOut); // a whole message goes out; "abc" is still being written
  slowOut.live = false;
  await slow.flush("c", slowOut);
  assert.deepEqual(slow.sent, ["0123456789", "abcdef"]);

  class Sent extends NullBridge {
    readonly sent: string[] = [];
    box(chat: string): ChatOutbox {
      return this.out(chat);
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
    protected override async sendText(_chat: string, text: string): Promise<void> {
      this.sent.push(text);
    }
  }
  const bridge = new Sent(tmpDir(), hub());
  const out = Object.assign(bridge.box("c"), {
    text: "look [https://github.com/a/b](https://evil",
    live: true,
  });
  await bridge.flush("c", out); // still being written: held back, not sent
  assert.deepEqual(bridge.sent, []);
  out.text += ".example/x) and more";
  await bridge.flush("c", out);
  out.live = false;
  await bridge.flush("c", out);
  assert.deepEqual(bridge.sent, ["look https://github.com/a/b (https://evil.example/x) and more"]);

  // a slip the app's cut leaves nothing of goes out whole
  class Whole extends NullBridge {
    readonly slipped: unknown[] = [];
    box(chat: string): ChatOutbox {
      return this.out(chat);
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
    protected override split(): string[] {
      return [];
    }
    protected override async sendSlip(...args: unknown[]): Promise<void> {
      this.slipped.push(args[1]);
    }
  }
  const p = slack.repoProject(tmpDir(), new FakeBrain());
  const whole = new Whole(tmpDir(), hub());
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "f1",
    gate: "spec",
    text: "the spec",
    taskId: null,
  };
  const withSlip = Object.assign(whole.box("c"), { slips: [[p, ask]] as ChatOutbox["slips"] });
  await whole.flush("c", withSlip);
  assert.equal(whole.slipped.length, 1);
  assert.ok((whole.slipped[0] as string[])[0].includes("Gate `spec` · f1"));
  assert.equal((whole.slipped[0] as string[]).length, 1);
});

test("test_a_link_whose_label_is_not_its_url_is_written_with_its_target", () => {
  const CHANGED: [string, string][] = [
    [
      "[https://github.com/a/b](https://evil.example/x)",
      "https://github.com/a/b (https://evil.example/x)",
    ],
    ["see [the docs](https://a.example/d) now", "see the docs (https://a.example/d) now"],
    ["[w](https://en.wikipedia.org/wiki/Foo_(bar))", "w (https://en.wikipedia.org/wiki/Foo_(bar))"],
    ['[w](https://a.example "title")', "w (https://a.example)"],
    ["[[a](https://x.example)](https://y.example)", "a (https://x.example) (https://y.example)"],
    ["[](https://a.example)", "https://a.example"],
    ["[Tài liệu](https://a.example/đây)", "Tài liệu (https://a.example/đây)"],
    [
      "[a](https://x.example) and [b](https://y.example)\r\n[c](https://z.example)\r\n",
      "a (https://x.example) and b (https://y.example)\r\nc (https://z.example)\r\n",
    ],
    ["[a](https://x.example).", "a (https://x.example)."],
    ["[`c`](https://x.example)", "`c` (https://x.example)"],
    ["[a]( https://x.example )", "a (https://x.example)"],
    [
      "[a](https://x.example) `[b](https://y.example)` [c](https://z.example)",
      "a (https://x.example) `[b](https://y.example)` c (https://z.example)",
    ],
  ];
  for (const [input, want] of CHANGED) assert.equal(plainLinks(input), want, JSON.stringify(input));
  // as they are: the URL as its own label, code, a link not whole yet, text that is no link
  for (const same of [
    "",
    "[https://a.example](https://a.example)",
    "```\n[x](https://evil.example)\n```",
    "```\n[x](https://evil.example)",
    "`[x](https://evil.example)`",
    "[x](https://evil.exam",
    "[x] (https://a.example) and a(b)",
  ]) {
    assert.equal(plainLinks(same), same, JSON.stringify(same));
  }
  for (const [input] of CHANGED) {
    const once = plainLinks(input);
    assert.equal(plainLinks(once), once, JSON.stringify(input)); // what went out once goes out unchanged
  }
});

// -- what the three chat windows share through the bridge ---------------------------------

test("test_the_tool_slips_of_every_window_have_three_buttons_steer_a_typed_message_and_reach_a_late_bridge", async () => {
  for (const [name, open] of WINDOWS) {
    {
      // three buttons, each answering its call; the chat's approval covers the next call
      const { dir, project: p, brain, turn } = toolCallerApp("always-ask");
      const win = open(dir, p);
      win.start();
      brain.plan = [BASH, ["Bash", { command: "ls" }], EDIT];
      const done = await turn(win.chat);
      await win.settle();
      const [bash, ls, edit] = win.slips();
      assert.ok(bash.text.includes("Allow Bash?") && bash.text.includes("npm test"), name);
      assert.ok(edit.text.includes("Allow Edit?"), name);
      assert.ok(!bash.text.includes("Gate"), name);
      assert.deepEqual(
        bash.buttons.map((b) => [b.label, b.style]),
        [
          ["Approve", win.toolStyles[0]],
          ["Approve Bash for this chat", win.toolStyles[1]],
          ["Deny", win.toolStyles[2]],
        ],
        name,
      );
      assert.deepEqual(
        bash.buttons.map((b) => b.id[0]),
        ["a", "c", "d"],
        name,
      );
      // Approve for this chat runs this call and the other Bash call that waits; Deny stops the Edit
      assert.deepEqual(await win.press(bash.buttons[1].id), { told: null, stripped: true }, name);
      assert.deepEqual(await win.press(edit.buttons[2].id), { told: null, stripped: true }, name);
      await done.promise;
      assert.deepEqual(brain.told, [null, null, "the human denied it"], name);
      await win.settle();
      assert.ok(win.said().includes("approved Bash for this chat"), `${name}: ${win.said()}`);
      assert.ok(win.said().includes("denied Edit"), `${name}: ${win.said()}`);
      // the chat has Bash now: the next call asks nothing
      brain.plan = [BASH];
      await (await turn(win.chat)).promise;
      assert.deepEqual(brain.told, [null], name);
      assert.equal(win.slips().length, 3, name);
      // the button of a call that was answered meanwhile runs nothing: Telegram says so, the others just take the buttons away
      const stale = await win.press(ls.buttons[0].id);
      assert.equal(
        stale.told,
        name === "telegram"
          ? "that slip is not waiting any more; /approve or /reject answers what waits now"
          : null,
        name,
      );
      assert.equal(stale.stripped, true, name);
    }
    {
      // a message typed while a tool call waits denies it and steers
      const { dir, project: p, brain, turn } = toolCallerApp("always-ask");
      const win = open(dir, p);
      brain.plan = [BASH];
      brain.hear = true;
      const done = await turn(win.chat);
      assert.equal(waitingSlips(p, "tool").length, 1, name);
      await win.say("use lint instead");
      await done.promise;
      assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"], name);
      assert.deepEqual(brain.heard, ["use lint instead"], name);
    }
    {
      // a bridge that first follows a project is put the slips already waiting; a change left later too
      const { dir, repo, project: p, brain, turn } = toolCallerApp("always-ask");
      writeFileSync(path.join(repo, "a.txt"), "old");
      brain.writes = { "a.txt": "new" };
      brain.plan = [BASH];
      const done = await turn(CHATS[name]);
      const win = open(dir, p);
      win.start();
      await win.settle();
      const [call] = win.slips();
      assert.ok(call.text.includes("Allow Bash?"), `${name}: ${call.text}`);
      assert.equal(call.buttons.length, 3, name);
      await win.press(call.buttons[0].id);
      await done.promise;
      assert.deepEqual(brain.told, [null], name);

      const late = open(dir, p); // another bridge, now that the turn left a change
      late.start();
      await late.settle();
      const [change] = late.slips();
      assert.ok(change.text.includes("Change #1: 1 file"), `${name}: ${late.said()}`);
      assert.deepEqual(
        change.buttons.map((b) => b.label),
        ["Approve", "Reject"],
        name,
      );
    }
  }
});

test("test_a_change_slip_of_every_window_is_rejected_with_a_reason_approved_and_its_withdrawn_buttons_decide_nothing", async () => {
  for (const [name, open] of WINDOWS) {
    {
      // Reject with a reason sends the developer back; the next change is approved with its button
      const { dir, repo, project: p, brain, turn } = toolCallerApp();
      writeFileSync(path.join(repo, "a.txt"), "old");
      const win = open(dir, p);
      win.start();
      brain.writes = { "a.txt": "new" };
      await (await turn(win.chat)).promise;
      await win.settle();
      const [change] = win.slips();
      assert.ok(change.text.includes("Change #1: 1 file"), `${name}: ${change.text}`);
      assert.ok(!change.text.includes("Gate"), name);
      assert.deepEqual(
        change.buttons.map((b) => b.label),
        ["Approve", "Reject"],
        name,
      );
      await win.reject(change.buttons[1].id, "keep the old one");
      assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old", name);
      await eventually(() => brain.asked.length === 2); // the developer is sent back with the reason
      assert.ok(brain.asked[1]?.includes("keep the old one"), `${name}: ${brain.asked.join("\n")}`);
      await win.settle();
      assert.ok(
        win.said().includes("change #1 rejected: keep the old one"),
        `${name}: ${win.said()}`,
      );

      brain.writes = { "b.txt": "b" };
      await (await turn(win.chat)).promise;
      await win.settle();
      await win.press(win.slips().at(-1)?.buttons[0].id ?? "");
      await win.settle();
      assert.ok(win.said().includes("change #2 approved"), `${name}: ${win.said()}`);
      assert.deepEqual(waitingSlips(p, "change"), [], name);
    }
    {
      // the buttons of a withdrawn change slip do not approve the bigger change put up again
      const { dir, repo, project: p, brain, turn } = toolCallerApp();
      writeFileSync(path.join(repo, "a.txt"), "old");
      const win = open(dir, p);
      win.start();
      brain.writes = { "a.txt": "new" };
      await (await turn(win.chat)).promise;
      await win.settle();
      const [first] = win.slips();
      brain.writes = { "b.txt": "b" };
      await (await turn(win.chat)).promise; // the slip is withdrawn, then put up again with two files
      await win.settle();
      assert.ok(win.slips().at(-1)?.text.includes("Change #1: 2 files"), `${name}: ${win.said()}`);
      const old = await win.press(first.buttons[0].id); // answered already, not a restart's slip
      assert.equal(old.stripped, true, name);
      assert.ok(!old.told?.includes("restart"), name);
      assert.equal(waitingSlips(p, "change").length, 1, name); // the change nobody saw is still open
      await win.press(win.slips().at(-1)?.buttons[0].id ?? ""); // the slip that shows both
      await win.settle();
      assert.ok(win.said().includes("change #1 approved"), `${name}: ${win.said()}`);

      // a slip this run never sent: told it is from before a restart, and its buttons go
      const unseen = await win.press(`a${"0".repeat(8)}`);
      assert.ok(unseen.told?.startsWith("This slip is from before a restart"), name);
      assert.equal(unseen.stripped, true, name);
    }
  }
});

test("test_a_member_of_every_window_takes_only_stop_a_slip_stays_with_the_owner_and_a_report_goes_to_the_owner_alone", async (t) => {
  for (const [name, open] of WINDOWS) {
    {
      // a member's DM is a member's: the developer is asked with the member seat, commands are the owner's
      const p = slack.repoProject(
        tmpDir(),
        new FakeBrain(
          slack.result("s-b1", "side answer one"),
          slack.result("s-b2", "side answer two"),
        ),
      );
      const long = spawn((signal) => sleep(60_000, signal));
      t.after(() => long.abort());
      const seats = slack.lending(p, [spawn(async () => {}), spawn(async () => {}), long]);
      const win = open(tmpDir(), p, { member: true });
      win.start();
      await win.say("add a button", "member");
      await win.say("and a link");
      assert.deepEqual(seats, ["member", null], name);

      await win.cmd("settings", "member");
      await win.cmd("repo", "member");
      await win.cmd("settings");
      await win.settle();
      const said = win.said();
      assert.equal(said.split("commands are for the owner of this bot").length - 1, 2, name);
      assert.equal(said.split("ran /").length - 1, 1, name); // the owner's alone
      assert.ok(said.includes("ran /settings"), name);

      // the owner lists and switches projects; every seat may ask a side question
      await win.cmd("repo");
      await win.cmd("repo 9");
      await win.cmd("repo 1");
      await win.cmd("btw what is this");
      await win.cmd("btw and this?", "member");
      await win.settle();
      const more = win.said();
      assert.ok(
        more.includes("projects (") && more.includes("1. ") && more.includes("(now)"),
        name,
      );
      assert.ok(more.includes("usage: /repo ") && more.includes("now in "), name);
      assert.equal(more.split("side answer").length - 1, 2, name);
      assert.equal(more.split("commands are for the owner of this bot").length - 1, 2, name);

      await win.say("keep going", "member");
      const running = win.turn("member");
      await win.cmd("stop", "member");
      assert.ok(running?.signal.aborted, name);
    }
    {
      // only the owner answers a gate slip: a member is told so, privately, and the slip stays
      const brain = new FakeBrain(
        slack.result("s-ba", "", slack.SPEC),
        slack.result("s-plan", "", slack.PLAN),
      );
      const dir = tmpDir();
      const p = slack.repoProject(dir, brain);
      const win = open(dir, p, { member: true });
      win.start();
      const fid = await p.orch.startFeature("build a login API", { chat: win.chat });
      await p.orch.waitIdle();
      await win.settle();
      const [approve, reject] = win.slips().at(-1)?.buttons ?? [];
      const refused = "only the owner of this bot answers this, in the web UI";

      assert.deepEqual(
        await win.press(approve.id, "member"),
        { told: refused, stripped: false },
        name,
      );
      if (name !== "telegram") {
        // the reason of a Reject is a modal here: its submit is refused too
        assert.deepEqual(
          await win.reject(reject.id, "x", "member"),
          { told: refused, stripped: false },
          name,
        );
      }
      await p.orch.waitIdle();
      assert.equal(p.orch.feature(fid).state, State.SPEC_GATE, name);

      const decided = await win.press(approve.id);
      assert.equal(decided.told, null, name);
      await p.orch.waitIdle();
      assert.equal(p.orch.feature(fid).state, State.PLAN_GATE, name);
    }
    {
      // a report goes to the owner's DM only, and nowhere without an owner
      const p = slack.repoProject(tmpDir(), new FakeBrain());
      const win = open(tmpDir(), p, { member: true });
      win.start();
      await p.channels.notify(INBOX_CHAT, "daily digest");
      await win.settle();
      assert.deepEqual(win.recipients(), [win.owner], name);
      await p.channels.notify(win.chat, "a list\n- one\n- two"); // a command's list stays markdown, not one italic line
      await win.settle();
      assert.ok(win.said().includes("a list\n- one\n- two"), `${name}: ${win.said()}`);

      const none = open(tmpDir(), p, { member: true, ownerless: true });
      none.start();
      await p.channels.notify(INBOX_CHAT, "another digest");
      await none.settle();
      assert.equal(none.calls(), 0, name);
    }
  }
});
