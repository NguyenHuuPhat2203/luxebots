import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Secrets } from "../src/core/secrets.ts";
import type { ChannelMsg } from "../src/core/wire.ts";
import { OSError } from "../src/std/compat.ts";
import { BotFile } from "../src/ui/chat_apps/bot_file.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import { type Out, plainLinks } from "../src/ui/chat_apps/outbox.ts";
import { TelegramChat } from "../src/ui/chat_apps/telegram_chat.ts";
import { NullBridge, tmpDir } from "./support/helpers.ts";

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

test("test_a_transports_reach_steps_follow_the_base_class_sentences", async () => {
  const bridge = new NullBridge(tmpDir(), hub(), "fake", "STEPS: join a server");
  const said = await bridge.command("token abc");
  assert.equal(said, "connected as @bot. STEPS: join a server");
  assert.ok((await bridge.command("")).endsWith(". To reach it: STEPS: join a server"));
  await bridge.command("allow 7");
  assert.ok(!(await bridge.command("")).includes("To reach it"));
});

test("test_a_failure_is_cleared_only_by_its_own_kind_and_reads_as_kind_colon_text", () => {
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
});

test("test_note_keeps_a_failure_of_another_kind_and_replaces_its_own", () => {
  const bridge = new NullBridge(tmpDir(), hub());
  bridge.noting("gateway", "closed 1006"); // nothing shows: it is recorded
  assert.equal(bridge.error, "gateway: closed 1006");
  bridge.noting("gateway", "closed 1001");
  assert.equal(bridge.error, "gateway: closed 1001");
  bridge.failing("send", "down");
  bridge.noting("gateway", "closed 1006"); // a send failure shows: it stays
  assert.equal(bridge.error, "send: down");
});

test("test_a_failed_telegram_update_is_kept_in_error", async () => {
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
});

test("test_a_telegram_whose_name_has_no_link_saves_the_link_it_shows_without_telling_the_hub", () => {
  const dir = tmpDir();
  writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ name: "crewbot" }));
  Secrets.in(dir).set("telegram.token", "t");
  let told = 0;
  const tg = new TelegramChat(
    dir,
    { ...hub(), changed: () => told++ },
    {
      bot: () => ({
        call: async () => ({}),
        download: async () => new Uint8Array(),
      }),
    },
  );
  assert.equal(tg.status().link, "https://t.me/crewbot");
  assert.equal(
    JSON.parse(readFileSync(path.join(dir, "telegram.json"), "utf-8")).link,
    "https://t.me/crewbot",
  );
  assert.equal(told, 0);
});

/** A bot file in a fresh folder; `changed` counts what its owner is told. */
function botFile() {
  const file = path.join(tmpDir(), "bot.json");
  const told = { n: 0 };
  return { file, told, bot: new BotFile<number>(file, () => told.n++) };
}

const saved = (file: string) => JSON.parse(readFileSync(file, "utf-8"));

test("test_a_stranger_is_asked_once_then_allow_deny_and_ignore_answer_it", () => {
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
});

test("test_a_request_from_before_a_restart_is_not_asked_again_and_a_photo_has_a_text", () => {
  const { file, bot } = botFile();
  assert.equal(bot.knock(1, "A", "", "c"), "asked");
  assert.equal(bot.requests[0].text, "(a photo)");
  const again = new BotFile<number>(file, () => {});
  assert.equal(again.knock(1, "A", "hi", "c"), "quiet");
  assert.equal(again.requests.length, 1);
});

test("test_requests_keep_the_last_twenty", () => {
  const { bot } = botFile();
  for (let i = 1; i <= 25; i++) bot.knock(i, `u${i}`, "hi", "c");
  assert.equal(bot.requests.length, 20);
  assert.equal(bot.requests[0].id, "6");
});

