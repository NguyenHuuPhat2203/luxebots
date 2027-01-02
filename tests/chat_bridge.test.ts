import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { ChannelMessage, SlipMessage } from "../src/core/wire.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { BotFile } from "../src/server/chat_apps/bot_file.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { type ChatOutbox, plainLinks } from "../src/server/chat_apps/outbox.ts";
import { type BotApi, TelegramChat } from "../src/server/chat_apps/telegram_chat.ts";
import type { Project } from "../src/server/project.ts";
import { sleep, startTask } from "../src/std/aio.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import type { Json } from "../src/std/values.ts";
import { BASH, EDIT, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { eventually, NullBridge, temporaryFolder } from "./support/helpers.ts";
import { PLAN, result, SPEC } from "./support/scripts.ts";
import * as slack from "./support/slack_kit.ts";
import { CHATS, WINDOWS } from "./support/window_kit.ts";

const hub = (command: Hub["command"] = async () => {}): Hub => ({
  currentProject: (): Project => {
    throw new Error("unused");
  },
  projects: (): Project[] => [],
  command,
  knownRepos: (): string[] => [],
  switchRepo: (): void => {},
  loggedIn: async (): Promise<boolean> => true,
  changed: (): void => {},
});

interface BotFileFixture {
  file: string;
  told: { count: number };
  bot: BotFile<number>;
}

function botFile(): BotFileFixture {
  const file = path.join(temporaryFolder(), "bot.json");
  const told = { count: 0 };
  return { file, told, bot: new BotFile<number>(file, () => told.count++) };
}

const saved = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, "utf-8"));

test("test_a_failure_shows_as_kind_colon_text_is_cleared_only_by_its_own_kind_and_a_note_never_hides_another", () => {
  const bridge = new NullBridge({ root: temporaryFolder(), hub: hub() });
  assert.equal(bridge.error, "");
  bridge.reportFailure("send", "down");
  assert.equal(bridge.error, "send: down");
  bridge.clearFailure("gateway");
  assert.equal(bridge.error, "send: down");
  bridge.reportFailure("poll", "offline");
  assert.equal(bridge.status().error, "poll: offline");
  bridge.clearFailure("poll");
  assert.equal(bridge.error, "");

  bridge.reportNote("gateway", "closed 1006");
  assert.equal(
    bridge.error,
    "gateway: closed 1006",
    "a note: recorded when nothing shows, replacing its own kind, never hiding another failure",
  );
  bridge.reportNote("gateway", "closed 1001");
  assert.equal(bridge.error, "gateway: closed 1001");
  bridge.reportFailure("send", "down");
  bridge.reportNote("gateway", "closed 1006");
  assert.equal(bridge.error, "send: down");
  bridge.clearFailure("send");
  assert.equal(bridge.error, "", "the note made while a failure showed was not kept");
});

test("test_the_bridge_commands_say_the_steps_the_owner_the_one_token_word_and_the_company_mapping", async () => {
  const steps = new NullBridge({
    root: temporaryFolder(),
    hub: hub(),
    reachText: "STEPS: join a server",
  });
  assert.equal(
    await steps.command("token abc"),
    "connected as @bot. STEPS: join a server",
    "a transport's reach steps follow the base class sentences",
  );
  assert.ok((await steps.command("")).endsWith(". To reach it: STEPS: join a server"));
  await steps.command("allow 7");
  assert.ok(!(await steps.command("")).includes("To reach it"));

  const one = new NullBridge({ root: temporaryFolder(), hub: hub() });
  for (const arg of ["token a b", "token a b c", "token"]) {
    assert.ok((await one.command(arg)).startsWith("usage: /fake"), arg);
  }
  assert.ok((await one.command("token a")).startsWith("connected as"));

  const told = { count: 0 };
  const bridge = new NullBridge({
    root: temporaryFolder(),
    hub: { ...hub(), changed: () => told.count++ },
  });
  assert.equal(
    bridge.status().owner,
    "",
    "the owner commands answer and the status names the owner",
  );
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

  assert.equal(await bridge.command("off"), "Fake off", "on, off and the reports switch");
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

  const company = new NullBridge({
    root: temporaryFolder(),
    hub: {
      ...hub(),
      serverUser: (name: string) => (name === "alice" ? { name, admin: false } : null),
    },
  });
  await company.command("map 7 alice");
  assert.deepEqual(
    company.status().users,
    { 7: "alice" },
    "on a company server `map <id> none` unmaps and the status stops listing the user",
  );
  assert.equal(await company.command("map 7 none"), "Fake: 7 is no longer mapped to a server user");
  assert.deepEqual(company.status().users, {});
});

