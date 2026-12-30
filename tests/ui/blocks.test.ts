import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import {
  blockLooksSame,
  clipDiff,
  clipRows,
  diffLines,
  domainOf,
  type Entry,
  editStat,
  entries,
  entryIndexByRowId,
  type FoldedCalls,
  folded,
  formatBytes,
  formatDuration,
  foundCount,
  globPaths,
  grepTree,
  KEPT,
  meterBar,
  meterCount,
  moreHead,
  moreTail,
  paramsLine,
  partialInput,
  pathParts,
  type ReadGroup,
  rangeLabel,
  readRange,
  relPath,
  sameReads,
  sameTasks,
  sameThought,
  splitLines,
  spoken,
  stepsText,
  type TaskGroup,
  type Thought,
  type ToolBlock,
  target,
  treeRows,
  unbullet,
} from "../../ui/src/blocks.ts";
import { merge } from "../../ui/src/feed.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

let n = 0;
const trace = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind,
    text: "",
    id: ++n,
    ...extra,
  }) as TraceMessage;
const human = () => ({ type: "human", channel: "", text: "go", id: ++n }) as ChannelMessage;
const use = (tool: string, call: string, input: Record<string, unknown> = {}) =>
  trace("tool_use", { tool, call, input, text: tool });
const res = (call: string, text = "", input: Record<string, unknown> = {}) =>
  trace("tool_result", { call, text, input });
const blocks = (es: Entry[]) => es.filter((e): e is ToolBlock => "type" in e && e.type === "block");
const kinds = (es: Entry[]) =>
  es.map((e) => ("rows" in e ? "run" : e.type === "trace" ? e.kind : e.type));

test("test_a_call_and_its_result_are_one_block_and_its_state_says_how_it_went", () => {
  // a call and its result are one block at the place of the call
  {
    const [b, ...rest] = entries(
      [
        human(),
        use("Bash", "a", { command: "ls" }),
        use("Read", "r"),
        res("a", "out"),
        res("r", "x"),
      ],
      true,
    ).slice(1);
    assert.equal(rest.length, 1);
    assert.ok("type" in b && b.type === "block");
    assert.equal(b.key, "a");
    assert.equal(b.result?.text, "out");
    assert.equal(b.state, "done");
  }
  // a diff joins the call it names or else the last open edit
  {
    const named = entries(
      [human(), use("Edit", "e"), trace("diff", { call: "e", text: "@@" })],
      false,
    );
    assert.equal(blocks(named)[0].result?.kind, "diff");
    const old = entries(
      [human(), use("Edit", "e"), use("Bash", "b"), trace("diff", { text: "@@" })],
      false,
    );
    assert.equal(blocks(old).length, 2);
    assert.equal(blocks(old)[0].result?.kind, "diff");
    assert.equal(blocks(old)[1].result, undefined);
  }
  // a background shell takes the progress line of its call
  {
    const task = trace("task", { call: "b", text: "serving" });
    const own = entries([human(), use("Bash", "b"), task], true);
    assert.equal(blocks(own)[0].task, task);
    const ctx = entries([human(), use("Bash", "b")], true, {
      tasks: new Map([["b", task]]),
      results: new Map(),
    });
    assert.equal(blocks(ctx)[0].task, task);
  }
  // state is failed done warning stopped pending running
  {
    const state = (items: ChannelMessage[], live = true) =>
      blocks(entries([human(), ...items], live))[0].state;
    assert.equal(state([use("Bash", "a"), res("a", "boom", { isError: true })]), "failed");
    assert.equal(state([use("Bash", "a"), res("a", "ok")]), "done");
    assert.equal(state([use("Grep", "a"), res("a", "", { matches: 0 })]), "warning");
    assert.equal(state([use("Glob", "a"), res("a", "", { files: 0 })]), "warning");
    assert.equal(state([use("Read", "a"), res("a", "x", { truncated: true })]), "warning");
    assert.equal(state([use("Bash", "a"), res("a", "x", { timedOutMs: 1000 })]), "warning");
    assert.equal(state([use("Bash", "a"), res("a", "x", { interrupted: true })]), "stopped");
    assert.equal(state([trace("delta", { tool: "Bash", call: "a", text: "{" })]), "pending");
    assert.equal(state([use("Bash", "a")]), "running");
    assert.equal(state([use("Bash", "a")], false), "stopped");
    // a call left open by an earlier turn is not running in this one
    const old = entries([human(), use("Bash", "o"), human(), use("Bash", "n")], true);
    assert.deepEqual(
      blocks(old).map((b) => b.state),
      ["stopped", "running"],
    );
    // an error beats an interruption; an error on a Grep with no hit is still failed
    assert.equal(
      state([use("Grep", "a"), res("a", "bad", { isError: true, matches: 0 })]),
      "failed",
    );
  }
  // a streaming call becomes its block when the call settles
  {
    const live = entries([human(), trace("delta", { tool: "Bash", call: "a", text: "{" })], true);
    const done = entries([human(), use("Bash", "a")], true);
    assert.equal(blocks(live)[0].key, blocks(done)[0].key);
  }
});

