import assert from "node:assert/strict";
import { test } from "node:test";
import { UiLog } from "../src/orchestrator/store.ts";

test("test_ui_log_said_returns_the_humans_words_only", () => {
  const log = new UiLog(":memory:");
  log.append("web:1", { type: "human", text: "first" });
  log.append("web:1", { type: "notify", text: "a note" });
  log.append("web:2", { type: "human", text: "elsewhere" });
  log.append("web:1", { type: "human", text: "second" });
  assert.equal(log.said("web:1"), "first\nsecond");
  assert.equal(log.said("web:1", 1), "second");
});