test("test_a_stranger_is_asked_once_a_request_survives_a_restart_and_the_last_twenty_are_kept", () => {
  const { file, told, bot } = botFile();
  assert.equal(bot.admitOrRequest(5, "Eve", "  hello  ", "fake:5"), "asked");
  assert.equal(bot.admitOrRequest(5, "Eve", "again", "fake:5"), "quiet");
  assert.equal(told.count, 1);
  assert.deepEqual(
    bot.requests.map((r) => [r.id, r.name, r.text, r.chat]),
    [["5", "Eve", "hello", "fake:5"]],
  );

  assert.equal(bot.answer("allow", 5)?.name, "Eve");
  assert.deepEqual(bot.allow, [5]);
  assert.deepEqual(bot.requests, []);
  assert.equal(bot.admitOrRequest(5, "Eve", "hi", "fake:5"), "in");
  assert.deepEqual(bot.peopleView().allow, [{ id: "5", name: "Eve" }]);
  assert.deepEqual(saved(file).names, { "5": "Eve" });

  assert.equal(bot.answer("deny", 5), undefined, "no request: nothing to give back");
  assert.deepEqual(bot.allow, []);
  assert.deepEqual(saved(file).names, {});
  assert.equal(bot.admitOrRequest(5, "Eve", "back", "fake:5"), "asked", "removed: they ask again");

  assert.equal(bot.answer("ignore", 5)?.id, "5");
  assert.equal(bot.admitOrRequest(5, "Eve", "x", "fake:5"), "quiet", "ignored stays silent");
  assert.equal(bot.answer("ignore", 9), undefined);

  assert.equal(
    bot.answer("allow", 99),
    undefined,
    "allowing an id nobody asked for allows it, once",
  );
  assert.equal(bot.answer("allow", 99), undefined);
  assert.deepEqual(bot.allow, [99]);

  const second = botFile();
  assert.equal(
    second.bot.admitOrRequest(1, "A", "", "c"),
    "asked",
    "a request from before a restart is not asked again, and a photo has a text",
  );
  assert.equal(second.bot.requests[0].text, "(a photo)");
  const again = new BotFile<number>(second.file, () => {});
  assert.equal(again.admitOrRequest(1, "A", "hi", "c"), "quiet");
  assert.equal(again.requests.length, 1);

  const diacriticsBot = botFile().bot;
  diacriticsBot.admitOrRequest(7, "Nguyễn Văn Á", "  xin chào  ", "c");
  diacriticsBot.admitOrRequest(8, "Bo", `a\nb\n${"z".repeat(300)}`, "c");
  assert.deepEqual(
    diacriticsBot.requests.map((r) => [r.name, r.text.length === 200 ? "cut" : r.text]),
    [
      ["Nguyễn Văn Á", "xin chào"],
      ["Bo", "cut"],
    ],
    "names with diacritics and the text's own spaces survive; a long text is cut at 200",
  );

  const many = botFile().bot;
  for (let i = 1; i <= 25; i++) many.admitOrRequest(i, `u${i}`, "hi", "c");
  assert.equal(many.requests.length, 20, "a full list refuses the newcomer");
  assert.equal(many.requests[0].id, "1");
  assert.equal(many.requests[19].id, "20");
  assert.equal(many.admitOrRequest(21, "u21", "hi", "c"), "quiet");
  many.answer("deny", 1);
  assert.equal(many.admitOrRequest(21, "u21", "hi", "c"), "asked", "asked once a place is free");
});