test("test_reads_and_agent_calls_in_a_row_make_groups_and_an_agent_block_stands_as_its_subagent", () => {
  // reads in a row by one agent make a group and prose splits them
  {
    const rows = (items: ChannelMessage[]) => kinds(entries([human(), ...items], false));
    assert.deepEqual(rows([use("Read", "a"), use("Read", "b"), res("a"), res("b")]), [
      "human",
      "reads",
    ]);
    assert.deepEqual(rows([use("Read", "a")]), ["human", "block"]);
    assert.deepEqual(rows([use("Read", "a"), trace("text", { text: "hm" }), use("Read", "b")]), [
      "human",
      "block",
      "text",
      "block",
    ]);
    assert.deepEqual(
      rows([use("Read", "a"), use("Read", "b"), use("Grep", "g"), use("Read", "c")]),
      ["human", "reads", "block", "block"],
    );
    const other = use("Read", "b");
    other.role = "ui-engineer";
    assert.deepEqual(rows([use("Read", "a"), other]), ["human", "block", "block"]);
    // a line no row shows does not split a group
    assert.deepEqual(
      rows([use("Read", "a"), { type: "state", channel: "" } as ChannelMessage, use("Read", "b")]),
      ["human", "reads"],
    );
    const g = entries([use("Read", "a"), use("Read", "b"), use("Read", "c")], false)[0];
    assert.ok("blocks" in g && g.blocks.length === 3 && g.key === "r-a");
  }
  // agent calls in a row make a task group even a lone one
  {
    const out = entries(
      [human(), use("Agent", "a"), use("Agent", "b"), use("Bash", "x"), use("Agent", "c")],
      false,
    );
    assert.deepEqual(kinds(out), ["human", "tasks", "block", "tasks"]);
    const first = out[1];
    assert.ok("blocks" in first && first.blocks.length === 2);
  }
  // an agent block stands as its subagent does
  {
    const ctx = (status?: string, result?: TraceMessage) => ({
      tasks: new Map(status ? [["a", trace("task", { call: "a", input: { status } })]] : []),
      results: new Map(result ? [["a", result]] : []),
    });
    const state = (c: ReturnType<typeof ctx>, live = false) =>
      blocks(entries([human(), use("Agent", "a")], live, c)).length
        ? undefined
        : (entries([human(), use("Agent", "a")], live, c)[1] as { blocks: ToolBlock[] }).blocks[0]
            .state;
    assert.equal(state(ctx()), "running");
    assert.equal(state(ctx("completed")), "done");
    assert.equal(state(ctx("failed")), "failed");
    assert.equal(state(ctx(undefined, res("a", "fin"))), "done");
  }
});

