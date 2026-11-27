import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entries,
  foldTasks,
  type TaskGroup,
  type TaskRow,
  taskFooter,
  taskRow,
  taskState,
  taskTitle,
  todoRows,
  todosOf,
} from "../../web/src/blocks.ts";
import { latestTool, subagents } from "../../web/src/feed.ts";
import type { Trace } from "../../web/src/types.ts";

let n = 0;
const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace =>
  ({
    type: "trace",
    channel: "",
    role: "tech-lead",
    kind,
    text: "",
    id: ++n,
    ...extra,
  }) as Trace;
const agent = (call: string, at = 100, desc = "look at it") =>
  trace("tool_use", {
    tool: "Agent",
    call,
    at,
    input: { subagent_type: "review", description: desc },
  });
const step = (parent: string, call: string, tool: string, input: Record<string, unknown> = {}) =>
  trace("tool_use", { tool, call, parent, input, at: 110 });
const done = (parent: string, call: string) =>
  trace("tool_result", { call, parent, text: "ok", at: 111 });

/** The task group a lone Agent call makes, with the progress and result the live turn carries. */
function group(call: Trace, task?: Trace, result?: Trace): TaskGroup {
  const ctx = {
    tasks: new Map(task ? [[call.call as string, task]] : []),
    results: new Map(result ? [[call.call as string, result]] : []),
  };
  const g = entries([call], true, ctx)[0];
  assert.ok("blocks" in g && g.type === "tasks");
  return g;
}
const row = (g: TaskGroup, steps: Trace[] = [], now = 200_000, live = true) =>
  taskRow(g.blocks[0], steps, now, live);

const fake = (name: string, state: TaskRow["state"]): TaskRow =>
  ({ key: name, call: name, name, desc: "", state, tools: 0, text: "" }) as TaskRow;

test("test_latest_tool_is_the_last_step_without_a_result", () => {
  const a = step("a", "s1", "Read");
  const b = step("a", "s2", "Grep");
  assert.equal(latestTool([a, b])?.call, "s2");
  assert.equal(latestTool([a, b, done("a", "s2")])?.call, "s1");
  assert.equal(latestTool([a, done("a", "s1"), b, done("a", "s2")]), undefined);
  assert.equal(latestTool([]), undefined);
});

test("test_subagent_steps_leave_out_live_deltas", () => {
  const msgs = [
    agent("a"),
    step("a", "s1", "Read"),
    trace("delta", { parent: "a", text: "think" }),
    trace("delta", { parent: "a", tool: "Grep", call: "s2" }),
  ];
  assert.equal(subagents(msgs).steps.get("a")?.length, 1);
});

test("test_a_task_row_reads_the_progress_the_server_sent", () => {
  const c = agent("a");
  const t = trace("task", {
    call: "a",
    text: "summary",
    at: 142,
    input: { status: "running", tool_uses: 7, total_tokens: 32100, requests: 9 },
  });
  const fresh = { ...step("a", "s1", "Read", { file_path: "src/a.ts" }), at: 148 };
  const r = row(group(c, t), [fresh], 150_000);
  assert.equal(r.name, "review");
  assert.equal(r.desc, "look at it");
  assert.equal(r.state, "running");
  assert.deepEqual([r.tools, r.req, r.tok], [7, 9, 32100]);
  assert.equal(r.ms, 50_000); // running: counted from the call
  assert.deepEqual(r.tool, { name: "Read", target: "src/a.ts", ms: undefined });
  // a tool open for more than 5 s shows its time
  const slow = taskRow(group(c, t).blocks[0], [step("a", "s1", "Read")], 120_000, true);
  assert.equal(slow.tool?.ms, 10_000);
});

