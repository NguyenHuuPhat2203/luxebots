import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entriesOf,
  foldTasks,
  subagentRow,
  type TaskGroup,
  type TaskRow,
  taskFooter,
  taskState,
  taskTitle,
  todoRows,
  todosOf,
} from "../../ui/src/blocks.ts";
import { openStepOf, subagents } from "../../ui/src/feed.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

let lastRowId = 0;
const trace = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: "",
    role: "tech-lead",
    kind,
    text: "",
    id: ++lastRowId,
    ...extra,
  }) as TraceMessage;
const agent = (call: string, at = 100, desc = "look at it"): TraceMessage =>
  trace("tool_use", {
    tool: "Agent",
    call,
    at,
    input: { subagent_type: "review", description: desc },
  });
const step = (
  parent: string,
  call: string,
  tool: string,
  input: Record<string, unknown> = {},
): TraceMessage => trace("tool_use", { tool, call, parent, input, at: 110 });
const done = (parent: string, call: string): TraceMessage =>
  trace("tool_result", { call, parent, text: "ok", at: 111 });

function group(call: TraceMessage, task?: TraceMessage, result?: TraceMessage): TaskGroup {
  const liveTurn = {
    tasks: new Map(task ? [[call.call as string, task]] : []),
    results: new Map(result ? [[call.call as string, result]] : []),
  };
  const grouped = entriesOf([call], true, liveTurn)[0];
  assert.ok("blocks" in grouped && grouped.type === "tasks");
  return grouped;
}
const row = (grouped: TaskGroup, steps: TraceMessage[] = [], now = 200_000, live = true): TaskRow =>
  subagentRow(grouped.blocks[0], steps, now, live);

const fake = (name: string, state: TaskRow["state"]): TaskRow =>
  ({ key: name, call: name, name, description: "", state, tools: 0, text: "" }) as TaskRow;

test("test_the_steps_of_a_subagent_are_its_open_tool_calls_without_live_deltas", () => {
  function latestToolIsTheLastStepWithoutAResult(): void {
    const read = step("a", "s1", "Read");
    const search = step("a", "s2", "Grep");
    assert.equal(openStepOf([read, search])?.call, "s2");
    assert.equal(openStepOf([read, search, done("a", "s2")])?.call, "s1");
    assert.equal(openStepOf([read, done("a", "s1"), search, done("a", "s2")]), undefined);
    assert.equal(openStepOf([]), undefined);
  }
  latestToolIsTheLastStepWithoutAResult();
  function subagentStepsLeaveOutLiveDeltas(): void {
    const msgs = [
      agent("a"),
      step("a", "s1", "Read"),
      trace("delta", { parent: "a", text: "think" }),
      trace("delta", { parent: "a", tool: "Grep", call: "s2" }),
    ];
    assert.equal(subagents(msgs).steps.get("a")?.length, 1);
  }
  subagentStepsLeaveOutLiveDeltas();
});

test("test_a_task_row_says_how_its_subagent_went_from_what_the_server_sent_and_the_steps", () => {
  function aTaskRowReadsTheProgressTheServerSent(): void {
    const call = agent("a");
    const progress = trace("task", {
      call: "a",
      text: "summary",
      at: 142,
      input: { status: "running", toolUses: 7, totalTokens: 32100, requests: 9 },
    });
    const fresh = { ...step("a", "s1", "Read", { file_path: "src/a.ts" }), at: 148 };
    const taskRow = row(group(call, progress), [fresh], 150_000);
    assert.equal(taskRow.name, "review");
    assert.equal(taskRow.description, "look at it");
    assert.equal(taskRow.state, "running");
    assert.deepEqual([taskRow.tools, taskRow.requests, taskRow.tokens], [7, 9, 32100]);
    assert.equal(taskRow.durationMs, 50_000, "running: counted from the call");
    assert.deepEqual(taskRow.tool, { name: "Read", target: "src/a.ts", ageMs: undefined });
    const slow = subagentRow(
      group(call, progress).blocks[0],
      [step("a", "s1", "Read")],
      120_000,
      true,
    );
    assert.equal(slow.tool?.ageMs, 10_000, "a tool open for more than 5 s shows its time");
  }
  aTaskRowReadsTheProgressTheServerSent();
  function aFinishedTaskRowHasItsStateItsTimeAndItsWords(): void {
    const call = agent("a");
    const ok = trace("tool_result", {
      call: "a",
      text: "all\nfine",
      input: { toolUses: 3, durationMs: 41_900, totalTokens: 900, requests: 4 },
    });
    const taskRow = row(group(call, undefined, ok), [
      step("a", "s1", "Read"),
      step("a", "s2", "Read"),
    ]);
    assert.equal(taskRow.state, "done");
    assert.equal(taskRow.durationMs, 41_900);
    assert.equal(taskRow.tools, 3);
    assert.equal(taskRow.text, "all\nfine");
    assert.equal(taskRow.tool, undefined);
    const failed = trace("task", { call: "a", input: { status: "failed" }, text: "boom" });
    assert.equal(row(group(call, failed)).state, "failed");
    const killed = trace("task", { call: "a", input: { status: "killed" } });
    assert.equal(row(group(call, killed)).state, "stopped");
    const bad = trace("tool_result", { call: "a", text: "exploded", input: { isError: true } });
    const errored = row(group(call, undefined, bad));
    assert.equal(errored.state, "failed");
    assert.equal(errored.text, "exploded");
  }
  aFinishedTaskRowHasItsStateItsTimeAndItsWords();
  function aSubagentOfAStoppedTurnIsStoppedUnlessItRunsInTheBackground(): void {
    const call = agent("a");
    assert.equal(row(group(call), [], 200_000, false).state, "stopped");
    const background = trace("task", { call: "a", input: { status: "running" } });
    assert.equal(row(group(call, background), [], 200_000, false).state, "running");
  }
  aSubagentOfAStoppedTurnIsStoppedUnlessItRunsInTheBackground();
  function stepsCountAsToolsWhenTheServerGaveNoCount(): void {
    const taskRow = row(group(agent("a")), [step("a", "1", "Read"), step("a", "2", "Read")]);
    assert.equal(taskRow.tools, 2);
  }
  stepsCountAsToolsWhenTheServerGaveNoCount();
});