test("test_thinking_is_a_thought_apart_from_the_words_and_rows_point_at_their_block", () => {
  // thinking is a thought and stays apart from the words
  {
    const out = entries(
      [
        human(),
        trace("delta", { text: "hmm", input: { thinking: true } }),
        trace("text", { text: "t", input: { thinking: true, durationMs: 2400 } }),
        trace("text", { text: "", input: { thinking: true, redacted: true } }),
        trace("text", { text: "hello" }),
      ],
      true,
    );
    assert.deepEqual(kinds(out), ["human", "thought", "thought", "thought", "text"]);
    const [, live, done, redacted] = out as Extract<Entry, { type: "thought" }>[];
    assert.ok(live.live && !live.redacted && live.ms === null);
    assert.ok(!done.live && done.ms === 2400 && done.text === "t");
    assert.ok(redacted.redacted);
  }
  // merge keeps a thinking stream and a prose stream apart
  {
    const think = (text: string) =>
      trace("delta", { text, input: { thinking: true }, id: undefined }) as ChannelMessage;
    const say = (text: string) => trace("delta", { text, id: undefined }) as ChannelMessage;
    const m = merge([], [think("a"), think("b"), say("c"), say("d")]);
    assert.deepEqual(
      m.map((x) => (x.type === "trace" ? x.text : "")),
      ["ab", "cd"],
    );
    // the settled thinking replaces the live thinking, not the prose
    const settled = trace("text", { text: "ab!", input: { thinking: true } }) as ChannelMessage;
    const after = merge(m, [settled]);
    assert.deepEqual(
      after.map((x) => (x.type === "trace" ? x.text : "")),
      ["ab!", "cd"],
    );
  }
  // rows inside a block point at the block and its group
  {
    const a = use("Read", "a");
    const b = use("Read", "b");
    const ra = res("a");
    const es = entries([human(), a, b, ra, res("b")], false);
    const idx = entryIndexByRowId(es);
    assert.deepEqual(idx.get(ra.id as number), { at: a.id as number, keys: ["a", "b"] });
    assert.deepEqual(idx.get(b.id as number)?.keys, ["a", "b"]);
  }
});

test("test_a_block_a_group_or_a_thought_draws_again_only_when_what_it_shows_changed", () => {
  // a block draws again only when what it shows changed
  {
    const items = [human(), use("Bash", "a")];
    const x = blocks(entries(items, true))[0];
    const same = blocks(entries(items, true))[0];
    assert.ok(x !== same && blockLooksSame(x, same));
    const r = res("a", "ok");
    assert.ok(!blockLooksSame(x, blocks(entries([...items, r], true))[0]));
  }
  // thought read and task groups draw again only when what they show changed
  {
    const items = [human(), use("Read", "a"), use("Read", "b"), use("Agent", "c")];
    const run = (xs: typeof items) => entries(xs, true);
    const first = run(items);
    const again = run(items);
    const reads = (es: typeof first) => es.find((e) => "type" in e && e.type === "reads");
    const tasks = (es: typeof first) => es.find((e) => "type" in e && e.type === "tasks");
    const [r1, r2] = [reads(first), reads(again)] as ReadGroup[];
    assert.ok(r1 !== r2 && sameReads(r1, r2));
    const done = run([...items, res("a", "ok")]);
    assert.ok(!sameReads(r1, reads(done) as ReadGroup));
    const props = (e: unknown, steps: ReadonlyMap<string, TraceMessage[]>) => ({
      id: (e as TaskGroup).key,
      blocks: (e as TaskGroup).blocks,
      steps,
      live: true,
    });
    const call = (tasks(first) as TaskGroup).blocks[0].call ?? "";
    const step = use("Read", "s1") as TraceMessage;
    const stepsMap = new Map([[call, [step]]]);
    assert.ok(sameTasks(props(tasks(first), stepsMap), props(tasks(again), stepsMap)));
    // the map is rebuilt on every update: the same lines in a new map and new arrays are the same
    assert.ok(
      sameTasks(props(tasks(first), stepsMap), props(tasks(again), new Map([[call, [step]]]))),
    );
    const more = new Map([[call, [step, use("Bash", "s2") as TraceMessage]]]);
    assert.ok(!sameTasks(props(tasks(first), stepsMap), props(tasks(again), more)));
    assert.ok(
      !sameTasks(
        props(tasks(first), stepsMap),
        props(tasks(run([...items, res("c", "x")])), stepsMap),
      ),
    );
    const th = (text: string, live: boolean): Thought => ({
      type: "thought",
      key: "k",
      row: use("Bash", "t") as never,
      text,
      live,
      ms: null,
      redacted: false,
    });
    const row = use("Bash", "t") as never;
    assert.ok(sameThought({ ...th("ab", true), row }, { ...th("cd", true), row }));
    assert.ok(!sameThought({ ...th("ab", true), row }, { ...th("abc", true), row }));
    assert.ok(!sameThought({ ...th("ab", true), row }, { ...th("ab", false), row }));
  }
});

