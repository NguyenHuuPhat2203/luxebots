import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../../src/core/wire.ts";
import { diffStat, turnRunning } from "../../web/src/feed.ts";
import type { Trace } from "../../web/src/types.ts";

let n = 0;
const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace =>
  ({
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind,
    text: "",
    id: ++n,
    ...extra,
  }) as Trace;
const human = (extra: Partial<ChannelMsg> = {}) =>
  ({ type: "human", channel: "", text: "go", id: ++n, ...extra }) as ChannelMsg;
const use = (tool: string, text: string, extra: Partial<Trace> = {}) =>
  trace("tool_use", { tool, text, call: `c${n}`, ...extra });

test("test_turnRunning_traces_after_the_last_human_and_no_result", () => {
  assert.equal(turnRunning([]), false);
  assert.equal(turnRunning([human()]), false);
  assert.equal(turnRunning([human(), trace("text")]), true);
  assert.equal(turnRunning([human(), trace("text"), trace("result")]), false);
  assert.equal(turnRunning([human(), trace("result"), human(), use("Read", "a")]), true);
  assert.equal(turnRunning([trace("text")]), false); // no human line: not a chat turn
  assert.equal(turnRunning([human(), trace("rate_limit")]), false);
});

test("test_diffStat_the_file_of_the_plus_line_and_the_lines_added_and_removed", () => {
  assert.deepEqual(diffStat("--- a/f.ts\n+++ b/f.ts\n@@ -1 +1,2 @@\n ctx\n+a\n+b\n-c"), {
    file: "f.ts",
    add: 2,
    del: 1,
  });
  assert.equal(diffStat("+++ /dev/null\n-x").file, "");
});