test("test_a_finished_task_row_has_its_state_its_time_and_its_words", () => {
  const c = agent("a");
  const ok = trace("tool_result", {
    call: "a",
    text: "all\nfine",
    input: { tool_uses: 3, duration_ms: 41_900, total_tokens: 900, requests: 4 },
  });
  const r = row(group(c, undefined, ok), [step("a", "s1", "Read"), step("a", "s2", "Read")]);
  assert.equal(r.state, "done");
  assert.equal(r.ms, 41_900);
  assert.equal(r.tools, 3);
  assert.equal(r.text, "all\nfine");
  assert.equal(r.tool, undefined);
  const failed = trace("task", { call: "a", input: { status: "failed" }, text: "boom" });
  assert.equal(row(group(c, failed)).state, "failed");
  const killed = trace("task", { call: "a", input: { status: "killed" } });
  assert.equal(row(group(c, killed)).state, "stopped");
  const bad = trace("tool_result", { call: "a", text: "exploded", input: { is_error: true } });
  const e = row(group(c, undefined, bad));
  assert.equal(e.state, "failed");
  assert.equal(e.text, "exploded");
});

test("test_a_subagent_of_a_stopped_turn_is_stopped_unless_it_runs_in_the_background", () => {
  const c = agent("a");
  assert.equal(row(group(c), [], 200_000, false).state, "stopped");
  const bg = trace("task", { call: "a", input: { status: "running" } });
  assert.equal(row(group(c, bg), [], 200_000, false).state, "running");
});

test("test_steps_count_as_tools_when_the_server_gave_no_count", () => {
  const r = row(group(agent("a")), [step("a", "1", "Read"), step("a", "2", "Read")]);
  assert.equal(r.tools, 2);
});

test("test_a_folded_task_block_keeps_failures_first_and_running_at_the_bottom", () => {
  const rows = [
    fake("a", "done"),
    fake("b", "running"),
    fake("c", "done"),
    fake("d", "failed"),
    fake("e", "done"),
    fake("f", "done"),
  ];
  const f = foldTasks(rows, 4);
  assert.deepEqual(
    f.shown.map((r) => r.name),
    ["d", "a", "c", "b"],
  );
  assert.deepEqual([f.hidden, f.done, f.running], [2, 2, 0]);
  // short enough: all of them, in order
  assert.deepEqual(
    foldTasks(rows.slice(0, 3), 4).shown.map((r) => r.name),
    ["a", "b", "c"],
  );
  assert.equal(foldTasks(rows, 100).hidden, 0);
  // more running than rows: the surplus is counted as running
  const many = ["a", "b", "c", "d", "e"].map((x) => fake(x, "running"));
  assert.deepEqual([foldTasks(many, 4).hidden, foldTasks(many, 4).running], [1, 1]);
});

test("test_the_task_head_and_footer_say_what_ran", () => {
  const mk = (name: string, state: TaskRow["state"], start: number, ms: number, req?: number) =>
    ({ ...fake(name, state), start, ms, req }) as TaskRow;
  const rows = [
    mk("a", "done", 100_000, 41_900, 5),
    mk("b", "failed", 100_000, 62_000, 7),
    mk("c", "stopped", 100_000, 10_000),
  ];
  assert.equal(taskTitle(rows), "Task 3 agents");
  assert.equal(taskTitle([rows[0]]), "Task 1 agent");
  assert.equal(taskState(rows), "failed");
  assert.equal(taskState([mk("a", "done", 0, 1)]), "done");
  assert.equal(taskState([mk("a", "done", 0, 1), mk("b", "running", 0, 1)]), "running");
  assert.equal(taskState([mk("a", "done", 0, 1), mk("b", "stopped", 0, 1)]), "stopped");
  assert.equal(taskFooter(rows, 300_000), "[1 succeeded - 1 failed - 1 stopped - 12 req - 1m02s]");
  // only what is not zero; a running block counts to now
  assert.equal(
    taskFooter([mk("a", "done", 100_000, 5_000), mk("b", "running", 100_000, 0)], 130_000),
    "[1 succeeded - 30.0s]",
  );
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
  const f = todoRows(todos, 3);
  assert.deepEqual(
    f.shown.map((t) => t.content),
    ["b", "c", "d"],
  );
  assert.equal(f.hidden, 3);
  assert.equal(todoRows(todos, 8).hidden, 0);
  assert.deepEqual(todosOf({}), []);
});