test("test_lists_are_clipped_and_grouped_into_trees_and_diffs", () => {
  // clip keeps the head or the tail
  {
    const l = ["a", "b", "c", "d", "e"];
    assert.deepEqual(clipRows(l, 2), { shown: ["a", "b"], hidden: 3 });
    assert.deepEqual(clipRows(l, 2, "tail"), { shown: ["d", "e"], hidden: 3 });
    assert.deepEqual(clipRows(l, 5), { shown: l, hidden: 0 });
    assert.deepEqual(clipRows([], 3, "tail"), { shown: [], hidden: 0 });
  }
  // clipDiff stops at 40 lines or the ninth hunk
  {
    const hunk = (k: number) => [
      { k: "hunk" as const, t: `@@ ${k}` },
      { k: "add" as const, t: "+x" },
    ];
    const nine = Array.from({ length: 9 }, (_, i) => hunk(i)).flat();
    assert.deepEqual(clipDiff(nine), { shown: nine.slice(0, 16), hidden: 2 });
    const long = Array.from({ length: 60 }, () => ({ k: "ctx" as const, t: " y" }));
    assert.equal(clipDiff(long).shown.length, 40);
    assert.equal(clipDiff(long).hidden, 20);
  }
  // diffLines drops the header and classes each line
  {
    const d = diffLines(
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n--- a dash line\n",
    );
    assert.deepEqual(
      d.map((x) => x.k),
      ["hunk", "ctx", "del", "add", "del"],
    );
  }
  // editStat reads the server fields then the diff then the call
  {
    const diff = (
      input: Record<string, unknown> | undefined,
      text = "--- a/x.ts\n+++ b/x.ts\n+a\n+b\n-c",
    ) =>
      blocks(
        entries(
          [
            human(),
            use("Edit", "e", { file_path: "src/x.ts" }),
            trace("diff", { call: "e", text, input: input as never }),
          ],
          false,
        ),
      )[0];
    assert.deepEqual(editStat(diff({ file: "web/x.ts", add: 5, del: 1 })), {
      file: "web/x.ts",
      add: 5,
      del: 1,
      create: false,
    });
    // an old log: no fields, the call names the file, the diff counts
    assert.deepEqual(editStat(diff(undefined)), {
      file: "src/x.ts",
      add: 2,
      del: 1,
      create: false,
    });
  }
  assert.deepEqual(grepTree("a.ts:3:foo\na.ts:9:bar: baz\nC:\\w\\b.ts:12:x\n--\n"), [
    {
      file: "a.ts",
      rows: [
        { line: 3, text: "foo" },
        { line: 9, text: "bar: baz" },
      ],
    },
    { file: "C:\\w\\b.ts", rows: [{ line: 12, text: "x" }] },
  ]);
  // files-only mode: every line is a file
  assert.deepEqual(grepTree("a.ts\nb.ts\n"), [
    { file: "a.ts", rows: [] },
    { file: "b.ts", rows: [] },
  ]);
  assert.deepEqual(grepTree(""), []);
  // treeRows leads and cut
  {
    const g = [
      { text: "a", rows: [{ line: 1, text: "x" }] },
      { text: "b", rows: [] },
    ];
    assert.deepEqual(
      treeRows(g, 10).rows.map((r) => r.lead + r.text),
      ["|- a", "|  x", "'- b"],
    );
    const cut = treeRows(g, 2);
    assert.equal(cut.hidden, 1);
    assert.deepEqual(
      cut.rows.map((r) => r.lead),
      ["|- ", "|  "],
    );
    // the last group under its own lead has blanks under it
    assert.equal(treeRows([{ text: "a", rows: [{ text: "x" }] }], 5).rows[1].lead, "   ");
    assert.deepEqual(globPaths("a.ts\n\nb.ts\n"), ["a.ts", "b.ts"]);
    assert.deepEqual(globPaths("No files found"), []);
  }
  // edges: a grep over CRLF, a path with a colon and a number in it, a hit with an empty text
  assert.deepEqual(grepTree("a.ts:1:x\r\na.ts:2:\r\n"), [
    {
      file: "a.ts",
      rows: [
        { line: 1, text: "x" },
        { line: 2, text: "" },
      ],
    },
  ]);
  assert.deepEqual(grepTree("a.ts:1:12:34\n  \n"), [
    { file: "a.ts", rows: [{ line: 1, text: "12:34" }] },
  ]);
  assert.deepEqual(grepTree("Tiếng Việt.ts:7:đường"), [
    { file: "Tiếng Việt.ts", rows: [{ line: 7, text: "đường" }] },
  ]);
  // a diff over CRLF, an empty diff, a header with no hunk, and a note that git adds after the last line
  assert.deepEqual(
    diffLines("--- a/f\r\n+++ b/f\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n").map((x) => x.k),
    ["hunk", "del", "add"],
  );
  assert.deepEqual(diffLines(""), []);
  assert.deepEqual(diffLines("--- a/f\n+++ b/f\n"), []);
  assert.deepEqual(
    diffLines("@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n").map((x) => x.k),
    ["hunk", "del", "add", "ctx"],
  );
  // clip and clipDiff on their boundaries
  assert.deepEqual(clipRows([1, 2, 3], 0), { shown: [], hidden: 3 });
  assert.deepEqual(clipRows([1, 2, 3], 3, "tail"), { shown: [1, 2, 3], hidden: 0 });
  assert.deepEqual(clipDiff([]), { shown: [], hidden: 0 });
  const eight = Array.from({ length: 8 }, (_, i) => ({ k: "hunk" as const, t: `@@ ${i}` }));
  assert.deepEqual(clipDiff(eight), { shown: eight, hidden: 0 }); // eight hunks fit, the ninth does not
  assert.deepEqual(clipDiff(eight, 3), { shown: eight.slice(0, 3), hidden: 5 });
  // treeRows: nothing, and the cut falling inside the last group keeps the "more" lead
  assert.deepEqual(treeRows([], 5), { rows: [], hidden: 0 });
  assert.deepEqual(
    treeRows([{ text: "a", rows: [] }], 5).rows.map((r) => r.lead),
    ["'- "],
  );
  assert.deepEqual(
    treeRows([{ text: "a", rows: [{ text: "x" }, { text: "y" }] }], 2).rows.map((r) => r.lead),
    ["|- ", "|  "],
  );
});

