import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../src/wire.ts";
import {
  type Block,
  clip,
  clipDiff,
  diffLines,
  type Entry,
  editStat,
  entries,
  fmtDur,
  fmtTok,
  globPaths,
  grepTree,
  meterBar,
  meterCount,
  paramsLine,
  partialInput,
  pathParts,
  type ReadGroup,
  rangeLabel,
  readRange,
  relPath,
  rowIndex,
  sameBlock,
  sameReads,
  sameTasks,
  sameThought,
  spoken,
  type TaskGroup,
  type Thought,
  target,
  treeRows,
  unbullet,
} from "../web/src/blocks.ts";
import { merge } from "../web/src/feed.ts";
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
const human = () => ({ type: "human", feature_id: "", text: "go", id: ++n }) as ChannelMsg;
const use = (tool: string, call: string, input: Record<string, unknown> = {}) =>
  trace("tool_use", { tool, call, input, text: tool });
const res = (call: string, text = "", input: Record<string, unknown> = {}) =>
  trace("tool_result", { call, text, input });
const blocks = (es: Entry[]) => es.filter((e): e is Block => "type" in e && e.type === "block");
const kinds = (es: Entry[]) =>
  es.map((e) => ("rows" in e ? "run" : e.type === "trace" ? e.kind : e.type));

test("test_a_call_and_its_result_are_one_block_at_the_place_of_the_call", () => {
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
});

test("test_a_diff_joins_the_call_it_names_or_else_the_last_open_edit", () => {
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
});

test("test_a_background_shell_takes_the_progress_line_of_its_call", () => {
  const task = trace("task", { call: "b", text: "serving" });
  const own = entries([human(), use("Bash", "b"), task], true);
  assert.equal(blocks(own)[0].task, task);
  const ctx = entries([human(), use("Bash", "b")], true, {
    tasks: new Map([["b", task]]),
    results: new Map(),
  });
  assert.equal(blocks(ctx)[0].task, task);
});

test("test_state_is_failed_done_warning_cancelled_pending_running", () => {
  const state = (items: ChannelMsg[], live = true) =>
    blocks(entries([human(), ...items], live))[0].state;
  assert.equal(state([use("Bash", "a"), res("a", "boom", { is_error: true })]), "failed");
  assert.equal(state([use("Bash", "a"), res("a", "ok")]), "done");
  assert.equal(state([use("Grep", "a"), res("a", "", { matches: 0 })]), "warning");
  assert.equal(state([use("Glob", "a"), res("a", "", { files: 0 })]), "warning");
  assert.equal(state([use("Read", "a"), res("a", "x", { truncated: true })]), "warning");
  assert.equal(state([use("Bash", "a"), res("a", "x", { timed_out_ms: 1000 })]), "warning");
  assert.equal(state([use("Bash", "a"), res("a", "x", { interrupted: true })]), "cancelled");
  assert.equal(state([trace("delta", { tool: "Bash", call: "a", text: "{" })]), "pending");
  assert.equal(state([use("Bash", "a")]), "running");
  assert.equal(state([use("Bash", "a")], false), "cancelled");
  // a call left open by an earlier turn is not running in this one
  const old = entries([human(), use("Bash", "o"), human(), use("Bash", "n")], true);
  assert.deepEqual(
    blocks(old).map((b) => b.state),
    ["cancelled", "running"],
  );
  // an error beats an interruption; an error on a Grep with no hit is still failed
  assert.equal(
    state([use("Grep", "a"), res("a", "bad", { is_error: true, matches: 0 })]),
    "failed",
  );
});

test("test_a_streaming_call_becomes_its_block_when_the_call_settles", () => {
  const live = entries([human(), trace("delta", { tool: "Bash", call: "a", text: "{" })], true);
  const done = entries([human(), use("Bash", "a")], true);
  assert.equal(blocks(live)[0].key, blocks(done)[0].key);
});

test("test_reads_in_a_row_by_one_agent_make_a_group_and_prose_splits_them", () => {
  const rows = (items: ChannelMsg[]) => kinds(entries([human(), ...items], false));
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
  assert.deepEqual(rows([use("Read", "a"), use("Read", "b"), use("Grep", "g"), use("Read", "c")]), [
    "human",
    "reads",
    "block",
    "block",
  ]);
  const other = use("Read", "b");
  other.role = "ui-engineer";
  assert.deepEqual(rows([use("Read", "a"), other]), ["human", "block", "block"]);
  // a line no row shows does not split a group
  assert.deepEqual(
    rows([use("Read", "a"), { type: "state", feature_id: "" } as ChannelMsg, use("Read", "b")]),
    ["human", "reads"],
  );
  const g = entries([use("Read", "a"), use("Read", "b"), use("Read", "c")], false)[0];
  assert.ok("blocks" in g && g.blocks.length === 3 && g.key === "r-a");
});

test("test_agent_calls_in_a_row_make_a_task_group_even_a_lone_one", () => {
  const out = entries(
    [human(), use("Agent", "a"), use("Agent", "b"), use("Bash", "x"), use("Agent", "c")],
    false,
  );
  assert.deepEqual(kinds(out), ["human", "tasks", "block", "tasks"]);
  const first = out[1];
  assert.ok("blocks" in first && first.blocks.length === 2);
});

