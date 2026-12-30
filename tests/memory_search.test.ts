import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { UiLog } from "../src/core/uilog.ts";
import { temporaryFolder } from "./support/helpers.ts";

function assertSnippetIsCutAroundTheMatch(): void {
  const log = new UiLog();
  log.append("", { type: "human", text: `${"a".repeat(300)}NEEDLE${"b".repeat(300)}` });
  const hits = log.search("needle");
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert.ok(hit.text.includes("NEEDLE") && hit.text.startsWith("…") && hit.text.endsWith("…"));
  assert.ok(hit.text.length <= 162);
}

function assertThinkingIsSkipped(): void {
  const log = new UiLog();
  log.append("web:1", {
    type: "trace",
    kind: "text",
    role: "ba",
    text: "secret plan",
    input: { thinking: true },
  });
  log.append("web:1", { type: "trace", kind: "text", role: "ba", text: "the plan is ready" });
  assert.deepEqual(
    log.search("plan").map((hit) => hit.text),
    ["the plan is ready"],
  );
}

test("test_search_ignores_case_script_and_thinking_and_cuts_a_snippet_around_the_match", () => {
  const log = new UiLog();
  log.append("", { type: "human", text: "Đăng nhập lần một" });
  log.append("abc123", { type: "trace", kind: "rate_limit", text: "đăng nhập" });
  log.append("abc123", { type: "trace", kind: "delta", role: "tl", text: "đăng nhập" });
  log.append("web:1", { type: "trace", kind: "text", role: "ba", text: "xong ĐĂNG NHẬP", at: 5 });
  log.append("", { type: "human", text: "chuyện khác" });
  const hits = log.search("đăng NHẬP");
  assert.deepEqual(
    hits.map((hit) => hit.channel),
    ["web:1", ""],
    "newest first",
  );
  assert.ok(hits[0].role === "ba" && hits[0].kind === "text" && hits[0].at === 5);
  assert.ok(hits[0].id > hits[1].id);
  assert.equal(log.search("đăng nhập", 1).length, 1);
  assert.deepEqual(log.search(""), []);
  log.append("old", { text: "đăng nhập cũ" });
  const [old] = log.search("đăng nhập cũ");
  assert.deepEqual(
    [old.channel, old.type, old.role, old.kind],
    ["old", null, null, null],
    "a line an older log wrote without a type is found",
  );
  assertSnippetIsCutAroundTheMatch();
  assertThinkingIsSkipped();
});

test("test_ui_log_said_returns_the_owners_words_only", () => {
  const log = new UiLog(":memory:");
  log.append("web:1", { type: "human", text: "first" });
  log.append("web:1", { type: "notify", text: "a note" });
  log.append("web:2", { type: "human", text: "elsewhere" });
  log.append("web:1", { type: "human", text: "sam: a member's words", seat: "member" });
  log.append("web:1", { type: "human", text: "eve: a guest's words", seat: "guest" });
  log.append("web:1", { type: "human", text: "second" });
  assert.equal(log.said("web:1"), "first\nsecond");
  assert.equal(log.said("web:1", 1), "second");
});

test("test_the_chat_list_follows_lines_appended_forked_and_cleared_as_a_reopened_log_reads_it", () => {
  const file = path.join(temporaryFolder(), "events.db");
  const log = new UiLog(file);
  log.append("web:1", { type: "human", text: "one", at: 1 });
  assert.equal(log.chats([]).length, 1);
  log.append("web:2", { type: "human", text: "", images: 2, at: 2 });
  log.append("web:1", {
    type: "trace",
    kind: "result",
    role: "swe",
    input: { costUsd: 0.5 },
    at: 3,
  });
  log.append("abc123", { type: "human", text: "a feature, not a chat", at: 4 });
  log.fork("web:1", "web:3", Number.MAX_SAFE_INTEGER);
  log.clear("web:2");
  log.append("web:2", { type: "human", text: "again", at: 5 });
  const listed = log.chats([]);
  assert.deepEqual(
    listed.map((chat) => chat.title),
    ["fork: one", "again", "one"],
  );
  assert.equal(listed.find((chat) => chat.id === "web:1")?.costUsd, 0.5);
  assert.deepEqual(new UiLog(file).chats([]), listed);
});
