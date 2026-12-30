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
  entriesOf,
  entryIndexByRowId,
  type FoldedCalls,
  foldSteps,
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
  targetOf,
  treeRows,
  unbullet,
} from "../../ui/src/blocks.ts";
import { mergeLiveBatch } from "../../ui/src/feed.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

let lastRowId = 0;
const trace = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind,
    text: "",
    id: ++lastRowId,
    ...extra,
  }) as TraceMessage;
const human = (): ChannelMessage =>
  ({ type: "human", channel: "", text: "go", id: ++lastRowId }) as ChannelMessage;
const toolUse = (tool: string, call: string, input: Record<string, unknown> = {}): TraceMessage =>
  trace("tool_use", { tool, call, input, text: tool });
const toolResult = (call: string, text = "", input: Record<string, unknown> = {}): TraceMessage =>
  trace("tool_result", { call, text, input });
const blocks = (list: Entry[]): ToolBlock[] =>
  list.filter((entry): entry is ToolBlock => "type" in entry && entry.type === "block");
const kindOf = (entry: Entry): string => {
  if (entry.type === "run") return "run";
  return entry.type === "trace" ? entry.kind : entry.type;
};
const kinds = (list: Entry[]): string[] => list.map(kindOf);

test("test_a_call_and_its_result_are_one_block_and_its_state_says_how_it_went", () => {
  function aCallAndItsResultAreOneBlockAtThePlaceOfTheCall(): void {
    const [block, ...rest] = entriesOf(
      [
        human(),
        toolUse("Bash", "a", { command: "ls" }),
        toolUse("Read", "r"),
        toolResult("a", "out"),
        toolResult("r", "x"),
      ],
      true,
    ).slice(1);
    assert.equal(rest.length, 1);
    assert.ok("type" in block && block.type === "block");
    assert.equal(block.key, "a");
    assert.equal(block.result?.text, "out");
    assert.equal(block.state, "done");
  }
  aCallAndItsResultAreOneBlockAtThePlaceOfTheCall();
  function aDiffJoinsTheCallItNamesOrElseTheLastOpenEdit(): void {
    const named = entriesOf(
      [human(), toolUse("Edit", "e"), trace("diff", { call: "e", text: "@@" })],
      false,
    );
    assert.equal(blocks(named)[0].result?.kind, "diff");
    const old = entriesOf(
      [human(), toolUse("Edit", "e"), toolUse("Bash", "b"), trace("diff", { text: "@@" })],
      false,
    );
    assert.equal(blocks(old).length, 2);
    assert.equal(blocks(old)[0].result?.kind, "diff");
    assert.equal(blocks(old)[1].result, undefined);
  }
  aDiffJoinsTheCallItNamesOrElseTheLastOpenEdit();
  function aBackgroundShellTakesTheProgressLineOfItsCall(): void {
    const task = trace("task", { call: "b", text: "serving" });
    const own = entriesOf([human(), toolUse("Bash", "b"), task], true);
    assert.equal(blocks(own)[0].task, task);
    const liveTurn = entriesOf([human(), toolUse("Bash", "b")], true, {
      tasks: new Map([["b", task]]),
      results: new Map(),
    });
    assert.equal(blocks(liveTurn)[0].task, task);
  }
  aBackgroundShellTakesTheProgressLineOfItsCall();
  function stateIsFailedDoneWarningStoppedPendingRunning(): void {
    const state = (items: ChannelMessage[], live = true): ToolBlock["state"] =>
      blocks(entriesOf([human(), ...items], live))[0].state;
    assert.equal(
      state([toolUse("Bash", "a"), toolResult("a", "boom", { isError: true })]),
      "failed",
    );
    assert.equal(state([toolUse("Bash", "a"), toolResult("a", "ok")]), "done");
    assert.equal(state([toolUse("Grep", "a"), toolResult("a", "", { matches: 0 })]), "warning");
    assert.equal(state([toolUse("Glob", "a"), toolResult("a", "", { files: 0 })]), "warning");
    assert.equal(
      state([toolUse("Read", "a"), toolResult("a", "x", { truncated: true })]),
      "warning",
    );
    assert.equal(
      state([toolUse("Bash", "a"), toolResult("a", "x", { timedOutMs: 1000 })]),
      "warning",
    );
    assert.equal(
      state([toolUse("Bash", "a"), toolResult("a", "x", { interrupted: true })]),
      "stopped",
    );
    assert.equal(state([trace("delta", { tool: "Bash", call: "a", text: "{" })]), "pending");
    assert.equal(state([toolUse("Bash", "a")]), "running");
    assert.equal(state([toolUse("Bash", "a")], false), "stopped");
    const old = entriesOf([human(), toolUse("Bash", "o"), human(), toolUse("Bash", "n")], true);
    assert.deepEqual(
      blocks(old).map((b) => b.state),
      ["stopped", "running"],
      "a call left open by an earlier turn is not running in this one",
    );
    assert.equal(
      state([toolUse("Grep", "a"), toolResult("a", "bad", { isError: true, matches: 0 })]),
      "failed",
      "an error beats an interruption; an error on a Grep with no hit is still failed",
    );
  }
  stateIsFailedDoneWarningStoppedPendingRunning();
  function aStreamingCallBecomesItsBlockWhenTheCallSettles(): void {
    const live = entriesOf([human(), trace("delta", { tool: "Bash", call: "a", text: "{" })], true);
    const done = entriesOf([human(), toolUse("Bash", "a")], true);
    assert.equal(blocks(live)[0].key, blocks(done)[0].key);
  }
  aStreamingCallBecomesItsBlockWhenTheCallSettles();
});

