import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, FeatureSummary } from "../src/wire.ts";
import {
  agentName,
  applyBatch,
  chatView,
  fmtSecs,
  isNote,
  loadHistory,
  merge,
  resultInput,
  subagentDone,
  subagents,
  taskInput,
  withHistory,
} from "../web/src/feed.ts";
import type { Trace } from "../web/src/types.ts";

const trace = (kind: Trace["kind"], extra: Partial<Trace> = {}): Trace =>
  ({
    type: "trace",
    feature_id: "",
    role: "software-engineer",
    kind,
    text: "",
    ...extra,
  }) as Trace;
const human = (id: number): ChannelMsg => ({ type: "human", feature_id: "", text: "hi", id });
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
  const notes: ChannelMsg[] = [{ type: "notify", feature_id: "", text: "a" }];
  assert.equal(withHistory(notes, [{ type: "notify", feature_id: "", text: "b" }]).length, 2);
});

test("test_apply_batch_drops_state_lines_and_forgets_a_reset_channel", () => {
  const prev: ChannelMsg[] = [
    { ...human(1), feature_id: "f1" },
    { ...human(2), feature_id: "f2" },
  ];
  const batch: ChannelMsg[] = [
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
  const msgs: ChannelMsg[] = [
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

const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "executing",
  halted: "",
  waiting: null,
  chat: null,
  cost_usd: 0,
  fix_round: 0,
  model: "",
  effort: "",
  tasks: [],
  sessions: {},
  ...extra,
});
const line = (
  id: number,
  feature_id: string,
  kind: Trace["kind"],
  extra: Partial<Trace> = {},
): Trace => trace(kind, { id, feature_id, ...extra });
const asking = (
  id: number,
  feature_id: string,
  gate: string,
  text: string,
  task_id: string | null = null,
): ChannelMsg => ({
  type: "ask",
  id,
  feature_id,
  gate,
  text,
  task_id,
});

test("test_chat_view_slots_a_feature_run_among_the_lines_by_row_id", () => {
  const msgs: ChannelMsg[] = [
    { type: "human", feature_id: "web:a", text: "go", id: 1 },
    line(2, "F", "tool_use", { tool: "Read", call: "t1" }),
    line(3, "F", "result", { input: { cost_usd: 0.1 } }),
    { type: "human", feature_id: "web:a", text: "and?", id: 5 },
  ];
  const view = chatView(msgs, [feature("F", { chat: "web:a" })], "web:a");
  assert.deepEqual(
    view.items.map((m) => ("rows" in m ? `run ${m.fid}` : m.id)),
    [1, "run F", 5],
  );
  // a run of a feature another chat owns is not drawn here
  const other = chatView(msgs, [feature("F", { chat: "web:b" })], "web:a");
  assert.deepEqual(
    other.items.map((m) => ("rows" in m ? "run" : m.id)),
    [1, 5],
  );
});

test("test_chat_view_puts_a_run_last_when_the_lines_have_no_later_row", () => {
  const msgs: ChannelMsg[] = [
    { type: "human", feature_id: "web:a", text: "go", id: 1 },
    line(9, "F", "text", { text: "hi" }),
  ];
  const view = chatView(msgs, [feature("F", { chat: "web:a" })], "web:a");
  assert.deepEqual(
    view.items.map((m) => ("rows" in m ? "run" : m.id)),
    [1, "run"],
  );
});

test("test_a_run_without_a_result_is_live_while_its_feature_is_working", () => {
  const msgs: ChannelMsg[] = [
    line(1, "F", "tool_use", { tool: "Read", call: "a", role: "business-analyst" }),
    line(2, "F", "tool_use", { tool: "Read", call: "b", role: "software-engineer" }),
    line(3, "G", "tool_use", { tool: "Read", call: "c", role: "software-engineer" }),
    line(4, "H", "tool_use", { tool: "Read", call: "d", role: "software-engineer" }),
    line(5, "H", "result", { role: "software-engineer" }),
  ];
  const live = (fs: FeatureSummary[]) =>
    Object.fromEntries(
      chatView(msgs, fs, "web:a")
        .items.flatMap((m) => ("rows" in m ? [m] : []))
        .map((r) => [`${r.fid}/${r.role}`, r.live]),
    );
  const mine = { chat: "web:a" };
  const working = [
    feature("F", mine),
    feature("G", { ...mine, state: "halted" }),
    feature("H", { ...mine, state: "executing" }),
  ];
  assert.deepEqual(live(working), {
    "F/business-analyst": true, // two runs of one working feature go at once
    "F/software-engineer": true,
    "G/software-engineer": false, // halted: nobody runs
    "H/software-engineer": false, // it has a result
  });
  // waiting at a gate, or deployed: every run of it is over
  const waiting = { gate: "spec", task_id: null };
  const over = { "F/business-analyst": false, "F/software-engineer": false };
  assert.deepEqual(live([feature("F", { ...mine, waiting })]), over);
  assert.deepEqual(live([feature("F", { ...mine, state: "deployed" })]), over);
});

test("test_a_run_without_a_result_is_done_when_its_feature_waits_or_deployed_and_stopped_otherwise", () => {
  const msgs: ChannelMsg[] = [
    line(1, "F", "tool_use", { tool: "Read", call: "a", role: "business-analyst" }),
    line(2, "H", "tool_use", { tool: "Read", call: "b", role: "business-analyst" }),
    line(3, "H", "result", { role: "business-analyst" }),
  ];
  const ends = (fs: FeatureSummary[]) =>
    Object.fromEntries(
      chatView(msgs, fs, "web:a")
        .items.flatMap((m) => ("rows" in m ? [m] : []))
        .map((r) => [r.fid, r.done]),
    );
  const mine = { chat: "web:a" };
  const waiting = { gate: "spec", task_id: null };
  const H = feature("H", { ...mine, waiting }); // it has a result: the result says how it ended
  assert.deepEqual(ends([feature("F", { ...mine, waiting }), H]), { F: true, H: false });
  assert.deepEqual(ends([feature("F", { ...mine, state: "deployed" }), H]), { F: true, H: false });
  assert.deepEqual(ends([feature("F", { ...mine, state: "halted" }), H]), { F: false, H: false });
  assert.deepEqual(ends([feature("F", mine), H]), { F: false, H: false }); // still working: live, not done
  assert.deepEqual(ends([H]), { H: false }); // a feature the chat does not own has no run drawn
});

test("test_chat_view_pairs_a_waiting_feature_with_its_newest_matching_ask", () => {
  const msgs: ChannelMsg[] = [
    asking(1, "F", "plan", "old plan"),
    asking(2, "F", "plan", "new plan"),
    asking(3, "F", "change", "a change", "T1"),
  ];
  const waiting = (gate: string, task_id: string | null) =>
    feature("F", { waiting: { gate, task_id } });
  const plan = chatView(msgs, [waiting("plan", null)], "");
  assert.deepEqual(
    plan.asks.map((a) => a.ask.text),
    ["new plan"],
  );
  const change = chatView(msgs, [waiting("change", "T1")], "");
  assert.deepEqual(
    change.asks.map((a) => a.ask.text),
    ["a change"],
  );
  // a gate whose ask was never seen has no slip
  assert.deepEqual(chatView(msgs, [waiting("spec", null)], "").asks, []);
  assert.deepEqual(chatView(msgs, [feature("F")], "").asks, []);
});

test("test_chat_view_slips_are_the_gate_texts_without_the_memory_tail", () => {
  const msgs: ChannelMsg[] = [
    asking(1, "F", "plan", "the plan\n\nMemory (kept if you approve):\n- a fact"),
    asking(2, "G", "plan", "not mine"),
  ];
  const view = chatView(
    msgs,
    [feature("F", { chat: "web:a" }), feature("G", { chat: "web:b" })],
    "web:a",
  );
  assert.deepEqual([...view.slips], ["the plan"]);
});

test("test_chat_view_reads_the_current_turn_after_the_last_human_line", () => {
  const call = (id: number, c: string) =>
    line(id, "", "tool_use", { tool: "Agent", call: c, input: { subagent_type: "review" } });
  const msgs: ChannelMsg[] = [
    call(1, "old"),
    { type: "human", feature_id: "", text: "next", id: 2 },
    call(3, "new"),
    line(4, "", "tool_use", { tool: "Read", call: "r" }),
    line(5, "", "result", { input: { cost_usd: 1 } }),
  ];
  const view = chatView(msgs, [], "");
  assert.deepEqual(
    view.turnCalls.map((c) => c.call),
    ["new"],
  );
  assert.equal(view.turnResult?.id, 5);
});

test("test_chat_view_says_the_developer_is_busy_while_it_streams_or_a_subagent_runs", () => {
  const streaming = chatView([line(1, "", "delta", { text: "x" })], [], "");
  assert.equal(streaming.leadBusy, true);
  const quiet = chatView([line(1, "", "text", { text: "x" })], [], "");
  assert.equal(quiet.leadBusy, false);
  const running = chatView(
    [
      line(1, "", "tool_use", { tool: "Agent", call: "c", input: { subagent_type: "review" } }),
      line(2, "", "text", { text: "x" }),
    ],
    [],
    "",
  );
  assert.equal(running.leadBusy, true);
  assert.deepEqual(running.activity, { review: "running" });
});

test("test_a_duration_is_written_one_way_and_never_as_one_minute_sixty", () => {
  assert.equal(fmtSecs(12_000), "12s");
  assert.equal(fmtSecs(59_000), "59s");
  assert.equal(fmtSecs(60_000), "1m00s");
  assert.equal(fmtSecs(75_000), "1m15s");
  assert.equal(fmtSecs(119_600), "2m00s");
  assert.equal(fmtSecs(125_000), "2m05s");
  assert.equal(fmtSecs(3_600_000), "60m00s");
  assert.equal(fmtSecs(-5), "0s");
});

test("test_the_input_of_a_trace_reads_as_its_kind_and_defaults_to_empty", () => {
  assert.equal(agentName(trace("tool_use")), "agent");
  assert.equal(agentName(trace("tool_use", { input: { subagent_type: "review" } })), "review");
  assert.deepEqual(taskInput(undefined), {});
  assert.equal(taskInput(trace("task", { input: { status: "failed" } })).status, "failed");
  assert.deepEqual(resultInput(trace("result", { input: null })), {});
  assert.equal(resultInput(trace("result", { input: { is_error: true } })).is_error, true);
});

test("test_only_a_dated_line_of_a_feed_chat_is_a_note", () => {
  const note = (
    feature_id: string,
    extra: Partial<Extract<ChannelMsg, { type: "notify" }>> = {},
  ): ChannelMsg => ({
    type: "notify",
    feature_id,
    text: "mail",
    at: 100,
    id: 1,
    ...extra,
  });
  assert.equal(isNote(note("web:inbox")), true);
  assert.equal(isNote(note("web:routines")), true);
  assert.equal(isNote(note("web:a")), false);
  assert.equal(isNote(note("web:inbox", { at: undefined })), false);
  assert.equal(isNote(note("web:inbox", { id: undefined })), false);
  assert.equal(isNote({ type: "human", feature_id: "web:inbox", text: "x", id: 1 }), false);
});