test("test_durations_ranges_and_meters_read_short", () => {
  assert.equal(formatDuration(184), "184ms");
  assert.equal(formatDuration(1200), "1.2s");
  assert.equal(formatDuration(30_000), "30.0s");
  assert.equal(formatDuration(88_000), "1m28s");
  assert.equal(formatDuration(120_000), "2m00s");
  assert.equal(formatDuration(59_960), "1m00s");
  assert.equal(formatDuration(62_000), "1m02s");
  assert.equal(formatDuration(3_600_000), "60m00s");
  assert.equal(formatDuration(-5), "0ms");
  assert.deepEqual(readRange({}, { fromLine: 437, lines: 12 }), { from: 437, to: 448 });
  assert.deepEqual(readRange({ offset: 10, limit: 5 }, {}), { from: 10, to: 14 });
  assert.deepEqual(readRange({ limit: 5 }, {}), { from: 1, to: 5 });
  assert.deepEqual(readRange({ offset: 10 }, {}), { from: 10, to: undefined });
  assert.deepEqual(readRange({}, {}), {});
  assert.equal(rangeLabel({ from: 437, to: 448 }), ":437-448");
  assert.equal(rangeLabel({ from: 10 }), ":10-");
  assert.equal(rangeLabel({}), "");
  assert.deepEqual(meterBar(6, 12), { on: "██████", off: "░░░░░░" });
  assert.deepEqual(meterBar(0, 10), { on: "", off: "░░░░░░░░░░░░" });
  assert.equal(meterBar(5, null), null); // an empty bar would read as 0 %
  assert.deepEqual(meterBar(20, 10), { on: "████████████", off: "" });
  assert.equal(meterCount({ label: "tests passed", done: 11, total: null }), "11");
  assert.equal(meterCount({ label: "tests passed", done: 11, total: 40 }), "11/40");
  // the edges of fmtDur: one under a second, the rounding into a minute, and a time that is not a number
  const DURS: [number, string][] = [
    [0, "0ms"],
    [999, "999ms"],
    [999.6, "1000ms"],
    [1000, "1.0s"],
    [59_949, "59.9s"],
    [59_950, "1m00s"],
    [3_599_000, "59m59s"],
    [Number.NaN, "NaNmNaNs"], // BUG?: a NaN duration reads "NaNmNaNs", not a dash or 0ms
  ];
  for (const [ms, want] of DURS) assert.equal(formatDuration(ms), want, String(ms));
  // a result that names no line count falls back to the call, and a zero count is no range
  assert.deepEqual(readRange({ offset: 3 }, { fromLine: 9, lines: 0 }), {
    from: 3,
    to: undefined,
  });
  assert.deepEqual(readRange({ offset: "3", limit: "9" }, {}), {}); // a string is no number
  assert.deepEqual(readRange({ limit: 0 }, {}), { from: 1, to: 0 });
  // a bar over a total of zero is empty, and a negative count never draws below it
  assert.deepEqual(meterBar(5, 0), { on: "", off: "░░░░░░░░░░░░" });
  assert.deepEqual(meterBar(-3, 10), { on: "", off: "░░░░░░░░░░░░" });
  assert.deepEqual(meterBar(1, 2, 4), { on: "██", off: "░░" });
});

