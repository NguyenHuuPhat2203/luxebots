import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BotFile, ChatBridge, type Hub } from "../src/ui/chat_bridge.ts";
import { TelegramChat } from "../src/ui/telegram_chat.ts";
import { tmpDir } from "./helpers.ts";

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

/** A transport that does nothing but bring its own steps to reach the bot. */
class Steps extends ChatBridge<string> {
  protected readonly noBot = "no bot";
  protected readonly hello = null;
  protected readonly limit = 4000;
  constructor(root: string) {
    super(root, hub(), "fake");
  }
  protected override get reach(): string {
    return "STEPS: join a server";
  }
  protected get connected(): boolean {
    return true;
  }
  protected async serve(): Promise<void> {}
  protected async sendText(): Promise<void> {}
  protected async writing(): Promise<void> {}
  protected async sendSlip(): Promise<void> {}
  protected reportChat(user: string): string {
    return `fake:${user}`;
  }
  protected parseUser(text: string): string | null {
    return text || null;
  }
  protected async connect(): Promise<{ name: string; link: string }> {
    return { name: "bot", link: "" };
  }
  protected drop(): void {}
  /** What a transport does when something fails. */
  failing(kind: "poll" | "gateway" | "event" | "send" | "follow", text: string): void {
    this.fail(kind, text);
  }
  clearing(kind: "poll" | "gateway" | "event" | "send" | "follow"): void {
    this.clear(kind);
  }
  noting(kind: "poll" | "gateway" | "event" | "send" | "follow", text: string): void {
    this.note(kind, text);
  }
}

test("test_a_transports_reach_steps_follow_the_base_class_sentences", async () => {
  const bridge = new Steps(tmpDir());
  const said = await bridge.command("token abc");
  assert.equal(said, "connected as @bot. STEPS: join a server");
  assert.ok((await bridge.command("")).endsWith(". To reach it: STEPS: join a server"));
  await bridge.command("allow 7");
  assert.ok(!(await bridge.command("")).includes("To reach it"));
});

test("test_a_failure_is_cleared_only_by_its_own_kind_and_reads_as_kind_colon_text", () => {
  const bridge = new Steps(tmpDir());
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
  const bridge = new Steps(tmpDir());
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
  writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ token: "t", allow: [42] }));
  const sent: unknown[] = [];
  const tg = new TelegramChat(
    dir,
    hub(async () => {
      throw new Error("boom");
    }),
    () => ({
      call: async (method) => {
        sent.push(method);
        return {};
      },
      download: async () => new Uint8Array(),
    }),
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
  writeFileSync(path.join(dir, "telegram.json"), JSON.stringify({ token: "t", name: "crewbot" }));
  let told = 0;
  const tg = new TelegramChat(dir, { ...hub(), changed: () => told++ }, () => ({
    call: async () => ({}),
    download: async () => new Uint8Array(),
  }));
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

test("test_connected_and_disconnected_write_the_token_and_forget_the_requests", () => {
  const { file, bot } = botFile();
  bot.knock(3, "C", "hi", "c");
  bot.connected("tok", "crewbot", "https://t.me/crewbot");
  assert.deepEqual(
    [bot.token, bot.name, bot.link, bot.on],
    ["tok", "crewbot", "https://t.me/crewbot", true],
  );
  bot.set("on", false);
  bot.set("reports", false);
  assert.deepEqual([saved(file).on, saved(file).reports, saved(file).token], [false, false, "tok"]);
  bot.disconnected();
  assert.deepEqual([bot.token, bot.name, bot.link, bot.on, bot.requests], ["", "", "", false, []]);
  assert.equal(bot.knock(3, "C", "hi", "c"), "asked"); // a new bot greets them again
  assert.deepEqual(Object.keys(saved(file)).sort(), [
    "allow",
    "link",
    "name",
    "names",
    "on",
    "reports",
    "requests",
    "token",
  ]);
});
