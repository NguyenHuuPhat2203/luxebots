import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  BotStatus,
  ChannelMessage,
  FeatureSummary,
  SlipMessage,
} from "../../src/core/wire.ts";
import {
  ack,
  agentName,
  applyBatch,
  type BellItem,
  type BellRow,
  type BellTab,
  bellRows,
  chatView,
  diffStat,
  isBellItem,
  loadHistory,
  merge,
  readAcked,
  resultInput,
  runLive,
  subagentDone,
  subagentState,
  subagents,
  taskInput,
  turnRunning,
  withHistory,
} from "../../ui/src/feed.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

const trace = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind,
    text: "",
    ...extra,
  }) as TraceMessage;
const human = (id: number): ChannelMessage => ({ type: "human", channel: "", text: "hi", id });
const reply =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

test("test_a_live_stream_grows_into_its_final_line_and_history_and_batches_keep_each_line_once", () => {
  // merge grows a live line and replaces it with the final one
  {
    const start = trace("delta", { text: "he", input: { start: true } });
    const more = trace("delta", { text: "llo" });
    const out = merge([], [start, more]);
    assert.equal(out.length, 1);
    assert.equal((out[0] as TraceMessage).text, "hello");
    const done = merge(out, [trace("text", { text: "hello!", id: 7 })]);
    assert.deepEqual(
      done.map((m) => [m.type === "trace" && m.kind, m.type === "trace" && m.text]),
      [["text", "hello!"]],
    );
  }
  // merge keeps streams of different roles apart
  {
    const a = trace("delta", { text: "a", role: "tech-lead", input: { start: true } });
    const b = trace("delta", { text: "b", role: "quality-assurance", input: { start: true } });
    const live = (task: string, text: string, start = false) =>
      trace("delta", { text, task, ...(start && { input: { start } }) });
    const two = merge([], [live("api", "a", true), live("db", "b", true), live("api", "2")]);
    assert.deepEqual(
      two.map((m) => (m.type === "trace" ? m.text : "")),
      ["a2", "b"],
      "two tasks of one role at once",
    );
    const out = merge([a], [b, trace("delta", { text: "2", role: "tech-lead" })]);
    assert.deepEqual(
      out.map((m) => m.type === "trace" && m.text),
      ["a2", "b"],
    );
  }
  // merge replaces a task line with the same call and keeps one result per turn
  {
    const first = trace("task", { call: "c1", text: "one" });
    const second = trace("task", { call: "c1", text: "two" });
    const other = trace("task", { call: "c2", text: "other" });
    assert.deepEqual(
      merge([first, other], [second]).map((m) => m.type === "trace" && m.text),
      ["two", "other"],
    );
    const r1 = trace("result", { text: "r1", input: { costUsd: 1 } });
    const r2 = trace("result", { text: "r2", input: { costUsd: 2 } });
    const out = merge([human(1), r1], [r2]);
    assert.deepEqual(
      out.map((m) => m.type === "trace" && m.text),
      [false, "r2"],
    );
    // a result after a new human line is a new turn's, not a replacement
    assert.equal(merge([r1, human(2)], [r2]).length, 3);
  }
  // with history puts history before live and keeps a row once
  {
    const live = [human(3), human(4)];
    const hist = [human(1), human(2), human(3)];
    assert.deepEqual(
      withHistory(live, hist).map((m) => m.id),
      [1, 2, 3, 4],
    );
    // lines with no log id (deltas, local notes) are never taken for each other
    const notes: ChannelMessage[] = [{ type: "notify", channel: "", text: "a" }];
    assert.equal(withHistory(notes, [{ type: "notify", channel: "", text: "b" }]).length, 2);
  }
  // apply batch drops state lines and forgets a reset channel
  {
    const prev: ChannelMessage[] = [
      { ...human(1), channel: "f1" },
      { ...human(2), channel: "f2" },
    ];
    const batch: ChannelMessage[] = [
      { type: "reset", channel: "f1" },
      { type: "state", channel: "f2", state: "x", costUsd: 0, chat: null },
      {
        type: "decision",
        kind: "gate",
        key: "gate:g:",
        channel: "f2",
        gate: "g",
        taskId: null,
        approved: true,
      },
      { ...human(3), channel: "f1" },
    ];
    assert.deepEqual(
      applyBatch(prev, batch).map((m) => m.id),
      [2, 3],
    );
  }
  // edges: nothing, no mutation of what was there, a piece with no line to grow starts one, Vietnamese pieces join whole
  assert.deepEqual(merge([], []), []);
  const was: ChannelMessage[] = [trace("delta", { text: "đ", input: { start: true } })];
  const grown = merge(was, [trace("delta", { text: "ường" })]);
  assert.equal((was[0] as TraceMessage).text, "đ"); // the old list and its line are not touched
  assert.equal((grown[0] as TraceMessage).text, "đường");
  const orphan = merge([], [trace("delta", { text: "tail" })]);
  assert.deepEqual(
    orphan.map((m) => (m as TraceMessage).text),
    ["tail"],
  );
  // a tool call streams its JSON into its own line, a subagent's pieces stay apart, the call settles it
  const call = trace("delta", {
    tool: "Bash",
    call: "c1",
    text: '{"co',
    input: { start: true, json: true },
  });
  const json = trace("delta", {
    tool: "Bash",
    call: "c1",
    text: 'mmand":"ls"}',
    input: { json: true },
  });
  const inner = trace("delta", { text: "inner", parent: "a", input: { start: true } });
  const streaming = merge([], [call, json, inner, trace("delta", { text: "!", parent: "a" })]);
  assert.deepEqual(
    streaming.map((m) => (m as TraceMessage).text),
    ['{"command":"ls"}', "inner!"],
  );
  const settled = merge(streaming, [
    trace("tool_use", { tool: "Bash", call: "c1", text: "ls", id: 9 }),
  ]);
  assert.deepEqual(
    settled.map((m) => [(m as TraceMessage).kind, (m as TraceMessage).text]),
    [
      ["tool_use", "ls"],
      ["delta", "inner!"],
    ],
  );
  // a line of another kind passes through whole
  const odd: ChannelMessage[] = [{ type: "notify", channel: "", text: "n" }];
  assert.deepEqual(merge(odd, odd), [odd[0], odd[0]]);
  assert.deepEqual(applyBatch(odd, []), odd);
  assert.equal(withHistory([], []).length, 0);
  assert.deepEqual(
    withHistory([], [human(1)]).map((m) => m.id),
    [1],
  );
});