test("test_a_task_block_folds_to_its_failures_and_running_ones_and_its_head_and_footer_say_what_ran", () => {
  function aFoldedTaskBlockKeepsFailuresFirstAndRunningAtTheBottom(): void {
    const rows = [
      fake("a", "done"),
      fake("b", "running"),
      fake("c", "done"),
      fake("d", "failed"),
      fake("e", "done"),
      fake("f", "done"),
    ];
    const fold = foldTasks(rows, 4);
    assert.deepEqual(
      fold.shown.map((r) => r.name),
      ["d", "a", "c", "b"],
    );
    assert.deepEqual([fold.hidden, fold.done, fold.running], [2, 2, 0]);
    assert.deepEqual(
      foldTasks(rows.slice(0, 3), 4).shown.map((r) => r.name),
      ["a", "b", "c"],
      "short enough: all of them, in order",
    );
    assert.equal(foldTasks(rows, 100).hidden, 0);
    const many = ["a", "b", "c", "d", "e"].map((x) => fake(x, "running"));
    assert.deepEqual(
      [foldTasks(many, 4).hidden, foldTasks(many, 4).running],
      [1, 1],
      "more running than rows: the surplus is counted as running",
    );
  }
  aFoldedTaskBlockKeepsFailuresFirstAndRunningAtTheBottom();
  function theTaskHeadAndFooterSayWhatRan(): void {
    const finished = (
      name: string,
      state: TaskRow["state"],
      start: number,
      ms: number,
      req?: number,
    ): TaskRow => ({ ...fake(name, state), start, durationMs: ms, requests: req }) as TaskRow;
    const rows = [
      finished("a", "done", 100_000, 41_900, 5),
      finished("b", "failed", 100_000, 62_000, 7),
      finished("c", "stopped", 100_000, 10_000),
    ];
    assert.equal(taskTitle(rows), "Task 3 agents");
    assert.equal(taskTitle([rows[0]]), "Task 1 agent");
    assert.equal(taskState(rows), "failed");
    assert.equal(taskState([finished("a", "done", 0, 1)]), "done");
    assert.equal(
      taskState([finished("a", "done", 0, 1), finished("b", "running", 0, 1)]),
      "running",
    );
    assert.equal(
      taskState([finished("a", "done", 0, 1), finished("b", "stopped", 0, 1)]),
      "stopped",
    );
    assert.equal(taskFooter(rows, 300_000), "1 succeeded - 1 failed - 1 stopped - 12 req - 1m02s");
    assert.equal(
      taskFooter(
        [finished("a", "done", 100_000, 5_000), finished("b", "running", 100_000, 0)],
        130_000,
      ),
      "1 succeeded - 30.0s",
      "only what is not zero; a running block counts to now",
    );
  }
  theTaskHeadAndFooterSayWhatRan();
});

test("test_todo_rows_fold_to_the_last_done_the_running_and_the_waiting", () => {
  const todos = todosOf({
    todos: [
      { content: "a", status: "completed" },
      { content: "b", status: "completed" },
      { content: "c", status: "in_progress", activeForm: "doing c" },
      { content: "d", status: "pending" },
      { content: "e", status: "pending" },
      { content: "x", status: "weird" },
      { nope: 1 },
    ],
  });
  assert.deepEqual(
    todos.map((t) => t.status),
    ["completed", "completed", "in_progress", "pending", "pending", "pending"],
  );
  const fold = todoRows(todos, 3);
  assert.deepEqual(
    fold.shown.map((t) => t.content),
    ["b", "c", "d"],
  );
  assert.equal(fold.hidden, 3);
  assert.equal(todoRows(todos, 8).hidden, 0);
  assert.deepEqual(todosOf({}), []);
  assert.deepEqual(
    todoRows([], 3),
    { shown: [], hidden: 0 },
    "edges: nothing, only done ones (the last stays, then the older when there is room), a text-less item, Vietnamese",
  );
  const all = todosOf({
    todos: ["a", "b", "c", "d"].map((c) => ({ content: c, status: "completed" })),
  });
  assert.deepEqual(
    todoRows(all, 2).shown.map((t) => t.content),
    ["c", "d"],
  );
  assert.equal(todoRows(all, 2).hidden, 2);
  assert.deepEqual(todosOf({ todos: "no" }), []);
  assert.deepEqual(
    todosOf({ todos: [null, { content: 5 }, { content: "" }] }).map((t) => t.content),
    [""],
  );
  const vietnamese = todosOf({ todos: [{ content: "Sửa lỗi đăng nhập", status: "in_progress" }] });
  assert.deepEqual(vietnamese, [
    { content: "Sửa lỗi đăng nhập", activeForm: "Sửa lỗi đăng nhập", status: "in_progress" },
  ]);
  const mix = todosOf({
    todos: [
      { content: "a", status: "completed" },
      { content: "b", status: "pending" },
      { content: "c", status: "in_progress" },
    ],
  });
  assert.deepEqual(
    todoRows(mix, 2).shown.map((t) => t.content),
    ["a", "c"],
    "the running item is kept before the done ones even when the list is short of room",
  );
});
