import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyBatch,
  loadHistory,
  merge,
  subagentDone,
  subagents,
  withHistory,
} from "../web/src/feed.ts";
import type { Msg, Trace } from "../web/src/types.ts";

const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace => ({
  type: "trace",
  feature_id: "",
  role: "software-engineer",
  kind,
  text: "",
  ...extra,
});
const human = (id: number): Msg => ({ type: "human", feature_id: "", text: "hi", id });
const reply =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

test("test_merge_grows_a_live_line_and_replaces_it_with_the_final_one", () => {
  const start = trace("delta", { text: "he", input: { start: true } });
  const more = trace("delta", { text: "llo" });
  const out = merge([], [start, more]);
  assert.equal(out.length, 1);
  assert.equal((out[0] as Trace).text, "hello");
  const done = merge(out, [trace("text", { text: "hello!", id: 7 })]);
  assert.deepEqual(
    done.map((m) => [m.type === "trace" && m.kind, m.type === "trace" && m.text]),
    [["text", "hello!"]],
  );
});

test("test_merge_keeps_streams_of_different_roles_apart", () => {
  const a = trace("delta", { text: "a", role: "tech-lead", input: { start: true } });
  const b = trace("delta", { text: "b", role: "quality-assurance", input: { start: true } });
  const out = merge([a], [b, trace("delta", { text: "2", role: "tech-lead" })]);
  assert.deepEqual(
    out.map((m) => m.type === "trace" && m.text),
    ["a2", "b"],
  );
});

test("test_merge_replaces_a_task_line_with_the_same_call_and_keeps_one_result_per_turn", () => {
  const first = trace("task", { call: "c1", text: "one" });
  const second = trace("task", { call: "c1", text: "two" });
  const other = trace("task", { call: "c2", text: "other" });
  assert.deepEqual(
    merge([first, other], [second]).map((m) => m.type === "trace" && m.text),
    ["two", "other"],
  );
  const r1 = trace("result", { text: "r1", input: { cost_usd: 1 } });
  const r2 = trace("result", { text: "r2", input: { cost_usd: 2 } });
  const out = merge([human(1), r1], [r2]);
  assert.deepEqual(
    out.map((m) => m.type === "trace" && m.text),
    [false, "r2"],
  );
  // a result after a new human line is a new turn's, not a replacement
  assert.equal(merge([r1, human(2)], [r2]).length, 3);
});

test("test_with_history_puts_history_before_live_and_keeps_a_row_once", () => {
  const live = [human(3), human(4)];
  const hist = [human(1), human(2), human(3)];
  assert.deepEqual(
    withHistory(live, hist).map((m) => m.id),
    [1, 2, 3, 4],
  );
  // lines with no log id (deltas, local notes) are never taken for each other
  const notes: Msg[] = [{ type: "notify", feature_id: "", text: "a" }];
  assert.equal(withHistory(notes, [{ type: "notify", feature_id: "", text: "b" }]).length, 2);
});

test("test_apply_batch_drops_state_lines_and_forgets_a_reset_channel", () => {
  const prev: Msg[] = [
    { ...human(1), feature_id: "f1" },
    { ...human(2), feature_id: "f2" },
  ];
  const batch: Msg[] = [
    { type: "reset", feature_id: "f1" },
    { type: "state", feature_id: "f2", state: "x", cost_usd: 0, chat: null },
    { type: "decision", feature_id: "f2", gate: "g", task_id: null, approved: true },
    { ...human(3), feature_id: "f1" },
  ];
  assert.deepEqual(
    applyBatch(prev, batch).map((m) => m.id),
    [2, 3],
  );
});

test("test_subagent_done_ends_on_a_terminal_task_or_a_non_async_result", () => {
  const task = (status: string) => trace("task", { call: "c", input: { status } });
  const result = (async?: boolean) => trace("tool_result", { call: "c", input: { async } });
  assert.equal(subagentDone(), false);
  assert.equal(subagentDone(task("running")), false);
  for (const s of ["completed", "failed", "killed", "stopped"])
    assert.equal(subagentDone(task(s)), true, s);
  assert.equal(subagentDone(undefined, result()), true);
  assert.equal(subagentDone(task("running"), result(false)), true);
  // a background agent returns an ack at once: only a terminal task ends it
  assert.equal(subagentDone(task("running"), result(true)), false);
  assert.equal(subagentDone(task("completed"), result(true)), true);
  // an inherited name is no status
  assert.equal(subagentDone(task("constructor")), false);
});

test("test_subagents_nests_steps_and_lights_running_and_done_agents", () => {
  const call = (id: string, name: string) =>
    trace("tool_use", { tool: "Agent", call: id, input: { subagent_type: name }, id: 1 });
  const msgs: Msg[] = [
    human(1),
    call("a", "review"),
    trace("tool_use", { tool: "Read", call: "s1", parent: "a" }),
    trace("tool_result", { call: "a", input: { async: false } }), // review is done
    call("b", "test"),
    trace("tool_result", { call: "b", input: { async: true } }), // test: ack only, still running
    trace("task", { call: "b", input: { status: "running" } }),
  ];
  const s = subagents(msgs);
  assert.deepEqual(s.activity, { review: "done", test: "running" });
  assert.equal(s.steps.get("a")?.length, 1);
  assert.deepEqual([...s.results.keys()], ["a", "b"]);
  assert.deepEqual([...s.tasks.keys()], ["b"]);
  // top-level: the human line and the two Agent calls; steps, results and tasks are drawn inside the cards
  assert.deepEqual(
    s.top.map((m) => m.type),
    ["human", "trace", "trace"],
  );
  // one running run of a name keeps it running even when another run of it is done
  const two = subagents([call("a", "x"), call("b", "x"), trace("tool_result", { call: "a" })]);
  assert.deepEqual(two.activity, { x: "running" });
});

test("test_load_history_gives_a_failed_channel_back_so_it_asks_again", async () => {
  const loaded = new Set<string>();
  const rows = [human(1)];
  // a non-200 (the server restarting) returns nothing and leaves the channel unmarked
  assert.deepEqual(await loadHistory(loaded, "web:a", reply({ error: "down" }, 500)), []);
  assert.equal(loaded.has("web:a"), false);
  // so does a network error
  const refused = async () => {
    throw new TypeError("fetch failed");
  };
  assert.deepEqual(await loadHistory(loaded, "web:a", refused), []);
  assert.equal(loaded.has("web:a"), false);
  // and a body that is not JSON
  assert.deepEqual(await loadHistory(loaded, "web:a", async () => new Response("<html>")), []);
  assert.equal(loaded.has("web:a"), false);
  // the next try works, and then the channel is asked once
  assert.deepEqual(await loadHistory(loaded, "web:a", reply(rows)), rows);
  assert.equal(loaded.has("web:a"), true);
  let asked = 0;
  const count = async () => {
    asked++;
    return new Response("[]");
  };
  assert.deepEqual(await loadHistory(loaded, "web:a", count), []);
  assert.equal(asked, 0);
});

test("test_load_history_asks_for_the_channel_by_its_encoded_name", async () => {
  let url = "";
  await loadHistory(new Set(), "web:a b", async (u) => {
    url = String(u);
    return new Response("[]");
  });
  assert.equal(url, "/api/log?channel=web%3Aa%20b");
});