test("test_connected_and_disconnected_write_the_bot_and_forget_the_requests_and_no_token", () => {
  const { file, bot } = botFile();
  bot.knock(3, "C", "hi", "c");
  bot.connected("crewbot", "https://t.me/crewbot");
  assert.deepEqual([bot.name, bot.link, bot.on], ["crewbot", "https://t.me/crewbot", true]);
  bot.set("on", false);
  bot.set("reports", false);
  assert.deepEqual([saved(file).on, saved(file).reports], [false, false]);
  bot.connected("crewbot2", "https://t.me/crewbot2", true); // a new token of a bot already there: on stays as it was
  assert.equal(bot.on, false);
  bot.disconnected();
  assert.deepEqual([bot.name, bot.link, bot.on, bot.requests], ["", "", false, []]);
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

test("test_an_app_with_one_token_word_refuses_a_second_and_a_third", async () => {
  const bridge = new NullBridge(tmpDir(), hub(), "fake");
  for (const arg of ["token a b", "token a b c", "token"]) {
    assert.ok((await bridge.command(arg)).startsWith("usage: /fake"), arg);
  }
  assert.ok((await bridge.command("token a")).startsWith("connected as"));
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
      ({ type: "trace", channel: "c", role: "software-engineer", ...k }) as ChannelMsg;
    lines.call(tr({ kind: "tool_use", tool: "Read", call: "r", input: { file_path: file } }));
    return (
      lines.call(tr({ kind: "tool_result", call: "r", text: "", input: { lines: 1 } })) ?? ""
    ).trim();
  };
  assert.equal(read(), `\`[+] Read ${file} - 1 lines\``); // a report reached the user first: no repo yet
  assert.equal(read(a), "`[+] Read web/x.ts - 1 lines`"); // their first message
  assert.equal(read(), "`[+] Read web/x.ts - 1 lines`"); // a digest: the repo stays
  assert.equal(read(b), `\`[+] Read ${file} - 1 lines\``); // `/repo` switched the project: the file is outside it
});

test("test_text_the_model_writes_while_a_whole_message_goes_out_follows_it", async () => {
  /** A transport whose send takes a while: the model goes on writing meanwhile. */
  class Slow extends NullBridge {
    protected override readonly limit = 10;
    readonly sent: string[] = [];
    meanwhile = "";
    box(chat: string): Out {
      return this.out(chat);
    }
    override async flush(chat: string, out: Out): Promise<void> {
      await super.flush(chat, out);
    }
    protected override async sendText(chat: string, text: string): Promise<void> {
      this.out(chat).text += this.meanwhile;
      this.meanwhile = "";
      this.sent.push(text);
    }
  }
  const bridge = new Slow(tmpDir(), hub());
  const out = Object.assign(bridge.box("c"), { text: "0123456789abc", live: true });
  bridge.meanwhile = "def";
  await bridge.flush("c", out); // a whole message goes out; "abc" is still being written
  out.live = false;
  await bridge.flush("c", out);
  assert.deepEqual(bridge.sent, ["0123456789", "abcdef"]);
});

test("test_a_link_whose_label_is_not_its_url_is_written_with_its_target", () => {
  assert.equal(
    plainLinks("[https://github.com/a/b](https://evil.example/x)"),
    "https://github.com/a/b (https://evil.example/x)",
  );
  assert.equal(
    plainLinks("see [the docs](https://a.example/d) now"),
    "see the docs (https://a.example/d) now",
  );
  assert.equal(
    plainLinks("[w](https://en.wikipedia.org/wiki/Foo_(bar))"),
    "w (https://en.wikipedia.org/wiki/Foo_(bar))",
  );
  assert.equal(plainLinks('[w](https://a.example "title")'), "w (https://a.example)");
  assert.equal(
    plainLinks("[[a](https://x.example)](https://y.example)"),
    "a (https://x.example) (https://y.example)",
  );
  // as they are: the URL as its own label, code, a link not whole yet, text that is no link
  for (const same of [
    "[https://a.example](https://a.example)",
    "```\n[x](https://evil.example)\n```",
    "```\n[x](https://evil.example)",
    "`[x](https://evil.example)`",
    "[x](https://evil.exam",
    "[x] (https://a.example) and a(b)",
  ]) {
    assert.equal(plainLinks(same), same);
  }
  const once = plainLinks("[a](https://b.example) and `[c](d)`");
  assert.equal(plainLinks(once), once); // what went out once goes out unchanged
});

test("test_a_link_streamed_in_pieces_goes_out_whole_and_nothing_is_lost", async () => {
  class Sent extends NullBridge {
    readonly sent: string[] = [];
    box(chat: string): Out {
      return this.out(chat);
    }
    override async flush(chat: string, out: Out): Promise<void> {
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
});

test("test_one_account_is_the_owner_it_is_allowed_too_and_deny_clears_it", async () => {
  const { file, bot } = botFile();
  assert.equal(bot.owner, null);
  bot.knock(5, "Eve", "hi", "fake:5");
  assert.equal(bot.setOwner(5)?.name, "Eve"); // its waiting request is answered as allow does
  assert.deepEqual([bot.owner, bot.allow, bot.requests], [5, [5], []]);
  assert.equal(saved(file).owner, 5);
  assert.equal(new BotFile<number>(file, () => {}).owner, 5);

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
});

test("test_the_bots_file_is_written_for_its_owner_alone", {
  skip: process.platform === "win32",
}, () => {
  const { file, bot } = botFile();
  bot.setOwner(5);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("test_the_owner_commands_answer_and_the_status_names_the_owner", async () => {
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
          if (token.startsWith("bad")) throw new OSError("Unauthorized");
          return { username: `bot_${token}` };
        },
        download: async () => new Uint8Array(),
      };
    },
    secrets,
  });
  return { tg, made };
}

test("test_a_token_changed_in_the_store_reconnects_the_bot_and_a_dropped_one_stops_it", async () => {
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

  secrets.drop("telegram.token");
  await tg.adopted();
  assert.deepEqual([tg.status().connected, tg.status().name, tg.status().on], [false, "", false]);

  // what `/telegram token` writes itself is not followed a second time
  assert.match(await tg.command("token three"), /^connected as @bot_three/);
  await tg.adopted();
  assert.deepEqual(made, ["one", "two", "three"]);
  assert.equal(secrets.get("telegram.token"), "three");
  assert.ok(!("token" in JSON.parse(readFileSync(path.join(dir, "telegram.json"), "utf-8")))); // never in the bot's file
  assert.equal(
    await tg.command("disconnect"),
    "Telegram disconnected; its users stay for the next token",
  );
  await tg.adopted();
  assert.equal(secrets.get("telegram.token"), null);
});

test("test_a_token_the_app_refuses_leaves_the_bot_as_it_was_and_says_why", async () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  const { tg } = telegramOver(dir, secrets);
  secrets.set("telegram.token", "good");
  await tg.adopted();
  secrets.set("telegram.token", "bad-rotated");
  await tg.adopted();
  assert.equal(tg.status().name, "bot_good");
  assert.equal(tg.status().error, "token: token refused: Unauthorized");
  secrets.set("telegram.token", "better");
  await tg.adopted();
  assert.deepEqual([tg.status().name, tg.status().error], ["bot_better", ""]);
});