test("test_an_agent_block_stands_as_its_subagent_does", () => {
  const ctx = (status?: string, result?: Trace) => ({
    tasks: new Map(status ? [["a", trace("task", { call: "a", input: { status } })]] : []),
    results: new Map(result ? [["a", result]] : []),
  });
  const state = (c: ReturnType<typeof ctx>, live = false) =>
    blocks(entries([human(), use("Agent", "a")], live, c)).length
      ? undefined
      : (entries([human(), use("Agent", "a")], live, c)[1] as { blocks: Block[] }).blocks[0].state;
  assert.equal(state(ctx()), "running");
  assert.equal(state(ctx("completed")), "done");
  assert.equal(state(ctx("failed")), "failed");
  assert.equal(state(ctx(undefined, res("a", "fin"))), "done");
});

test("test_thinking_is_a_thought_and_stays_apart_from_the_words", () => {
  const out = entries(
    [
      human(),
      trace("delta", { text: "hmm", input: { thinking: true } }),
      trace("text", { text: "t", input: { thinking: true, duration_ms: 2400 } }),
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
});

test("test_merge_keeps_a_thinking_stream_and_a_prose_stream_apart", () => {
  const think = (text: string) =>
    trace("delta", { text, input: { thinking: true }, id: undefined }) as ChannelMsg;
  const say = (text: string) => trace("delta", { text, id: undefined }) as ChannelMsg;
  const m = merge([], [think("a"), think("b"), say("c"), say("d")]);
  assert.deepEqual(
    m.map((x) => (x.type === "trace" ? x.text : "")),
    ["ab", "cd"],
  );
  // the settled thinking replaces the live thinking, not the prose
  const settled = trace("text", { text: "ab!", input: { thinking: true } }) as ChannelMsg;
  const after = merge(m, [settled]);
  assert.deepEqual(
    after.map((x) => (x.type === "trace" ? x.text : "")),
    ["ab!", "cd"],
  );
});

test("test_rows_inside_a_block_point_at_the_block_and_its_group", () => {
  const a = use("Read", "a");
  const b = use("Read", "b");
  const ra = res("a");
  const es = entries([human(), a, b, ra, res("b")], false);
  const idx = rowIndex(es);
  assert.deepEqual(idx.get(ra.id as number), { at: a.id as number, keys: ["a", "b"] });
  assert.deepEqual(idx.get(b.id as number)?.keys, ["a", "b"]);
});

test("test_a_block_draws_again_only_when_what_it_shows_changed", () => {
  const items = [human(), use("Bash", "a")];
  const x = blocks(entries(items, true))[0];
  const same = blocks(entries(items, true))[0];
  assert.ok(x !== same && sameBlock(x, same));
  const r = res("a", "ok");
  assert.ok(!sameBlock(x, blocks(entries([...items, r], true))[0]));
});

test("test_clip_keeps_the_head_or_the_tail", () => {
  const l = ["a", "b", "c", "d", "e"];
  assert.deepEqual(clip(l, 2), { shown: ["a", "b"], hidden: 3 });
  assert.deepEqual(clip(l, 2, "tail"), { shown: ["d", "e"], hidden: 3 });
  assert.deepEqual(clip(l, 5), { shown: l, hidden: 0 });
  assert.deepEqual(clip([], 3, "tail"), { shown: [], hidden: 0 });
});

test("test_clipDiff_stops_at_40_lines_or_the_ninth_hunk", () => {
  const hunk = (k: number) => [
    { k: "hunk" as const, t: `@@ ${k}` },
    { k: "add" as const, t: "+x" },
  ];
  const nine = Array.from({ length: 9 }, (_, i) => hunk(i)).flat();
  assert.deepEqual(clipDiff(nine), { shown: nine.slice(0, 16), hidden: 2 });
  const long = Array.from({ length: 60 }, () => ({ k: "ctx" as const, t: " y" }));
  assert.equal(clipDiff(long).shown.length, 40);
  assert.equal(clipDiff(long).hidden, 20);
});

test("test_diffLines_drops_the_header_and_classes_each_line", () => {
  const d = diffLines(
    "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n--- a dash line\n",
  );
  assert.deepEqual(
    d.map((x) => x.k),
    ["hunk", "ctx", "del", "add", "del"],
  );
});

test("test_editStat_reads_the_server_fields_then_the_diff_then_the_call", () => {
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
  assert.deepEqual(editStat(diff(undefined)), { file: "src/x.ts", add: 2, del: 1, create: false });
});

test("test_grepTree_groups_hits_by_file", () => {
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
});

test("test_treeRows_leads_and_cut", () => {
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
});

test("test_fmtDur_and_fmtTok", () => {
  assert.equal(fmtDur(184), "184ms");
  assert.equal(fmtDur(1200), "1.2s");
  assert.equal(fmtDur(30_000), "30.0s");
  assert.equal(fmtDur(88_000), "1m28s");
  assert.equal(fmtDur(120_000), "2m00s");
  assert.equal(fmtDur(59_960), "1m00s");
  assert.equal(fmtDur(62_000), "1m02s");
  assert.equal(fmtDur(3_600_000), "60m00s");
  assert.equal(fmtDur(-5), "0ms");
  assert.equal(fmtTok(950), "950");
  assert.equal(fmtTok(32_100), "32.1K");
  assert.equal(fmtTok(1_240_000), "1.2M");
});

test("test_pathParts_target_and_params", () => {
  assert.deepEqual(pathParts("src/a/b.ts"), { dir: "src/a/", name: "b.ts" });
  assert.deepEqual(pathParts("C:\\w\\b.ts"), { dir: "C:\\w\\", name: "b.ts" });
  assert.deepEqual(pathParts("b.ts"), { dir: "", name: "b.ts" });
  assert.equal(target("Read", { file_path: "a.ts" }), "a.ts");
  assert.equal(target("Grep", { pattern: "foo", path: "src" }), "foo");
  assert.equal(target("WebFetch", { url: "https://x" }), "https://x");
  assert.equal(target("Bash", { command: "ls", description: "List" }), "List");
  assert.equal(target("Custom", { query: "q" }), "q");
  assert.equal(paramsLine({ query: "weather", n: 3 }), 'query="weather", n=3');
});

test("test_partialInput_reads_the_arguments_written_so_far", () => {
  assert.deepEqual(partialInput('{"command":"git status --short\\n  and git lo'), {
    command: "git status --short\n  and git lo",
  });
  assert.deepEqual(partialInput('{"file_path":"a.ts","limit":5}'), { file_path: "a.ts", limit: 5 });
  assert.deepEqual(partialInput('{"a":"x\\'), { a: "x" });
  assert.deepEqual(partialInput(""), {});
});

test("test_readRange_prefers_the_result_then_the_call", () => {
  assert.deepEqual(readRange({}, { from_line: 437, lines: 12 }), { from: 437, to: 448 });
  assert.deepEqual(readRange({ offset: 10, limit: 5 }, {}), { from: 10, to: 14 });
  assert.deepEqual(readRange({ limit: 5 }, {}), { from: 1, to: 5 });
  assert.deepEqual(readRange({ offset: 10 }, {}), { from: 10, to: undefined });
  assert.deepEqual(readRange({}, {}), {});
  assert.equal(rangeLabel({ from: 437, to: 448 }), ":437-448");
  assert.equal(rangeLabel({ from: 10 }), ":10-");
  assert.equal(rangeLabel({}), "");
});

test("test_meterBar_has_twelve_cells_and_none_while_the_total_is_unknown", () => {
  assert.deepEqual(meterBar(6, 12), { on: "██████", off: "░░░░░░" });
  assert.deepEqual(meterBar(0, 10), { on: "", off: "░░░░░░░░░░░░" });
  assert.equal(meterBar(5, null), null); // an empty bar would read as 0 %
  assert.deepEqual(meterBar(20, 10), { on: "████████████", off: "" });
  assert.equal(meterCount({ label: "tests passed", done: 11, total: null }), "11");
  assert.equal(meterCount({ label: "tests passed", done: 11, total: 40 }), "11/40");
});

test("test_relPath_shows_a_path_inside_the_repo_from_its_root", () => {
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
});

test("test_unbullet_drops_a_list_bullet_of_a_memory_row", () => {
  assert.equal(unbullet("- Report exports keep the filter"), "Report exports keep the filter");
  assert.equal(unbullet("* Report exports"), "Report exports");
  assert.equal(unbullet("  - nested"), "nested");
  assert.equal(unbullet("-5 degrees"), "-5 degrees");
  assert.equal(unbullet("plain"), "plain");
});

test("test_thinking_is_never_read_out_to_a_screen_reader", () => {
  assert.equal(spoken(trace("text", { text: "hello" })), "software-engineer: hello");
  assert.equal(spoken(trace("text", { text: "hmm", input: { thinking: true } })), undefined);
  assert.equal(spoken(trace("tool_use", { text: "x" })), undefined);
  assert.equal(spoken({ type: "notify", feature_id: "", text: "note" } as ChannelMsg), "note");
});

test("test_thought_read_and_task_groups_draw_again_only_when_what_they_show_changed", () => {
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
  const props = (e: unknown, steps: ReadonlyMap<string, Trace[]>) => ({
    id: (e as TaskGroup).key,
    blocks: (e as TaskGroup).blocks,
    steps,
    live: true,
  });
  const call = (tasks(first) as TaskGroup).blocks[0].call ?? "";
  const step = use("Read", "s1") as Trace;
  const stepsMap = new Map([[call, [step]]]);
  assert.ok(sameTasks(props(tasks(first), stepsMap), props(tasks(again), stepsMap)));
  // the map is rebuilt on every update: the same lines in a new map and new arrays are the same
  assert.ok(
    sameTasks(props(tasks(first), stepsMap), props(tasks(again), new Map([[call, [step]]]))),
  );
  const more = new Map([[call, [step, use("Bash", "s2") as Trace]]]);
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
});