test("test_paths_targets_partial_input_and_spoken_text_read_plainly", () => {
  assert.deepEqual(pathParts("src/a/b.ts"), { dir: "src/a/", name: "b.ts" });
  assert.deepEqual(pathParts("C:\\w\\b.ts"), { dir: "C:\\w\\", name: "b.ts" });
  assert.deepEqual(pathParts("b.ts"), { dir: "", name: "b.ts" });
  assert.equal(target("Read", { file_path: "a.ts" }), "a.ts");
  assert.equal(target("Grep", { pattern: "foo", path: "src" }), "foo");
  assert.equal(target("WebFetch", { url: "https://x" }), "https://x");
  assert.equal(target("Bash", { command: "ls", description: "List" }), "List");
  assert.equal(target("Custom", { query: "q" }), "q");
  assert.equal(paramsLine({ query: "weather", n: 3 }), 'query="weather", n=3');
  assert.deepEqual(partialInput('{"command":"git status --short\\n  and git lo'), {
    command: "git status --short\n  and git lo",
  });
  assert.deepEqual(partialInput('{"file_path":"a.ts","limit":5}'), { file_path: "a.ts", limit: 5 });
  assert.deepEqual(partialInput('{"a":"x\\'), { a: "x" });
  assert.deepEqual(partialInput(""), {});
  assert.equal(relPath("D:/tmp/repo/web/a.ts", "D:/tmp/repo"), "web/a.ts");
  assert.equal(relPath("/home/me/repo/web/a.ts", "/home/me/repo"), "web/a.ts");
  // Windows separators, either way round; the path keeps its own
  assert.equal(relPath("D:\\tmp\\repo\\web\\a.ts", "D:\\tmp\\repo"), "web\\a.ts");
  assert.equal(relPath("D:\\tmp\\repo\\web\\a.ts", "D:/tmp/repo"), "web\\a.ts");
  assert.equal(relPath("D:/tmp/repo/web/a.ts", "D:\\tmp\\repo"), "web/a.ts");
  // a trailing slash on the root
  assert.equal(relPath("/home/me/repo/a.ts", "/home/me/repo/"), "a.ts");
  assert.equal(relPath("D:\\tmp\\repo\\a.ts", "D:\\tmp\\repo\\"), "a.ts");
  // a Windows path ignores case, a POSIX one does not
  assert.equal(relPath("d:/TMP/Repo/a.ts", "D:/tmp/repo"), "a.ts");
  assert.equal(relPath("/Home/me/repo/a.ts", "/home/me/repo"), "/Home/me/repo/a.ts");
  // outside the root, or only sharing its prefix: as it is
  assert.equal(relPath("D:/tmp/other/a.ts", "D:/tmp/repo"), "D:/tmp/other/a.ts");
  assert.equal(relPath("D:/tmp/repo2/a.ts", "D:/tmp/repo"), "D:/tmp/repo2/a.ts");
  assert.equal(relPath("/etc/hosts", "/home/me/repo"), "/etc/hosts");
  // the root itself, a relative path, no root
  assert.equal(relPath("D:/tmp/repo", "D:/tmp/repo"), ".");
  assert.equal(relPath("D:/tmp/repo/", "D:/tmp/repo"), ".");
  assert.equal(relPath("web/a.ts", "D:/tmp/repo"), "web/a.ts");
  assert.equal(relPath("/a/b.ts", ""), "/a/b.ts");
  assert.equal(unbullet("- Report exports keep the filter"), "Report exports keep the filter");
  assert.equal(unbullet("* Report exports"), "Report exports");
  assert.equal(unbullet("  - nested"), "nested");
  assert.equal(unbullet("-5 degrees"), "-5 degrees");
  assert.equal(unbullet("plain"), "plain");
  assert.equal(spoken(trace("text", { text: "hello" })), "software-engineer: hello");
  assert.equal(spoken(trace("text", { text: "hmm", input: { thinking: true } })), undefined);
  assert.equal(spoken(trace("tool_use", { text: "x" })), undefined);
  assert.equal(spoken({ type: "notify", channel: "", text: "note" } as ChannelMessage), "note");
});