test("test_reads_and_agent_calls_in_a_row_make_groups_and_an_agent_block_stands_as_its_subagent", () => {
  function readsInARowByOneAgentMakeAGroupAndProseSplitsThem(): void {
    const rows = (items: ChannelMessage[]): string[] =>
      kinds(entriesOf([human(), ...items], false));
    assert.deepEqual(
      rows([toolUse("Read", "a"), toolUse("Read", "b"), toolResult("a"), toolResult("b")]),
      ["human", "reads"],
    );
    assert.deepEqual(rows([toolUse("Read", "a")]), ["human", "block"]);
    assert.deepEqual(
      rows([toolUse("Read", "a"), trace("text", { text: "hm" }), toolUse("Read", "b")]),
      ["human", "block", "text", "block"],
    );
    assert.deepEqual(
      rows([
        toolUse("Read", "a"),
        toolUse("Read", "b"),
        toolUse("Grep", "g"),
        toolUse("Read", "c"),
      ]),
      ["human", "reads", "block", "block"],
    );
    const other = toolUse("Read", "b");
    other.role = "ui-engineer";
    assert.deepEqual(rows([toolUse("Read", "a"), other]), ["human", "block", "block"]);
    assert.deepEqual(
      rows([
        toolUse("Read", "a"),
        { type: "state", channel: "" } as ChannelMessage,
        toolUse("Read", "b"),
      ]),
      ["human", "reads"],
      "a line no row shows does not split a group",
    );
    const group = entriesOf(
      [toolUse("Read", "a"), toolUse("Read", "b"), toolUse("Read", "c")],
      false,
    )[0];
    assert.ok("blocks" in group && group.blocks.length === 3 && group.key === "r-a");
  }
  readsInARowByOneAgentMakeAGroupAndProseSplitsThem();
  function agentCallsInARowMakeATaskGroupEvenALoneOne(): void {
    const out = entriesOf(
      [
        human(),
        toolUse("Agent", "a"),
        toolUse("Agent", "b"),
        toolUse("Bash", "x"),
        toolUse("Agent", "c"),
      ],
      false,
    );
    assert.deepEqual(kinds(out), ["human", "tasks", "block", "tasks"]);
    const first = out[1];
    assert.ok("blocks" in first && first.blocks.length === 2);
  }
  agentCallsInARowMakeATaskGroupEvenALoneOne();
  function anAgentBlockStandsAsItsSubagentDoes(): void {
    const liveTurn = (
      status?: string,
      result?: TraceMessage,
    ): { tasks: Map<string, TraceMessage>; results: Map<string, TraceMessage> } => ({
      tasks: new Map(status ? [["a", trace("task", { call: "a", input: { status } })]] : []),
      results: new Map(result ? [["a", result]] : []),
    });
    const state = (
      turn: ReturnType<typeof liveTurn>,
      live = false,
    ): ToolBlock["state"] | undefined =>
      blocks(entriesOf([human(), toolUse("Agent", "a")], live, turn)).length
        ? undefined
        : (entriesOf([human(), toolUse("Agent", "a")], live, turn)[1] as { blocks: ToolBlock[] })
            .blocks[0].state;
    assert.equal(state(liveTurn()), "running");
    assert.equal(state(liveTurn("completed")), "done");
    assert.equal(state(liveTurn("failed")), "failed");
    assert.equal(state(liveTurn(undefined, toolResult("a", "fin"))), "done");
  }
  anAgentBlockStandsAsItsSubagentDoes();
});