test("test_a_subagent_is_running_done_failed_or_stopped_and_the_steps_nest_in_its_card", () => {
  // subagent done ends on a terminal task or a non async result
  {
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
  }
  // subagents nests steps and lights running and done agents
  {
    const call = (id: string, name: string) =>
      trace("tool_use", { tool: "Agent", call: id, input: { subagent_type: name }, id: 1 });
    const msgs: ChannelMessage[] = [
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
  }
  // subagent state is running done failed or stopped for the card the dag and the office
  {
    const table: [string, TraceMessage | undefined, TraceMessage | undefined, string][] = [
      ["nothing yet", undefined, undefined, "running"],
      ["progress line", task("running"), undefined, "running"],
      ["completed", task("completed"), undefined, "done"],
      ["failed", task("failed"), undefined, "failed"],
      ["killed", task("killed"), undefined, "stopped"],
      ["stopped", task("stopped"), undefined, "stopped"],
      // a result alone ends a foreground agent, without error
      ["result only", undefined, result(), "done"],
      // the CLI's last progress line says `running`, then the call returns: done, not "✗ running"
      ["running then result", task("running"), result(false), "done"],
      // a background agent's ack is not the end; a terminal task is
      ["ack only", task("running"), result(true), "running"],
      ["ack then failed", task("failed"), result(true), "failed"],
      ["ack then completed", task("completed"), result(true), "done"],
      // an inherited name is no status
      ["inherited name", task("constructor"), undefined, "running"],
    ];
    for (const [name, t, r, want] of table) assert.equal(subagentState(t, r), want, name);
  }
});

test("test_history_is_loaded_once_per_channel_and_a_failure_gives_it_back_to_be_asked_again", async () => {
  // load history gives a failed channel back so it asks again
  {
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
  }
  // load history asks for the channel by its encoded name
  {
    let url = "";
    await loadHistory(new Set(), "web:a b", async (u) => {
      url = String(u);
      return new Response("[]");
    });
    assert.equal(url, "/api/log?channel=web%3Aa%20b");
  }
});

const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "executing",
  halted: "",
  waiting: null,
  chat: null,
  costUsd: 0,
  fixRound: 0,
  model: "",
  effort: "",
  urgent: false,
  tasks: [],
  sessions: {},
  branch: null,
  pr: null,
  ...extra,
});
const line = (
  id: number,
  channel: string,
  kind: TraceMessage["kind"],
  extra: Partial<TraceMessage> = {},
): TraceMessage => trace(kind, { id, channel, ...extra });
const asking = (
  id: number,
  channel: string,
  gate: string,
  text: string,
  taskId: string | null = null,
): ChannelMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${taskId ?? ""}`,
  id,
  channel,
  gate,
  text,
  taskId,
});

test("test_a_feature_run_is_slotted_among_the_chats_lines_and_is_live_or_done_by_its_feature", () => {
  // chat view slots a feature run among the lines by row id
  {
    const msgs: ChannelMessage[] = [
      { type: "human", channel: "web:a", text: "go", id: 1 },
      line(2, "F", "tool_use", { tool: "Read", call: "t1" }),
      line(3, "F", "result", { input: { costUsd: 0.1 } }),
      { type: "human", channel: "web:a", text: "and?", id: 5 },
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
  }
  // chat view puts a run last when the lines have no later row
  {
    const msgs: ChannelMessage[] = [
      { type: "human", channel: "web:a", text: "go", id: 1 },
      line(9, "F", "text", { text: "hi" }),
    ];
    const view = chatView(msgs, [feature("F", { chat: "web:a" })], "web:a");
    assert.deepEqual(
      view.items.map((m) => ("rows" in m ? "run" : m.id)),
      [1, "run"],
    );
  }
  // a run without a result is live while its feature is working
  {
    const msgs: ChannelMessage[] = [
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
    const waiting = { gate: "spec", taskId: null };
    const over = { "F/business-analyst": false, "F/software-engineer": false };
    assert.deepEqual(live([feature("F", { ...mine, waiting })]), over);
    assert.deepEqual(live([feature("F", { ...mine, state: "deployed" })]), over);
  }
  // a run without a result is done when its feature waits or deployed and stopped otherwise
  {
    const msgs: ChannelMessage[] = [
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
    const waiting = { gate: "spec", taskId: null };
    const H = feature("H", { ...mine, waiting }); // it has a result: the result says how it ended
    assert.deepEqual(ends([feature("F", { ...mine, waiting }), H]), { F: true, H: false });
    assert.deepEqual(ends([feature("F", { ...mine, state: "deployed" }), H]), {
      F: true,
      H: false,
    });
    assert.deepEqual(ends([feature("F", { ...mine, state: "halted" }), H]), { F: false, H: false });
    assert.deepEqual(ends([feature("F", mine), H]), { F: false, H: false }); // still working: live, not done
    assert.deepEqual(ends([H]), { H: false }); // a feature the chat does not own has no run drawn
  }
  // edges: deltas, task lines and rate limits belong to no run, a run's parallel tasks are runs of their own,
  // a line with no row id still makes a run (placed last), and a chat that owns nothing draws no run
  const mixed: ChannelMessage[] = [
    { type: "human", channel: "web:a", text: "go", id: 1 },
    line(2, "F", "delta", { text: "x" }),
    line(3, "F", "rate_limit"),
    line(4, "F", "task", { call: "c" }),
    line(5, "F", "text", { text: "a", task: "api" }),
    line(6, "F", "text", { text: "b", task: "model" }),
    trace("text", { channel: "F", id: undefined, text: "no id" }),
  ];
  const mixedView = chatView(mixed, [feature("F", { chat: "web:a" })], "web:a");
  const runs = mixedView.items.flatMap((m) => ("rows" in m ? [m] : []));
  assert.deepEqual(
    runs.map((r) => r.rows.map((x) => x.text)),
    [["a"], ["b"], ["no id"]],
  );
  assert.equal(mixedView.items.at(-1) === runs[2], true);
  assert.deepEqual(chatView([], [], "web:a").items, []);
  assert.deepEqual(
    chatView(mixed, [], "web:a").items.map((m) => ("rows" in m ? "run" : m.id)),
    [1],
  );
});

test("test_the_chat_view_reads_its_gate_texts_its_turn_and_whether_the_developer_is_busy", () => {
  // chat view slips are the gate texts without the memory tail
  {
    const msgs: ChannelMessage[] = [
      asking(1, "F", "plan", "the plan\n\nMemory (kept if you approve):\n- a fact"),
      asking(2, "G", "plan", "not mine"),
    ];
    const view = chatView(
      msgs,
      [feature("F", { chat: "web:a" }), feature("G", { chat: "web:b" })],
      "web:a",
    );
    assert.deepEqual([...view.gateTexts], ["the plan"]);
  }
  // chat view reads the current turn after the last human line
  {
    const call = (id: number, c: string) =>
      line(id, "", "tool_use", { tool: "Agent", call: c, input: { subagent_type: "review" } });
    const msgs: ChannelMessage[] = [
      call(1, "old"),
      { type: "human", channel: "", text: "next", id: 2 },
      call(3, "new"),
      line(4, "", "tool_use", { tool: "Read", call: "r" }),
      line(5, "", "result", { input: { costUsd: 1 } }),
    ];
    const view = chatView(msgs, [], "");
    assert.deepEqual(
      view.turnCalls.map((c) => c.call),
      ["new"],
    );
    assert.equal(view.turnResult?.id, 5);
  }
  // chat view says the developer is busy while it streams or a subagent runs
  {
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
  }
});

test("test_the_traces_inputs_notes_and_turns_read_as_what_they_are", () => {
  assert.equal(agentName(trace("tool_use")), "agent");
  assert.equal(agentName(trace("tool_use", { input: { subagent_type: "review" } })), "review");
  assert.deepEqual(taskInput(undefined), {});
  assert.equal(taskInput(trace("task", { input: { status: "failed" } })).status, "failed");
  assert.deepEqual(resultInput(trace("result", { input: null })), {});
  assert.equal(resultInput(trace("result", { input: { isError: true } })).isError, true);
  // only a dated line of a feed chat is a note
  {
    const note = (
      channel: string,
      extra: Partial<Extract<ChannelMessage, { type: "notify" }>> = {},
    ): ChannelMessage => ({
      type: "notify",
      channel,
      text: "mail",
      at: 100,
      id: 1,
      ...extra,
    });
    assert.equal(isBellItem(note("web:inbox")), true);
    assert.equal(isBellItem(note("web:routines")), true);
    assert.equal(isBellItem(note("web:a")), false);
    assert.equal(isBellItem(note("web:inbox", { at: undefined })), false);
    assert.equal(isBellItem(note("web:inbox", { id: undefined })), false);
    // a watchdog's blocker in any chat counts; its lesser notes stay lines of that chat
    assert.equal(isBellItem(note("web:a", { watchdog: "blocker" })), true);
    assert.equal(isBellItem(note("web:a", { watchdog: "concern" })), false);
    assert.equal(isBellItem(note("web:a", { watchdog: "blocker", id: undefined })), false);
    assert.equal(isBellItem({ type: "human", channel: "web:inbox", text: "x", id: 1 }), false);
  }
  // a turn runs while the traces after the last human line have no result
  const TURNS: [string, ChannelMessage[], boolean][] = [
    ["nothing", [], false],
    ["a human line only", [human(1)], false],
    ["a trace after it", [human(1), trace("text")], true],
    ["its result", [human(1), trace("text"), trace("result")], false],
    [
      "a new human line after a result",
      [human(1), trace("result"), human(2), trace("tool_use")],
      true,
    ],
    ["no human line: not a chat turn", [trace("text")], false],
    ["a rate limit is no work", [human(1), trace("rate_limit")], false],
    ["a delta is work", [human(1), trace("delta", { text: "x" })], true],
    [
      "a note after the result",
      [human(1), trace("result"), { type: "notify", channel: "", text: "n" }],
      false,
    ],
    ["two results", [human(1), trace("result"), trace("result")], false],
  ];
  for (const [name, msgs, want] of TURNS) assert.equal(turnRunning(msgs), want, name);
  // a diff's file is the `+++` line's, minus the `b/`; its counts skip the headers and a `\ No newline` note
  assert.deepEqual(diffStat("--- a/f.ts\n+++ b/f.ts\n@@ -1 +1,2 @@\n ctx\n+a\n+b\n-c"), {
    file: "f.ts",
    add: 2,
    del: 1,
  });
  assert.equal(diffStat("+++ /dev/null\n-x").file, "");
  assert.deepEqual(diffStat(""), { file: "", add: 0, del: 0 });
  assert.deepEqual(diffStat("--- a/đường dẫn.ts\r\n+++ b/đường dẫn.ts\r\n+x\r\n"), {
    file: "đường dẫn.ts",
    add: 1,
    del: 0,
  });
});

const task = (status: string) => trace("task", { call: "c", input: { status } });
const result = (async?: boolean) => trace("tool_result", { call: "c", input: { async } });

/** The slip of a feature waiting at a gate, as the server lists it. */
const waiting = (channel: string, gate: string, taskId: string | null): SlipMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${taskId ?? ""}`,
  channel,
  gate,
  text: "",
  taskId,
});
const note = (id: number, at: number, text = `note ${id}`): BellItem => ({
  id,
  channel: "web:inbox",
  text,
  at,
});
const bot = (requests: BotStatus["requests"]): BotStatus => ({
  app: "telegram",
  label: "Telegram",
  connected: true,
  name: "",
  link: "",
  on: true,
  reports: false,
  error: "",
  allow: [],
  owner: "",
  requests,
});
/** [key, fresh] of each row of a tab. */
const keys = (rows: Record<BellTab, BellRow[]>, tab: BellTab) =>
  rows[tab].map((r) => [r.key, r.fresh]);