test("test_text_of_a_tool_answer_is_cut_into_lines_counted_and_named_without_surprises", () => {
  const LINES: [string, string[]][] = [
    ["", []],
    ["\n", [""]], // the one blank line that is left
    ["a", ["a"]],
    ["a\n", ["a"]],
    ["a\r\nb\r\n", ["a", "b"]],
    ["a\n\nb", ["a", "", "b"]], // a blank line in the middle stays
    ["a\n\n", ["a", ""]], // only the one a trailing newline leaves is dropped
    ["Tiếng Việt\nđường", ["Tiếng Việt", "đường"]],
  ];
  for (const [text, want] of LINES) assert.deepEqual(splitLines(text), want, JSON.stringify(text));

  const FOUND: [string, number][] = [
    ["", 0],
    ["Nothing recorded yet.", 0],
    ["  nothing recorded", 0],
    ["- a fact\n- another\n", 2],
    ["- a fact\n\n- another\r\n", 2],
    ["recorded: nothing", 1], // only a text that starts with it says nothing was found
  ];
  for (const [text, want] of FOUND) assert.equal(foundCount(text), want, JSON.stringify(text));

  const BYTES: [number, string][] = [
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [12_600, "12.3 KB"],
    [1024 ** 2 - 1, "1024.0 KB"],
    [1024 ** 2, "1.0 MB"],
    [5 * 1024 ** 2, "5.0 MB"],
  ];
  for (const [n, want] of BYTES) assert.equal(formatBytes(n), want, String(n));

  const DOMAINS: [string, string][] = [
    ["https://www.a.com/x", "a.com"],
    ["http://sub.a.com:8080/x?y=1", "sub.a.com"],
    ["https://wwwx.a.com", "wwwx.a.com"], // only a leading `www.` goes
    ["https://TIẾNG.example", "xn--ting-hv5a.example"],
    ["not a url", "not a url"],
    ["", ""],
  ];
  for (const [url, want] of DOMAINS) assert.equal(domainOf(url), want, url);

  assert.equal(moreHead(7), "… 7 more lines");
  assert.equal(moreHead(1, "files"), "… 1 more files");
  assert.equal(moreTail(7, 10, 17), "… (7 earlier lines, showing 10 of 17)");
  assert.equal(KEPT.head(3), "… 3 more lines not kept");
  assert.equal(KEPT.tail(3), "… 3 earlier lines not kept");
});