test("test_thinking_is_a_thought_apart_from_the_words_and_rows_point_at_their_block", () => {
  function thinkingIsAThoughtAndStaysApartFromTheWords(): void {
    const out = entriesOf(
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
    assert.ok(live.live && !live.redacted && live.durationMs === null);
    assert.ok(!done.live && done.durationMs === 2400 && done.text === "t");
    assert.ok(redacted.redacted);
  }
  thinkingIsAThoughtAndStaysApartFromTheWords();
  function mergeKeepsAThinkingStreamAndAProseStreamApart(): void {
    const think = (text: string): ChannelMessage =>
      trace("delta", { text, input: { thinking: true }, id: undefined }) as ChannelMessage;
    const say = (text: string): ChannelMessage =>
      trace("delta", { text, id: undefined }) as ChannelMessage;
    const merged = mergeLiveBatch([], [think("a"), think("b"), say("c"), say("d")]);
    assert.deepEqual(
      merged.map((x) => (x.type === "trace" ? x.text : "")),
      ["ab", "cd"],
    );
    const settled = trace("text", { text: "ab!", input: { thinking: true } }) as ChannelMessage;
    const after = mergeLiveBatch(merged, [settled]);
    assert.deepEqual(
      after.map((x) => (x.type === "trace" ? x.text : "")),
      ["ab!", "cd"],
      "the settled thinking replaces the live thinking, not the prose",
    );
  }
  mergeKeepsAThinkingStreamAndAProseStreamApart();
  function rowsInsideABlockPointAtTheBlockAndItsGroup(): void {
    const firstRead = toolUse("Read", "a");
    const secondRead = toolUse("Read", "b");
    const firstResult = toolResult("a");
    const grouped = entriesOf(
      [human(), firstRead, secondRead, firstResult, toolResult("b")],
      false,
    );
    const index = entryIndexByRowId(grouped);
    assert.deepEqual(index.get(firstResult.id as number), {
      rowId: firstRead.id as number,
      keys: ["a", "b"],
    });
    assert.deepEqual(index.get(secondRead.id as number)?.keys, ["a", "b"]);
  }
  rowsInsideABlockPointAtTheBlockAndItsGroup();
});

test("test_a_block_a_group_or_a_thought_draws_again_only_when_what_it_shows_changed", () => {
  function aBlockDrawsAgainOnlyWhenWhatItShowsChanged(): void {
    const items = [human(), toolUse("Bash", "a")];
    const x = blocks(entriesOf(items, true))[0];
    const same = blocks(entriesOf(items, true))[0];
    assert.ok(x !== same && blockLooksSame(x, same));
    const answered = toolResult("a", "ok");
    assert.ok(!blockLooksSame(x, blocks(entriesOf([...items, answered], true))[0]));
  }
  aBlockDrawsAgainOnlyWhenWhatItShowsChanged();
  function thoughtReadAndTaskGroupsDrawAgainOnlyWhenWhatTheyShowChanged(): void {
    const items = [human(), toolUse("Read", "a"), toolUse("Read", "b"), toolUse("Agent", "c")];
    const run = (lines: typeof items): Entry[] => entriesOf(lines, true);
    const first = run(items);
    const again = run(items);
    const reads = (list: Entry[]): Entry | undefined =>
      list.find((entry) => "type" in entry && entry.type === "reads");
    const tasks = (list: Entry[]): Entry | undefined =>
      list.find((entry) => "type" in entry && entry.type === "tasks");
    const [r1, r2] = [reads(first), reads(again)] as ReadGroup[];
    assert.ok(r1 !== r2 && sameReads(r1, r2));
    const done = run([...items, toolResult("a", "ok")]);
    assert.ok(!sameReads(r1, reads(done) as ReadGroup));
    const props = (
      group: unknown,
      steps: ReadonlyMap<string, TraceMessage[]>,
    ): Parameters<typeof sameTasks>[0] => ({
      id: (group as TaskGroup).key,
      blocks: (group as TaskGroup).blocks,
      steps,
      live: true,
    });
    const call = (tasks(first) as TaskGroup).blocks[0].call ?? "";
    const step = toolUse("Read", "s1") as TraceMessage;
    const stepsMap = new Map([[call, [step]]]);
    assert.ok(sameTasks(props(tasks(first), stepsMap), props(tasks(again), stepsMap)));
    assert.ok(
      sameTasks(props(tasks(first), stepsMap), props(tasks(again), new Map([[call, [step]]]))),
      "the map is rebuilt on every update: the same lines in a new map and new arrays are the same",
    );
    const more = new Map([[call, [step, toolUse("Bash", "s2") as TraceMessage]]]);
    assert.ok(!sameTasks(props(tasks(first), stepsMap), props(tasks(again), more)));
    assert.ok(
      !sameTasks(
        props(tasks(first), stepsMap),
        props(tasks(run([...items, toolResult("c", "x")])), stepsMap),
      ),
    );
    const thoughtOf = (text: string, live: boolean): Thought => ({
      type: "thought",
      key: "k",
      row: toolUse("Bash", "t") as never,
      text,
      live,
      durationMs: null,
      redacted: false,
    });
    const row = toolUse("Bash", "t") as never;
    assert.ok(sameThought({ ...thoughtOf("ab", true), row }, { ...thoughtOf("cd", true), row }));
    assert.ok(!sameThought({ ...thoughtOf("ab", true), row }, { ...thoughtOf("abc", true), row }));
    assert.ok(!sameThought({ ...thoughtOf("ab", true), row }, { ...thoughtOf("ab", false), row }));
  }
  thoughtReadAndTaskGroupsDrawAgainOnlyWhenWhatTheyShowChanged();
});

test("test_lists_are_clipped_and_grouped_into_trees_and_diffs", () => {
  function clipKeepsTheHeadOrTheTail(): void {
    const letters = ["a", "b", "c", "d", "e"];
    assert.deepEqual(clipRows(letters, 2), { shown: ["a", "b"], hidden: 3 });
    assert.deepEqual(clipRows(letters, 2, "tail"), { shown: ["d", "e"], hidden: 3 });
    assert.deepEqual(clipRows(letters, 5), { shown: letters, hidden: 0 });
    assert.deepEqual(clipRows([], 3, "tail"), { shown: [], hidden: 0 });
  }
  clipKeepsTheHeadOrTheTail();
  function clipdiffStopsAt40LinesOrTheNinthHunk(): void {
    const hunk = (number: number): Parameters<typeof clipDiff>[0] => [
      { kind: "hunk" as const, text: `@@ ${number}` },
      { kind: "added" as const, text: "+x" },
    ];
    const nine = Array.from({ length: 9 }, (_, i) => hunk(i)).flat();
    assert.deepEqual(clipDiff(nine), { shown: nine.slice(0, 16), hidden: 2 });
    const long = Array.from({ length: 60 }, () => ({ kind: "context" as const, text: " y" }));
    assert.equal(clipDiff(long).shown.length, 40);
    assert.equal(clipDiff(long).hidden, 20);
  }
  clipdiffStopsAt40LinesOrTheNinthHunk();
  function difflinesDropsTheHeaderAndClassesEachLine(): void {
    const lines = diffLines(
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n--- a dash line\n",
    );
    assert.deepEqual(
      lines.map((x) => x.kind),
      ["hunk", "context", "removed", "added", "removed"],
    );
  }
  difflinesDropsTheHeaderAndClassesEachLine();
  function editstatReadsTheServerFieldsThenTheDiffThenTheCall(): void {
    const diff = (
      input: Record<string, unknown> | undefined,
      text = "--- a/x.ts\n+++ b/x.ts\n+a\n+b\n-c",
    ): ToolBlock =>
      blocks(
        entriesOf(
          [
            human(),
            toolUse("Edit", "e", { file_path: "src/x.ts" }),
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
    assert.deepEqual(
      editStat(diff(undefined)),
      {
        file: "src/x.ts",
        add: 2,
        del: 1,
        create: false,
      },
      "an old log: no fields, the call names the file, the diff counts",
    );
  }
  editstatReadsTheServerFieldsThenTheDiffThenTheCall();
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
  assert.deepEqual(
    grepTree("a.ts\nb.ts\n"),
    [
      { file: "a.ts", rows: [] },
      { file: "b.ts", rows: [] },
    ],
    "files-only mode: every line is a file",
  );
  assert.deepEqual(grepTree(""), []);
  function treerowsLeadsAndCut(): void {
    const groups = [
      { text: "a", rows: [{ line: 1, text: "x" }] },
      { text: "b", rows: [] },
    ];
    assert.deepEqual(
      treeRows(groups, 10).rows.map((r) => r.lead + r.text),
      ["|- a", "|  x", "'- b"],
    );
    const cut = treeRows(groups, 2);
    assert.equal(cut.hidden, 1);
    assert.deepEqual(
      cut.rows.map((r) => r.lead),
      ["|- ", "|  "],
    );
    assert.equal(
      treeRows([{ text: "a", rows: [{ text: "x" }] }], 5).rows[1].lead,
      "   ",
      "the last group under its own lead has blanks under it",
    );
    assert.deepEqual(globPaths("a.ts\n\nb.ts\n"), ["a.ts", "b.ts"]);
    assert.deepEqual(globPaths("No files found"), []);
  }
  treerowsLeadsAndCut();
  assert.deepEqual(
    grepTree("a.ts:1:x\r\na.ts:2:\r\n"),
    [
      {
        file: "a.ts",
        rows: [
          { line: 1, text: "x" },
          { line: 2, text: "" },
        ],
      },
    ],
    "edges: a grep over CRLF, a path with a colon and a number in it, a hit with an empty text",
  );
  assert.deepEqual(grepTree("a.ts:1:12:34\n  \n"), [
    { file: "a.ts", rows: [{ line: 1, text: "12:34" }] },
  ]);
  assert.deepEqual(grepTree("Tiếng Việt.ts:7:đường"), [
    { file: "Tiếng Việt.ts", rows: [{ line: 7, text: "đường" }] },
  ]);
  assert.deepEqual(
    diffLines("--- a/f\r\n+++ b/f\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n").map((x) => x.kind),
    ["hunk", "removed", "added"],
    "a diff over CRLF, an empty diff, a header with no hunk, and a note that git adds after the last line",
  );
  assert.deepEqual(diffLines(""), []);
  assert.deepEqual(diffLines("--- a/f\n+++ b/f\n"), []);
  assert.deepEqual(
    diffLines("@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n").map((x) => x.kind),
    ["hunk", "removed", "added", "context"],
  );
  assert.deepEqual(
    clipRows([1, 2, 3], 0),
    { shown: [], hidden: 3 },
    "clip and clipDiff on their boundaries",
  );
  assert.deepEqual(clipRows([1, 2, 3], 3, "tail"), { shown: [1, 2, 3], hidden: 0 });
  assert.deepEqual(clipDiff([]), { shown: [], hidden: 0 });
  const eight = Array.from({ length: 8 }, (_, i) => ({ kind: "hunk" as const, text: `@@ ${i}` }));
  assert.deepEqual(
    clipDiff(eight),
    { shown: eight, hidden: 0 },
    "eight hunks fit, the ninth does not",
  );
  assert.deepEqual(clipDiff(eight, 3), { shown: eight.slice(0, 3), hidden: 5 });
  assert.deepEqual(
    treeRows([], 5),
    { rows: [], hidden: 0 },
    'treeRows: nothing, and the cut falling inside the last group keeps the "more" lead',
  );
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
  assert.deepEqual(readRange({}, { fromLine: 437, lines: 12 }), { from: 437, until: 448 });
  assert.deepEqual(readRange({ offset: 10, limit: 5 }, {}), { from: 10, until: 14 });
  assert.deepEqual(readRange({ limit: 5 }, {}), { from: 1, until: 5 });
  assert.deepEqual(readRange({ offset: 10 }, {}), { from: 10, until: undefined });
  assert.deepEqual(readRange({}, {}), {});
  assert.equal(rangeLabel({ from: 437, until: 448 }), ":437-448");
  assert.equal(rangeLabel({ from: 10 }), ":10-");
  assert.equal(rangeLabel({}), "");
  assert.deepEqual(meterBar(6, 12), { filled: "██████", empty: "░░░░░░" });
  assert.deepEqual(meterBar(0, 10), { filled: "", empty: "░░░░░░░░░░░░" });
  assert.equal(meterBar(5, null), null, "an empty bar would read as 0 %");
  assert.deepEqual(meterBar(20, 10), { filled: "████████████", empty: "" });
  assert.equal(meterCount({ label: "tests passed", done: 11, total: null }), "11");
  assert.equal(meterCount({ label: "tests passed", done: 11, total: 40 }), "11/40");
  const DURS: [number, string][] = [
    [0, "0ms"],
    [999, "999ms"],
    [999.6, "1000ms"],
    [1000, "1.0s"],
    [59_949, "59.9s"],
    [59_950, "1m00s"],
    [3_599_000, "59m59s"],
    [Number.NaN, "NaNmNaNs"],
  ];
  for (const [durationMs, want] of DURS)
    assert.equal(formatDuration(durationMs), want, String(durationMs));
  assert.deepEqual(
    readRange({ offset: 3 }, { fromLine: 9, lines: 0 }),
    {
      from: 3,
      until: undefined,
    },
    "a result that names no line count falls back to the call, and a zero count is no range",
  );
  assert.deepEqual(readRange({ offset: "3", limit: "9" }, {}), {}, "a string is no number");
  assert.deepEqual(readRange({ limit: 0 }, {}), { from: 1, until: 0 });
  assert.deepEqual(
    meterBar(5, 0),
    { filled: "", empty: "░░░░░░░░░░░░" },
    "a bar over a total of zero is empty, and a negative count never draws below it",
  );
  assert.deepEqual(meterBar(-3, 10), { filled: "", empty: "░░░░░░░░░░░░" });
  assert.deepEqual(meterBar(1, 2, 4), { filled: "██", empty: "░░" });
});

test("test_paths_targets_partial_input_and_spoken_text_read_plainly", () => {
  assert.deepEqual(pathParts("src/a/b.ts"), { dir: "src/a/", name: "b.ts" });
  assert.deepEqual(pathParts("C:\\w\\b.ts"), { dir: "C:\\w\\", name: "b.ts" });
  assert.deepEqual(pathParts("b.ts"), { dir: "", name: "b.ts" });
  assert.equal(targetOf("Read", { file_path: "a.ts" }), "a.ts");
  assert.equal(targetOf("Grep", { pattern: "foo", path: "src" }), "foo");
  assert.equal(targetOf("WebFetch", { url: "https://x" }), "https://x");
  assert.equal(targetOf("Bash", { command: "ls", description: "List" }), "List");
  assert.equal(targetOf("Custom", { query: "q" }), "q");
  assert.equal(paramsLine({ query: "weather", n: 3 }), 'query="weather", n=3');
  assert.deepEqual(partialInput('{"command":"git status --short\\n  and git lo'), {
    command: "git status --short\n  and git lo",
  });
  assert.deepEqual(partialInput('{"file_path":"a.ts","limit":5}'), { file_path: "a.ts", limit: 5 });
  assert.deepEqual(partialInput('{"a":"x\\'), { a: "x" });
  assert.deepEqual(partialInput(""), {});
  assert.equal(relPath("D:/tmp/repo/web/a.ts", "D:/tmp/repo"), "web/a.ts");
  assert.equal(relPath("/home/me/repo/web/a.ts", "/home/me/repo"), "web/a.ts");
  assert.equal(
    relPath("D:\\tmp\\repo\\web\\a.ts", "D:\\tmp\\repo"),
    "web\\a.ts",
    "Windows separators, either way round; the path keeps its own",
  );
  assert.equal(relPath("D:\\tmp\\repo\\web\\a.ts", "D:/tmp/repo"), "web\\a.ts");
  assert.equal(relPath("D:/tmp/repo/web/a.ts", "D:\\tmp\\repo"), "web/a.ts");
  assert.equal(
    relPath("/home/me/repo/a.ts", "/home/me/repo/"),
    "a.ts",
    "a trailing slash on the root",
  );
  assert.equal(relPath("D:\\tmp\\repo\\a.ts", "D:\\tmp\\repo\\"), "a.ts");
  assert.equal(
    relPath("d:/TMP/Repo/a.ts", "D:/tmp/repo"),
    "a.ts",
    "a Windows path ignores case, a POSIX one does not",
  );
  assert.equal(relPath("/Home/me/repo/a.ts", "/home/me/repo"), "/Home/me/repo/a.ts");
  assert.equal(
    relPath("D:/tmp/other/a.ts", "D:/tmp/repo"),
    "D:/tmp/other/a.ts",
    "outside the root, or only sharing its prefix: as it is",
  );
  assert.equal(relPath("D:/tmp/repo2/a.ts", "D:/tmp/repo"), "D:/tmp/repo2/a.ts");
  assert.equal(relPath("/etc/hosts", "/home/me/repo"), "/etc/hosts");
  assert.equal(
    relPath("D:/tmp/repo", "D:/tmp/repo"),
    ".",
    "the root itself, a relative path, no root",
  );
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
    ["\n", [""]],
    ["a", ["a"]],
    ["a\n", ["a"]],
    ["a\r\nb\r\n", ["a", "b"]],
    ["a\n\nb", ["a", "", "b"]],
    ["a\n\n", ["a", ""]],
    ["Tiếng Việt\nđường", ["Tiếng Việt", "đường"]],
  ];
  for (const [text, want] of LINES) assert.deepEqual(splitLines(text), want, JSON.stringify(text));

  const FOUND: [string, number][] = [
    ["", 0],
    ["Nothing recorded yet.", 0],
    ["  nothing recorded", 0],
    ["- a fact\n- another\n", 2],
    ["- a fact\n\n- another\r\n", 2],
    ["recorded: nothing", 1],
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
  for (const [bytes, want] of BYTES) assert.equal(formatBytes(bytes), want, String(bytes));

  const DOMAINS: [string, string][] = [
    ["https://www.a.com/x", "a.com"],
    ["http://sub.a.com:8080/x?y=1", "sub.a.com"],
    ["https://wwwx.a.com", "wwwx.a.com"],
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
    toolUse("Read", "r1", { file_path: "a.ts" }),
    toolUse("Read", "r2", { file_path: "a.ts" }),
    toolUse("Grep", "g", { pattern: "x" }),
    toolUse("Edit", "e1", { file_path: "a.ts" }),
    toolUse("Edit", "e2", { file_path: "b.ts" }),
    toolUse("Bash", "b", { command: "npm test" }),
    toolResult("b", "boom", { isError: true }),
    toolUse("TodoWrite", "t", { todos: [] }),
    trace("text", { text: "Done." }),
    toolUse("remember", "m"),
    toolUse("Bash", "o", { command: "ls" }),
    trace("tool_use", { tool: "Read", call: "q", role: "quality-assurance", input: {} }),
  ] as ChannelMessage[];
  const lines = foldSteps(entriesOf(items, false));
  const steps = lines.filter((e): e is FoldedCalls => "type" in e && e.type === "steps");
  assert.deepEqual(kinds(lines as Entry[]), ["human", "steps", "text", "steps", "steps"]);
  assert.deepEqual(
    steps.map(stepsText),
    [
      "Read 1 file, searched 1 time, changed 2 files, ran 1 command, 1 failed",
      "Ran 1 command, used 1 other tool",
      "Read 1 file",
    ],
    "a file counts once, a kept todo list does not count, and another agent's steps make a line of their own",
  );
  assert.equal(
    steps[0].row,
    steps[0].members[0].type === "thought" ? steps[0].members[0].row.id : -1,
  );
  const thought = foldSteps(entriesOf(items.slice(0, 2), false))[1] as FoldedCalls;
  assert.equal(stepsText(thought), "Thought");
  const crew = foldSteps(
    entriesOf([human(), toolUse("Bash", "x"), toolUse("Agent", "s"), toolUse("Bash", "y")], true),
  );
  assert.deepEqual(
    kinds(crew as Entry[]),
    ["human", "steps", "tasks", "steps"],
    "a subagent's card is no step: it stands on its own and parts what is around it",
  );
});
