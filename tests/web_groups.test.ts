import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../src/wire.ts";
import {
  diffStat,
  groupEntries,
  groupSummary,
  isGroup,
  stepLabel,
  turnRunning,
  workedLabel,
} from "../web/src/feed.ts";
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

test("consecutive steps between prose make one group; prose, cards and humans split them", () => {
  const items: ChannelMsg[] = [
    human(),
    trace("text", { text: "looking" }),
    use("Read", "a.ts"),
    trace("tool_result", { text: "ok" }),
    trace("rate_limit", { text: "", input: {} as never }),
    use("Edit", "a.ts"),
    trace("diff", { text: "--- a/a.ts\n+++ b/a.ts\n+x" }),
    trace("text", { text: "now a reviewer" }),
    use("Agent", "review", { call: "agent1" }),
    use("Bash", "npm test"),
    { type: "state", feature_id: "", state: "x", cost_usd: 0, chat: null } as ChannelMsg,
    trace("result"),
  ];
  const out = groupEntries(items);
  const kinds = out.map((e) =>
    isGroup(e)
      ? `group:${e.rows.length}`
      : "type" in e
        ? e.type === "trace"
          ? e.kind
          : e.type
        : "run",
  );
  assert.deepEqual(kinds, ["human", "text", "group:4", "text", "tool_use", "group:1", "result"]);
});

test("a tool call still streaming is a step; a prose delta is not; a step with a parent is not", () => {
  const out = groupEntries([
    trace("delta", { tool: "Bash", text: '{"comm' }),
    trace("delta", { text: "hello" }),
    trace("tool_use", { tool: "Read", text: "x", parent: "agent1" }),
  ]);
  assert.equal(out.length, 3);
  assert.ok(isGroup(out[0]));
  assert.ok(!isGroup(out[1]));
});

test("turnRunning: traces after the last human and no result", () => {
  assert.equal(turnRunning([]), false);
  assert.equal(turnRunning([human()]), false);
  assert.equal(turnRunning([human(), trace("text")]), true);
  assert.equal(turnRunning([human(), trace("text"), trace("result")]), false);
  assert.equal(turnRunning([human(), trace("result"), human(), use("Read", "a")]), true);
  assert.equal(turnRunning([trace("text")]), false); // no human line: not a chat turn
  assert.equal(turnRunning([human(), trace("rate_limit")]), false);
});

test("groupSummary: length from `at`, chips edited files then commands, three at most, then +N", () => {
  const rows = [
    use("Read", "a.ts", { at: 100 }),
    use("Edit", "src/a.ts", { input: { file_path: "src/a.ts" }, at: 101 }),
    trace("diff", { text: "--- a/src/b.ts\n+++ b/src/b.ts\n+x\n-y", at: 102 }),
    use("Write", "c.ts", { input: { file_path: "C:\\w\\c.ts" }, at: 103 }),
    use("Bash", "npm test", { input: { command: "npm test" }, at: 140 }),
    use("Bash", "npm test", { input: { command: "npm test" }, at: 148 }),
  ];
  const s = groupSummary(rows);
  assert.equal(s.secs, 48);
  assert.equal(s.steps, 5); // tool calls; the diff is no call
  assert.deepEqual(
    s.chips.map((c) => c.label),
    ["a.ts", "b.ts", "c.ts"],
  );
  assert.equal(s.more, 1);
  assert.equal(workedLabel(s), "Worked for 48s");
});

test("workedLabel: a log without `at` counts steps", () => {
  const s = groupSummary([use("Read", "a"), use("Grep", "b")]);
  assert.equal(s.secs, undefined);
  assert.equal(workedLabel(s), "2 steps");
  assert.equal(workedLabel({ steps: 1 }), "1 step");
  assert.equal(workedLabel({ steps: 3, secs: 0 }), "3 steps");
  assert.equal(workedLabel({ steps: 3, secs: 75 }), "Worked for 1m15s");
});

test("stepLabel and diffStat", () => {
  assert.equal(stepLabel("Bash", "npm test"), "Running npm test");
  assert.equal(stepLabel("Read", "src/a.ts"), "Reading src/a.ts");
  assert.equal(stepLabel("TodoWrite", ""), "Updating the checklist");
  assert.equal(stepLabel("Custom", "x"), "Running Custom x");
  assert.deepEqual(diffStat("--- a/f.ts\n+++ b/f.ts\n@@ -1 +1,2 @@\n ctx\n+a\n+b\n-c"), {
    file: "f.ts",
    add: 2,
    del: 1,
  });
  assert.equal(diffStat("+++ /dev/null\n-x").file, "");
});

test("a group keeps its key when its first row, streaming without an id, gets one", () => {
  const before = human();
  const streaming = trace("delta", { tool: "Bash", text: "{", id: undefined });
  const settled = use("Bash", "npm test");
  const a = groupEntries([before, streaming]).at(-1);
  const b = groupEntries([before, settled]).at(-1);
  assert.ok(a && b && isGroup(a) && isGroup(b));
  assert.equal(a.key, b.key);
});

test("a group is keyed by the nearest earlier entry with an id, in a namespace of its kind", () => {
  const id = ++n;
  const h = human({ id });
  const idless = trace("delta", { text: "streaming prose", id: undefined });
  const g = groupEntries([h, idless, use("Read", "a")]).at(-1);
  assert.ok(g && isGroup(g));
  assert.equal(g.key, `g-after-id-${id}`);
  const first = groupEntries([use("Read", "a")])[0];
  assert.ok(isGroup(first));
  assert.equal(first.key, "g-after-start");
  const two = groupEntries([
    use("Read", "a"),
    trace("text", { text: "x", id: undefined }),
    use("Read", "b"),
  ]);
  assert.ok(isGroup(two[2]));
  assert.equal(two[2].key, "g-after-grp-g-after-start");
});
