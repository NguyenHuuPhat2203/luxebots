import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../src/wire.ts";
import { diffStat, turnRunning } from "../web/src/feed.ts";
import type { Trace } from "../web/src/types.ts";

let n = 0;
const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace =>
  ({
    type: "trace",
    feature_id: "",
    role: "software-engineer",
    kind,
    text: "",
    id: ++n,
    ...extra,
  }) as Trace;
const human = (extra: Partial<ChannelMsg> = {}) =>
  ({ type: "human", feature_id: "", text: "go", id: ++n, ...extra }) as ChannelMsg;
const use = (tool: string, text: string, extra: Partial<Trace> = {}) =>
  trace("tool_use", { tool, text, call: `c${n}`, ...extra });

test("turnRunning: traces after the last human and no result", () => {
  assert.equal(turnRunning([]), false);
  assert.equal(turnRunning([human()]), false);
  assert.equal(turnRunning([human(), trace("text")]), true);
  assert.equal(turnRunning([human(), trace("text"), trace("result")]), false);
  assert.equal(turnRunning([human(), trace("result"), human(), use("Read", "a")]), true);
  assert.equal(turnRunning([trace("text")]), false); // no human line: not a chat turn
  assert.equal(turnRunning([human(), trace("rate_limit")]), false);
});

test("diffStat: the file of the +++ line and the lines added and removed", () => {
  assert.deepEqual(diffStat("--- a/f.ts\n+++ b/f.ts\n@@ -1 +1,2 @@\n ctx\n+a\n+b\n-c"), {
    file: "f.ts",
    add: 2,
    del: 1,
  });
  assert.equal(diffStat("+++ /dev/null\n-x").file, "");
});