test("test_the_bell_sorts_what_needs_the_human_into_tabs_and_opens_what_each_row_names", () => {
  // bell rows sort gates requests stopped features and notes into tabs
  {
    const features = [
      feature("g1", { waiting: { gate: "plan", taskId: null }, title: "A plan", chat: "web:c1" }),
      feature("h1", { state: "halted", halted: "quota", title: "Stuck", chat: "web:c2" }),
      feature("h2", { state: "halted", halted: "tests", chat: null }),
      feature("d1", { state: "deployed", title: "Shipped", costUsd: 1.234, chat: "web:c3" }),
    ];
    const notes = [note(1, 100), note(2, 200, "Digest\n • 3 mails"), note(3, 300)];
    const conns = { telegram: bot([{ id: "7", name: "Eve", text: "hi", at: 50 }]) };
    const slips = [waiting("g1", "plan", null)];
    const rows = bellRows({ features, slips, notes, conns, seen: 150, acked: ["h2"] });
    // needs you: the gate, the stranger, the stopped feature not opened yet
    assert.deepEqual(keys(rows, "need"), [
      ["g1|gate:plan:", true],
      ["r:telegram:7", true],
      ["h1", true],
    ]);
    // for your info: the notes newer than `seen`, newest first
    assert.deepEqual(keys(rows, "info"), [
      ["n3", true],
      ["n2", true],
    ]);
    // done: the notes already read, the stopped feature opened once, the deployed one
    assert.deepEqual(keys(rows, "done"), [
      ["n1", false],
      ["h2", false],
      ["d1", false],
    ]);
    // what each row says and opens
    const [gate, request, stopped] = rows.need;
    assert.deepEqual(
      [gate.head, gate.sub, gate.when, gate.open],
      [
        "The plan is ready for you",
        "A plan · g1",
        "gate",
        { kind: "slip", id: "g1|gate:plan:", chat: "web:c1" },
      ],
    );
    assert.deepEqual(
      [request.head, request.sub, request.when, request.open],
      ["Eve wants to chat on Telegram", "hi", 50, { kind: "connections" }],
    );
    assert.deepEqual(
      [stopped.head, stopped.sub, stopped.when, stopped.open],
      ["Stopped: quota", "Stuck · h1", "stopped", { kind: "chat", chat: "web:c2", ack: "h1" }],
    );
    const digest = rows.info[1];
    assert.deepEqual(
      [digest.head, digest.sub, digest.when, digest.open],
      ["Digest", "3 mails", 200, { kind: "chat", chat: "web:inbox" }],
    );
    const shipped = rows.done[2];
    assert.deepEqual(
      [shipped.head, shipped.sub, shipped.when, shipped.open],
      ["Deployed: Shipped", "feature d1 · $1.23", "done", { kind: "chat", chat: "web:c3" }],
    );
  }
  // bell rows show a gate name with its task and nothing when all is quiet
  {
    const rows = bellRows({
      features: [feature("f", { title: "T", waiting: { gate: "change", taskId: "t1" } })],
      slips: [waiting("f", "change", "t1")],
      notes: [],
      conns: null,
      seen: 0,
      acked: [],
    });
    assert.equal(rows.need[0].sub, "T · f · t1");
    const quiet = bellRows({
      features: [],
      slips: [],
      notes: [],
      conns: null,
      seen: 0,
      acked: [],
    });
    assert.deepEqual(quiet, { need: [], info: [], done: [] });
  }
  // a watchdog blocker is a needs you row until its chat is opened
  {
    const blocker: BellItem = {
      id: 9,
      channel: "web:c1",
      text: "watchdog (blocker): stop deleting src/auth.ts",
      at: 400,
      watchdog: "blocker",
    };
    const all = { features: [], slips: [], notes: [note(1, 100), blocker], conns: null, seen: 0 };
    const open = bellRows({ ...all, acked: [] });
    assert.deepEqual(keys(open, "need"), [["w9", true]]);
    assert.deepEqual(keys(open, "info"), [["n1", true]]); // a blocker is not also an info row
    assert.deepEqual(
      [open.need[0].head, open.need[0].sub, open.need[0].open],
      [
        "Watchdog: blocker",
        "watchdog (blocker): stop deleting src/auth.ts",
        { kind: "chat", chat: "web:c1", ack: "w9" },
      ],
    );
    const seen = bellRows({ ...all, acked: ["w9"] });
    assert.deepEqual(keys(seen, "need"), []);
    assert.deepEqual(keys(seen, "done"), [["w9", false]]);
  }
  // bell done tab keeps the eight newest read notes and deployed features
  {
    const notes = Array.from({ length: 12 }, (_, i) => note(i + 1, i + 1));
    const features = Array.from({ length: 12 }, (_, i) =>
      feature(`d${i + 1}`, { state: "deployed", title: `T${i + 1}` }),
    );
    const done = bellRows({ features, slips: [], notes, conns: null, seen: 100, acked: [] }).done;
    assert.deepEqual(
      done.map((r) => r.key),
      [
        ...Array.from({ length: 8 }, (_, i) => `n${12 - i}`),
        ...Array.from({ length: 8 }, (_, i) => `d${12 - i}`),
      ],
    );
  }
  // a declined feature is over but no failure so the bell does not list it
  {
    const features = [feature("n1", { state: "declined", halted: "not now", title: "No" })];
    const rows = bellRows({ features, slips: [], notes: [], conns: null, seen: 0, acked: [] });
    assert.deepEqual(rows, { need: [], info: [], done: [] });
    const run = { key: "k", fid: "n1", role: "qa", rows: [], at: 0, live: false, done: false };
    assert.equal(runLive(run, features[0]), false);
  }
});

test("test_the_acked_list_is_read_safely_and_grows_by_one_up_to_its_cap", () => {
  // read acked takes only a list of strings and keeps the newest hundred
  {
    assert.deepEqual(readAcked(null), []);
    assert.deepEqual(readAcked("not json"), []);
    assert.deepEqual(readAcked('{"a":1}'), []);
    assert.deepEqual(readAcked("null"), []);
    assert.deepEqual(readAcked('["a",1,null,"b"]'), ["a", "b"]);
    const many = JSON.stringify(Array.from({ length: 250 }, (_, i) => `f${i}`));
    const kept = readAcked(many);
    assert.equal(kept.length, 100);
    assert.equal(kept[0], "f150");
    assert.equal(kept.at(-1), "f249");
  }
  // ack adds an id as the newest once and never grows past the cap
  {
    assert.deepEqual(ack(["a", "b"], "c"), ["a", "b", "c"]);
    assert.deepEqual(ack(["a", "b", "c"], "a"), ["b", "c", "a"]);
    const full = Array.from({ length: 100 }, (_, i) => `f${i}`);
    const next = ack(full, "new");
    assert.equal(next.length, 100);
    assert.equal(next[0], "f1");
    assert.equal(next.at(-1), "new");
  }
});