test("test_connected_and_disconnected_write_the_bot_and_forget_the_requests_the_token_and_which_bot_it_was", () => {
  const { file, bot } = botFile();
  bot.admitOrRequest(3, "C", "hi", "c");
  bot.connected("crewbot", "https://t.me/crewbot");
  assert.deepEqual([bot.name, bot.link, bot.isOn], ["crewbot", "https://t.me/crewbot", true]);
  bot.turn("on", { isOn: false });
  bot.turn("reports", { isOn: false });
  assert.deepEqual([saved(file).on, saved(file).reports], [false, false]);
  bot.reconnected("crewbot2", "https://t.me/crewbot2");
  assert.equal(bot.isOn, false);
  bot.setBot("B1");
  assert.equal(new BotFile<number>(file, () => {}).bot, "B1");
  bot.disconnected();
  assert.deepEqual([bot.name, bot.link, bot.isOn, bot.requests], ["", "", false, []]);
  assert.equal(
    new BotFile<number>(file, () => {}).bot,
    "",
    "a disconnected bot forgets which bot it was",
  );
  assert.equal(bot.admitOrRequest(3, "C", "hi", "c"), "asked", "a new bot greets them again");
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
  bot.admitOrRequest(5, "Eve", "hi", "fake:5");
  assert.equal(bot.setOwner(5)?.name, "Eve", "its waiting request is answered as allow does");
  assert.deepEqual([bot.owner, bot.allow, bot.requests], [5, [5], []]);
  assert.equal(saved(file).owner, 5);
  assert.equal(new BotFile<number>(file, () => {}).owner, 5);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o777, 0o600, "for its owner alone");

  bot.setOwner(6);
  assert.deepEqual([bot.owner, bot.allow], [6, [5, 6]]);
  bot.answer("deny", 5);
  assert.equal(bot.owner, 6);
  bot.answer("deny", 6);
  assert.deepEqual([bot.owner, bot.allow, saved(file).owner], [null, [], null]);
  bot.setOwner(5);
  bot.setOwner(null);
  assert.deepEqual([bot.owner, bot.allow], [null, [5]], "none clears the owner, not the user");

  const old = path.join(temporaryFolder(), "old.json");
  writeFileSync(old, JSON.stringify({ token: "t", allow: [1] }));
  assert.equal(new BotFile<number>(old, () => {}).owner, null);

  const dms = botFile();
  dms.bot.bind("fake:D1", 5);
  dms.bot.bind("fake:D1", 5);
  assert.deepEqual(
    saved(dms.file).chats,
    { "fake:D1": "5" },
    "a DM binding is kept in the file and read back after a restart",
  );
  assert.equal(dms.told.count, 0, "the web card shows no chats");
  assert.deepEqual(new BotFile<number>(dms.file, () => {}).chats, { "fake:D1": "5" });
  assert.deepEqual(
    new BotFile<number>(path.join(temporaryFolder(), "none.json"), () => {}).chats,
    {},
  );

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

interface TelegramFixture {
  telegram: TelegramChat;
  made: string[];
}

function telegramOver(folder: string, secrets: Secrets): TelegramFixture {
  const made: string[] = [];
  const telegram = new TelegramChat(folder, hub(), {
    bot: (token: string): BotApi => {
      made.push(token);
      return {
        call: async (method: string): Promise<unknown> => {
          if (method !== "getMe") return [];
          if (token.startsWith("bad")) throw new SystemFailureError("Unauthorized");
          return { username: `bot_${token}` };
        },
        download: async (): Promise<Uint8Array> => new Uint8Array(),
      };
    },
    secrets,
  });
  return { telegram, made };
}

test("test_a_token_changed_in_the_store_reconnects_the_bot_a_dropped_one_stops_it_and_a_refused_one_changes_nothing", async () => {
  const folder = temporaryFolder();
  const secrets = Secrets.inHome(folder);
  const { telegram, made } = telegramOver(folder, secrets);
  assert.equal(telegram.status().connected, false);

  secrets.set("telegram.token", "one");
  await telegram.adopted();
  assert.deepEqual(
    [telegram.status().connected, telegram.status().name, telegram.status().on],
    [true, "bot_one", true],
  );
  assert.equal(telegram.status().link, "https://t.me/bot_one");

  secrets.set("telegram.token", "two");
  await telegram.adopted();
  assert.deepEqual([made, telegram.status().name], [["one", "two"], "bot_two"]);

  secrets.set("telegram.token", "bad-rotated");
  await telegram.adopted();
  assert.equal(
    telegram.status().name,
    "bot_two",
    "a token the app refuses leaves the bot as it was and says why; a good one clears it",
  );
  assert.equal(telegram.status().error, "token: token refused: Unauthorized");
  secrets.set("telegram.token", "better");
  await telegram.adopted();
  assert.deepEqual([telegram.status().name, telegram.status().error], ["bot_better", ""]);

  secrets.drop("telegram.token");
  await telegram.adopted();
  assert.deepEqual(
    [telegram.status().connected, telegram.status().name, telegram.status().on],
    [false, "", false],
  );

  const before = made.length;
  assert.match(
    await telegram.command("token three"),
    /^connected as @bot_three/,
    "what `/telegram token` writes itself is not followed a second time",
  );
  await telegram.adopted();
  assert.deepEqual(made.slice(before), ["three"]);
  assert.equal(secrets.get("telegram.token"), "three");
  assert.ok(
    !("token" in JSON.parse(readFileSync(path.join(folder, "telegram.json"), "utf-8"))),
    "never in the bot's file",
  );
  assert.equal(
    await telegram.command("disconnect"),
    "Telegram disconnected; its users stay for the next token",
  );
  await telegram.adopted();
  assert.equal(secrets.get("telegram.token"), null);

  const keptFolder = temporaryFolder();
  const kept = Secrets.inHome(keptFolder);
  kept.set("telegram.token", "kept");
  const started = telegramOver(keptFolder, kept);
  assert.deepEqual(
    [started.telegram.status().connected, started.made],
    [true, ["kept"]],
    "a bot started with a token in the store is connected from the first moment",
  );
});

test("test_a_failed_telegram_update_is_kept_in_error_and_a_name_without_a_link_saves_the_link_it_shows", async () => {
  const folder = temporaryFolder();
  writeFileSync(path.join(folder, "telegram.json"), JSON.stringify({ allow: [42] }));
  Secrets.inHome(folder).set("telegram.token", "t");
  const sent: unknown[] = [];
  const telegram = new TelegramChat(
    folder,
    hub(async () => {
      throw new Error("boom");
    }),
    {
      bot: () => ({
        call: async (method: string): Promise<unknown> => {
          sent.push(method);
          return {};
        },
        download: async (): Promise<Uint8Array> => new Uint8Array(),
      }),
    },
  );
  await telegram.handle({
    update_id: 1,
    message: { chat: { id: 42, type: "private" }, from: { id: 42 }, text: "hi" },
  });
  assert.equal(
    telegram.error,
    "event: unused",
    "`current()` throws first: any failure inside the update must be recorded, not only sent",
  );
  assert.deepEqual(sent, ["sendMessage"]);

  const named = temporaryFolder();
  writeFileSync(path.join(named, "telegram.json"), JSON.stringify({ name: "crewbot" }));
  Secrets.inHome(named).set("telegram.token", "t");
  let told = 0;
  const namedTelegram = new TelegramChat(
    named,
    { ...hub(), changed: () => told++ },
    {
      bot: () => ({
        call: async () => ({}),
        download: async (): Promise<Uint8Array> => new Uint8Array(),
      }),
    },
  );
  assert.equal(namedTelegram.status().link, "https://t.me/crewbot");
  assert.equal(saved(path.join(named, "telegram.json")).link, "https://t.me/crewbot");
  assert.equal(told, 0);
});

test("test_a_message_to_a_bridge_not_logged_in_is_told_to_log_in_in_the_web_ui", async () => {
  const project = slack.repoProject(temporaryFolder(), new FakeBrain());
  const bridge = new NullBridge({
    root: temporaryFolder(),
    hub: {
      ...hub(),
      currentProject: () => project,
      projects: () => [project],
      loggedIn: async () => false,
    },
  });
  await bridge.command("allow 7");
  const subscription = project.channels.subscribe();
  try {
    await bridge.hear("hello");
    const message = await subscription.get();
    assert.equal(message.type, "notify");
    assert.equal(
      message.type === "notify" ? message.text : "",
      "not logged in: type /login in the web UI",
    );
  } finally {
    project.channels.unsubscribe(subscription);
  }
});

test("test_a_chats_lines_follow_the_repo_the_project_in_view_has_and_a_report_does_not_reset_it", () => {
  class Peek extends NullBridge {
    override outboxOf(chat: string, root?: string): ChatOutbox {
      return super.outboxOf(chat, root);
    }
  }
  const bridge = new Peek({ root: temporaryFolder(), hub: hub() });
  const [repoA, repoB] = [path.resolve("repo-a"), path.resolve("repo-b")];
  const file = path.join(repoA, "web", "x.ts");
  const read = (root?: string): string => {
    const lines = bridge.outboxOf("c", root).lines;
    const traceMessage = (fields: Json): ChannelMessage =>
      ({ type: "trace", channel: "c", role: "software-engineer", ...fields }) as ChannelMessage;
    lines.textOf(
      traceMessage({ kind: "tool_use", tool: "Read", call: "r", input: { file_path: file } }),
    );
    return (
      lines.textOf(
        traceMessage({ kind: "tool_result", call: "r", text: "", input: { lines: 1 } }),
      ) ?? ""
    ).trim();
  };
  assert.equal(
    read(),
    `\`[+] Read ${file} - 1 lines\``,
    "a report reached the user first: no repo yet",
  );
  assert.equal(read(repoA), "`[+] Read web/x.ts - 1 lines`", "their first message");
  assert.equal(read(), "`[+] Read web/x.ts - 1 lines`", "a digest: the repo stays");
  assert.equal(
    read(repoB),
    `\`[+] Read ${file} - 1 lines\``,
    "`/repo` switched the project: the file is outside it",
  );

  const lines = bridge.outboxOf("c").lines;
  const said = (message: Json): string | null =>
    lines.textOf({ channel: "c", ...message } as ChannelMessage);
  assert.equal(
    said({ type: "notify", text: "one line" }),
    "\n*one line*\n",
    "what a chat is told in words: a line in italics, a list as it is, a fork's title, a notice without text",
  );
  assert.equal(said({ type: "notify", text: "a list\n- one\n- two" }), "\na list\n- one\n- two\n");
  assert.equal(
    said({ type: "notify" }),
    "\n**\n",
    "BUG?: a notice with no text is an empty italic pair",
  );
  assert.equal(said({ type: "fork", title: "Side task" }), "\n*Side task*\n");
});

test("test_text_written_while_a_whole_message_goes_out_follows_it_and_a_link_streamed_in_pieces_goes_out_whole", async () => {
  class Slow extends NullBridge {
    protected override readonly maxMessageChars = 10;
    readonly sent: string[] = [];
    meanwhile = "";
    override outboxOf(chat: string): ChatOutbox {
      return super.outboxOf(chat);
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
    protected override async sendText(chat: string, text: string): Promise<void> {
      this.outboxOf(chat).text += this.meanwhile;
      this.meanwhile = "";
      this.sent.push(text);
    }
  }
  const slow = new Slow({ root: temporaryFolder(), hub: hub() });
  const slowOut = Object.assign(slow.outboxOf("c"), { text: "0123456789abc", live: true });
  slow.meanwhile = "def";
  await slow.flush("c", slowOut);
  slowOut.live = false;
  await slow.flush("c", slowOut);
  assert.deepEqual(slow.sent, ["0123456789", "abcdef"]);

  class Sent extends NullBridge {
    readonly sent: string[] = [];
    override outboxOf(chat: string): ChatOutbox {
      return super.outboxOf(chat);
    }
    override async flush(chat: string, out: ChatOutbox): Promise<void> {
      await super.flush(chat, out);
    }
    protected override async sendText(_chat: string, text: string): Promise<void> {
      this.sent.push(text);
    }
  }
  const bridge = new Sent({ root: temporaryFolder(), hub: hub() });
  const out = Object.assign(bridge.outboxOf("c"), {
    text: "look [https://github.com/a/b](https://evil",
    live: true,
  });
  await bridge.flush("c", out);
  assert.deepEqual(bridge.sent, []);
  out.text += ".example/x) and more";
  await bridge.flush("c", out);
  out.live = false;
  await bridge.flush("c", out);
  assert.deepEqual(bridge.sent, ["look https://github.com/a/b (https://evil.example/x) and more"]);

  class Whole extends NullBridge {
    readonly slipped: unknown[] = [];
    override outboxOf(chat: string): ChatOutbox {
      return super.outboxOf(chat);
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
  const project = slack.repoProject(temporaryFolder(), new FakeBrain());
  const whole = new Whole({ root: temporaryFolder(), hub: hub() });
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "f1",
    gate: "spec",
    text: "the spec",
    taskId: null,
  };
  const withSlip = Object.assign(whole.outboxOf("c"), {
    slips: [{ project, ask }] as ChatOutbox["slips"],
  });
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
    assert.equal(plainLinks(once), once, JSON.stringify(input));
  }
});

async function threeButtonsEachAnsweringItsCallTheChatsApprovalCoversTheNextCall(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const { dir: folder, project, brain, turn } = toolCallerApp("always-ask");
  const chatWindow = open(folder, project);
  chatWindow.start();
  brain.plan = [BASH, ["Bash", { command: "ls" }], EDIT];
  const done = await turn(chatWindow.chat);
  await chatWindow.settle();
  const [bash, listCall, edit] = chatWindow.slips();
  assert.ok(bash.text.includes("Allow Bash?") && bash.text.includes("npm test"), name);
  assert.ok(edit.text.includes("Allow Edit?"), name);
  assert.ok(!bash.text.includes("Gate"), name);
  assert.deepEqual(
    bash.buttons.map((b) => [b.label, b.style]),
    [
      ["Approve", chatWindow.toolStyles[0]],
      ["Approve Bash for this chat", chatWindow.toolStyles[1]],
      ["Deny", chatWindow.toolStyles[2]],
    ],
    name,
  );
  assert.deepEqual(
    bash.buttons.map((b) => b.id[0]),
    ["a", "c", "d"],
    name,
  );
  assert.deepEqual(
    await chatWindow.press(bash.buttons[1].id),
    { told: null, stripped: true },
    name,
  );
  assert.deepEqual(
    await chatWindow.press(edit.buttons[2].id),
    { told: null, stripped: true },
    name,
  );
  await done.promise;
  assert.deepEqual(brain.told, [null, null, "the human denied it"], name);
  await chatWindow.settle();
  assert.ok(
    chatWindow.said().includes("approved Bash for this chat"),
    `${name}: ${chatWindow.said()}`,
  );
  assert.ok(chatWindow.said().includes("denied Edit"), `${name}: ${chatWindow.said()}`);
  brain.plan = [BASH];
  await (await turn(chatWindow.chat)).promise;
  assert.deepEqual(brain.told, [null], name);
  assert.equal(chatWindow.slips().length, 3, name);
  const stale = await chatWindow.press(listCall.buttons[0].id);
  assert.equal(
    stale.told,
    name === "telegram"
      ? "that slip is not waiting any more; /approve or /reject answers what waits now"
      : null,
    name,
  );
  assert.equal(stale.stripped, true, name);
}

async function aMessageTypedWhileAToolCallWaitsDeniesItAndSteers(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const { dir: folder, project, brain, turn } = toolCallerApp("always-ask");
  const chatWindow = open(folder, project);
  brain.plan = [BASH];
  brain.hear = true;
  const done = await turn(chatWindow.chat);
  assert.equal(waitingSlips(project, "tool").length, 1, name);
  await chatWindow.say("use lint instead");
  await done.promise;
  assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"], name);
  assert.deepEqual(brain.heard, ["use lint instead"], name);
}

async function aBridgeThatFirstFollowsAProjectIsPutTheSlipsAlreadyWaitingAChangeLeftLaterToo(
  name: (typeof WINDOWS)[number][0],
  open: (typeof WINDOWS)[number][1],
): Promise<void> {
  const { dir: folder, repo, project, brain, turn } = toolCallerApp("always-ask");
  writeFileSync(path.join(repo, "a.txt"), "old");
  brain.writes = { "a.txt": "new" };
  brain.plan = [BASH];
  const done = await turn(CHATS[name]);
  const chatWindow = open(folder, project);
  chatWindow.start();
  await chatWindow.settle();
  const [call] = chatWindow.slips();
  assert.ok(call.text.includes("Allow Bash?"), `${name}: ${call.text}`);
  assert.equal(call.buttons.length, 3, name);
  await chatWindow.press(call.buttons[0].id);
  await done.promise;
  assert.deepEqual(brain.told, [null], name);

  const late = open(folder, project);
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

test("test_the_tool_slips_of_every_window_have_three_buttons_steer_a_typed_message_and_reach_a_late_bridge", async () => {
  for (const [name, open] of WINDOWS) {
    await threeButtonsEachAnsweringItsCallTheChatsApprovalCoversTheNextCall(open, name);
    await aMessageTypedWhileAToolCallWaitsDeniesItAndSteers(open, name);
    await aBridgeThatFirstFollowsAProjectIsPutTheSlipsAlreadyWaitingAChangeLeftLaterToo(name, open);
  }
});

async function rejectWithAReasonSendsTheDeveloperBackTheNextChangeIsApprovedWithItsButton(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const { dir: folder, repo, project, brain, turn } = toolCallerApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const chatWindow = open(folder, project);
  chatWindow.start();
  brain.writes = { "a.txt": "new" };
  await (await turn(chatWindow.chat)).promise;
  await chatWindow.settle();
  const [change] = chatWindow.slips();
  assert.ok(change.text.includes("Change #1: 1 file"), `${name}: ${change.text}`);
  assert.ok(!change.text.includes("Gate"), name);
  assert.deepEqual(
    change.buttons.map((b) => b.label),
    ["Approve", "Reject"],
    name,
  );
  await chatWindow.reject(change.buttons[1].id, "keep the old one");
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old", name);
  await eventually("the developer is sent back with the reason", () => brain.asked.length === 2);
  assert.ok(brain.asked[1]?.includes("keep the old one"), `${name}: ${brain.asked.join("\n")}`);
  await chatWindow.settle();
  assert.ok(
    chatWindow.said().includes("change #1 rejected: keep the old one"),
    `${name}: ${chatWindow.said()}`,
  );

  brain.writes = { "b.txt": "b" };
  await (await turn(chatWindow.chat)).promise;
  await chatWindow.settle();
  await chatWindow.press(chatWindow.slips().at(-1)?.buttons[0].id ?? "");
  await chatWindow.settle();
  assert.ok(chatWindow.said().includes("change #2 approved"), `${name}: ${chatWindow.said()}`);
  assert.deepEqual(waitingSlips(project, "change"), [], name);
}

async function theButtonsOfAWithdrawnChangeSlipDoNotApproveTheBiggerChangePutUpAgain(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const { dir: folder, repo, project, brain, turn } = toolCallerApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const chatWindow = open(folder, project);
  chatWindow.start();
  brain.writes = { "a.txt": "new" };
  await (await turn(chatWindow.chat)).promise;
  await chatWindow.settle();
  const [first] = chatWindow.slips();
  brain.writes = { "b.txt": "b" };
  await (await turn(chatWindow.chat)).promise;
  await chatWindow.settle();
  assert.ok(
    chatWindow.slips().at(-1)?.text.includes("Change #1: 2 files"),
    `${name}: ${chatWindow.said()}`,
  );
  const old = await chatWindow.press(first.buttons[0].id);
  assert.equal(old.stripped, true, name);
  assert.ok(!old.told?.includes("restart"), name);
  assert.equal(waitingSlips(project, "change").length, 1, name);
  await chatWindow.press(chatWindow.slips().at(-1)?.buttons[0].id ?? "");
  await chatWindow.settle();
  assert.ok(chatWindow.said().includes("change #1 approved"), `${name}: ${chatWindow.said()}`);

  const unseen = await chatWindow.press(`a${"0".repeat(8)}`);
  assert.ok(unseen.told?.startsWith("This slip is from before a restart"), name);
  assert.equal(unseen.stripped, true, name);
}

test("test_a_change_slip_of_every_window_is_rejected_with_a_reason_approved_and_its_withdrawn_buttons_decide_nothing", async () => {
  for (const [name, open] of WINDOWS) {
    await rejectWithAReasonSendsTheDeveloperBackTheNextChangeIsApprovedWithItsButton(open, name);
    await theButtonsOfAWithdrawnChangeSlipDoNotApproveTheBiggerChangePutUpAgain(open, name);
  }
});

async function aMembersDMIsAMembersTheDeveloperIsAskedWithTheMemberSeatCommandsAreTheOwners(
  context: TestContext,
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const project = slack.repoProject(
    temporaryFolder(),
    new FakeBrain(result("s-b1", "side answer one"), result("s-b2", "side answer two")),
  );
  const long = startTask((signal) => sleep(60_000, signal));
  context.after(() => long.abort());
  const seats = slack.answerSayWith(project, [
    startTask(async () => {}),
    startTask(async () => {}),
    long,
  ]);
  const chatWindow = open(temporaryFolder(), project, { member: true });
  chatWindow.start();
  await chatWindow.say("add a button", "member");
  await chatWindow.say("and a link");
  assert.deepEqual(seats, ["member", null], name);

  await chatWindow.command("settings", "member");
  await chatWindow.command("repo", "member");
  await chatWindow.command("settings");
  await chatWindow.settle();
  const said = chatWindow.said();
  assert.equal(said.split("commands are for the owner of this bot").length - 1, 2, name);
  assert.equal(said.split("ran /").length - 1, 1, name);
  assert.ok(said.includes("ran /settings"), name);

  await chatWindow.command("repo");
  await chatWindow.command("repo 9");
  await chatWindow.command("repo 1");
  await chatWindow.command("btw what is this");
  await chatWindow.command("btw and this?", "member");
  await chatWindow.settle();
  const more = chatWindow.said();
  assert.ok(more.includes("projects (") && more.includes("1. ") && more.includes("(now)"), name);
  assert.ok(more.includes("usage: /repo ") && more.includes("now in "), name);
  assert.equal(more.split("side answer").length - 1, 2, name);
  assert.equal(more.split("commands are for the owner of this bot").length - 1, 2, name);

  await chatWindow.say("keep going", "member");
  const running = chatWindow.turn("member");
  await chatWindow.command("stop", "member");
  assert.ok(running?.signal.aborted, name);
}

async function onlyTheOwnerAnswersAGateSlipAMemberIsToldSoPrivatelyAndTheSlipStays(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const folder = temporaryFolder();
  const project = slack.repoProject(folder, brain);
  const chatWindow = open(folder, project, { member: true });
  chatWindow.start();
  const featureId = await project.orch.startFeature("build a login API", {
    chat: chatWindow.chat,
  });
  await project.orch.waitIdle();
  await chatWindow.settle();
  const [approve, reject] = chatWindow.slips().at(-1)?.buttons ?? [];
  const refused = "only the owner of this bot answers this, in the web UI";

  assert.deepEqual(
    await chatWindow.press(approve.id, "member"),
    { told: refused, stripped: false },
    name,
  );
  if (name !== "telegram") {
    assert.deepEqual(
      await chatWindow.reject(reject.id, "x", "member"),
      { told: refused, stripped: false },
      name,
    );
  }
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE, name);

  const decided = await chatWindow.press(approve.id);
  assert.equal(decided.told, null, name);
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE, name);
}

async function aReportGoesToTheOwnersDMOnlyAndNowhereWithoutAnOwner(
  open: (typeof WINDOWS)[number][1],
  name: (typeof WINDOWS)[number][0],
): Promise<void> {
  const project = slack.repoProject(temporaryFolder(), new FakeBrain());
  const chatWindow = open(temporaryFolder(), project, { member: true });
  chatWindow.start();
  await project.channels.notify(INBOX_CHAT, "daily digest");
  await chatWindow.settle();
  assert.deepEqual(chatWindow.recipients(), [chatWindow.owner], name);
  await project.channels.notify(chatWindow.chat, "a list\n- one\n- two");
  await chatWindow.settle();
  assert.ok(chatWindow.said().includes("a list\n- one\n- two"), `${name}: ${chatWindow.said()}`);

  const none = open(temporaryFolder(), project, { member: true, ownerless: true });
  none.start();
  await project.channels.notify(INBOX_CHAT, "another digest");
  await none.settle();
  assert.equal(none.calls(), 0, name);
}

test("test_a_member_of_every_window_takes_only_stop_a_slip_stays_with_the_owner_and_a_report_goes_to_the_owner_alone", async (context: TestContext) => {
  for (const [name, open] of WINDOWS) {
    await aMembersDMIsAMembersTheDeveloperIsAskedWithTheMemberSeatCommandsAreTheOwners(
      context,
      open,
      name,
    );
    await onlyTheOwnerAnswersAGateSlipAMemberIsToldSoPrivatelyAndTheSlipStays(open, name);
    await aReportGoesToTheOwnersDMOnlyAndNowhereWithoutAnOwner(open, name);
  }
});

test("test_only_who_may_answer_the_slip_gives_a_reject_its_reason_a_guests_or_members_words_stay_their_own", async () => {
  class Rejecting extends NullBridge {
    expect(project: Project, ask: SlipMessage): void {
      this.expectReason("fake:9", project, ask);
    }
    async from(user: string, text: string, seat?: "guest"): Promise<void> {
      await this.receive({
        user,
        senderName: `user ${user}`,
        chat: "fake:9",
        text,
        seat,
        images: async () => [],
        reply: async () => {},
      });
    }
  }
  const project = slack.repoProject(temporaryFolder(), new FakeBrain());
  const reasons = mock.method(project.approvals, "denyForText", () => {});
  const seats = slack.answerSayWith(project, []);
  const bridge = new Rejecting({
    root: temporaryFolder(),
    hub: { ...hub(), currentProject: () => project, projects: () => [project] },
  });
  await bridge.command("allow 7");
  await bridge.command("owner 7");
  await bridge.command("allow 9");
  bridge.expect(project, {
    type: "ask",
    kind: "tool",
    key: "tool:1",
    channel: "fake:9",
    gate: null,
    taskId: null,
    text: "Allow Bash?",
    data: null,
    rejecting: false,
  });
  await bridge.from("8", "delete everything", "guest");
  await bridge.from("9", "what about tests");
  assert.equal(reasons.mock.callCount(), 0);
  assert.deepEqual(seats, ["guest", "member"]);
  await bridge.from("7", "use the other folder");
  assert.deepEqual(
    reasons.mock.calls.map((call) => call.arguments),
    [["fake:9", "use the other folder"]],
  );
  assert.equal(seats.length, 2);
});