test("test_what_an_agent_did_between_two_things_it_said_is_one_line_that_counts_it", () => {
  const items = [
    human(),
    trace("text", { text: "hm", input: { thinking: true } }),
    use("Read", "r1", { file_path: "a.ts" }),
    use("Read", "r2", { file_path: "a.ts" }),
    use("Grep", "g", { pattern: "x" }),
    use("Edit", "e1", { file_path: "a.ts" }),
    use("Edit", "e2", { file_path: "b.ts" }),
    use("Bash", "b", { command: "npm test" }),
    res("b", "boom", { isError: true }),
    use("TodoWrite", "t", { todos: [] }),
    trace("text", { text: "Done." }),
    use("remember", "m"),
    use("Bash", "o", { command: "ls" }),
    trace("tool_use", { tool: "Read", call: "q", role: "quality-assurance", input: {} }),
  ] as ChannelMessage[];
  const lines = folded(entries(items, false));
  const steps = lines.filter((e): e is FoldedCalls => "type" in e && e.type === "steps");
  assert.deepEqual(kinds(lines as Entry[]), ["human", "steps", "text", "steps", "steps"]);
  assert.deepEqual(steps.map(stepsText), [
    "Read 1 file, searched 1 time, changed 2 files, ran 1 command, 1 failed", // a file counts once; the list it kept does not
    "Ran 1 command, used 1 other tool",
    "Read 1 file", // another agent's: a line of its own
  ]);
  assert.equal(steps[0].row, steps[0].of[0].type === "thought" ? steps[0].of[0].row.id : -1);
  const thought = folded(entries(items.slice(0, 2), false))[1] as FoldedCalls;
  assert.equal(stepsText(thought), "Thought");
  // a subagent's card is no step: it stands on its own and parts what is around it
  const crew = folded(
    entries([human(), use("Bash", "x"), use("Agent", "s"), use("Bash", "y")], true),
  );
  assert.deepEqual(kinds(crew as Entry[]), ["human", "steps", "tasks", "steps"]);
});
