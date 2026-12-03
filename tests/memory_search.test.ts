import assert from "node:assert/strict";
import { test } from "node:test";
import { UiLog } from "../src/core/uilog.ts";

test("test_search_ignores_case_and_script_newest_first", () => {
  const log = new UiLog();
  log.append("", { type: "human", text: "Đăng nhập lần một" });
  log.append("abc123", { type: "trace", kind: "rate_limit", text: "đăng nhập" });
  log.append("abc123", { type: "trace", kind: "delta", role: "tl", text: "đăng nhập" });
  log.append("web:1", { type: "trace", kind: "text", role: "ba", text: "xong ĐĂNG NHẬP", at: 5 });
  log.append("", { type: "human", text: "chuyện khác" });
  const hits = log.search("đăng NHẬP");
  assert.deepEqual(
    hits.map((h) => h.channel),
    ["web:1", ""],
  );
  assert.ok(hits[0].role === "ba" && hits[0].kind === "text" && hits[0].at === 5);
  assert.ok(hits[0].id > hits[1].id);
  assert.equal(log.search("đăng nhập", 1).length, 1);
  assert.deepEqual(log.search(""), []);
});

test("test_search_snippet_is_cut_around_the_match", () => {
  const log = new UiLog();
  log.append("", { type: "human", text: `${"a".repeat(300)}NEEDLE${"b".repeat(300)}` });
  const hits = log.search("needle");
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert.ok(hit.text.includes("NEEDLE") && hit.text.startsWith("…") && hit.text.endsWith("…"));
  assert.ok(hit.text.length <= 162);
});

test("test_search_skips_the_models_thinking", () => {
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
    log.search("plan").map((h) => h.text),
    ["the plan is ready"],
  );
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