test("test_a_bot_started_with_a_token_in_the_store_is_connected_from_the_first_moment", () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  secrets.set("telegram.token", "kept");
  const { tg, made } = telegramOver(dir, secrets);
  assert.deepEqual([tg.status().connected, made], [true, ["kept"]]);
});

test("test_a_dm_binding_is_kept_in_the_file_and_read_back_after_a_restart", () => {
  const { file, told, bot } = botFile();
  bot.bind("fake:D1", 5);
  bot.bind("fake:D1", 5); // again: nothing new to write
  assert.deepEqual(saved(file).chats, { "fake:D1": "5" });
  assert.equal(told.n, 0); // the web card shows no chats
  assert.deepEqual(new BotFile<number>(file, () => {}).chats, { "fake:D1": "5" });
  assert.deepEqual(new BotFile<number>(path.join(tmpDir(), "none.json"), () => {}).chats, {});
});

test("test_map_none_drops_the_dms_of_that_user_and_leaves_the_others", () => {
  const { file, bot } = botFile();
  bot.mapUser(5, "alice");
  bot.mapUser(6, "bob");
  bot.bind("fake:D5", 5);
  bot.bind("fake:D6", 6);
  bot.mapUser(5, null);
  assert.deepEqual(saved(file).users, { 6: "bob" });
  assert.deepEqual(saved(file).chats, { "fake:D6": "6" });
});

test("test_deny_drops_the_mapping_and_the_dms_of_that_user", () => {
  const { file, bot } = botFile();
  bot.mapUser(5, "alice");
  bot.bind("fake:D5", 5);
  bot.bind("fake:D6", 6);
  bot.answer("deny", 5);
  assert.deepEqual(saved(file).users, {});
  assert.deepEqual(saved(file).chats, { "fake:D6": "6" });
});

test("test_a_disconnected_bot_forgets_which_bot_it_was", () => {
  const { file, bot } = botFile();
  bot.setBot("B1");
  assert.equal(new BotFile<number>(file, () => {}).bot, "B1");
  bot.disconnected();
  assert.equal(new BotFile<number>(file, () => {}).bot, "");
});

test("test_map_none_on_a_company_server_unmaps_and_the_status_no_longer_lists_the_user", async () => {
  const company = {
    ...hub(),
    user: (name: string) => (name === "alice" ? { name, admin: false } : null),
  };
  const bridge = new NullBridge(tmpDir(), company);
  await bridge.command("map 7 alice");
  assert.deepEqual(bridge.status().users, { 7: "alice" });
  assert.equal(await bridge.command("map 7 none"), "Fake: 7 is no longer mapped to a server user");
  assert.deepEqual(bridge.status().users, {});
});
