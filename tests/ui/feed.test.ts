import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  BotStatus,
  ChannelMessage,
  FeatureSummary,
  SlipMessage,
} from "../../src/core/wire.ts";
import {
  agentName,
  applyBatch,
  type BellItem,
  type BellRow,
  type BellTab,
  bellNotes,
  bellRows,
  byChannel,
  diffStat,
  isBellItem,
  linesOf,
  loadHistory,
  mergeLiveBatch,
  type RunGroup,
  readAcked,
  resultInput,
  runLive,
  subagentDone,
  subagentState,
  subagents,
  taskInput,
  turnRunning,
  withAcked,
  withHistory,
} from "../../ui/src/feed.ts";
import type { TraceMessage } from "../../ui/src/types.ts";
import { INBOX, ROUTINES } from "../../ui/src/types.ts";
import { transcriptOf } from "../support/transcript.ts";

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
  (body: unknown, status = 200): (() => Promise<Response>) =>
  async (): Promise<Response> =>
    new Response(JSON.stringify(body), { status });

test("test_a_live_stream_grows_into_its_final_line_and_history_and_batches_keep_each_line_once", () => {
  (function mergeGrowsALiveLineAndReplacesItWithTheFinalOne(): void {
    const start = trace("delta", { text: "he", input: { start: true } });
    const more = trace("delta", { text: "llo" });
    const out = mergeLiveBatch([], [start, more]);
    assert.equal(out.length, 1);
    assert.equal((out[0] as TraceMessage).text, "hello");
    const done = mergeLiveBatch(out, [trace("text", { text: "hello!", id: 7 })]);
    assert.deepEqual(
      done.map((m) => [m.type === "trace" && m.kind, m.type === "trace" && m.text]),
      [["text", "hello!"]],
    );
  })();
  (function mergeKeepsStreamsOfDifferentRolesApart(): void {
    const lead = trace("delta", { text: "a", role: "tech-lead", input: { start: true } });
    const tester = trace("delta", { text: "b", role: "quality-assurance", input: { start: true } });
    const live = (task: string, text: string, start = false): TraceMessage =>
      trace("delta", { text, task, ...(start && { input: { start } }) });
    const two = mergeLiveBatch(
      [],
      [live("api", "a", true), live("db", "b", true), live("api", "2")],
    );
    assert.deepEqual(
      two.map((m) => (m.type === "trace" ? m.text : "")),
      ["a2", "b"],
      "two tasks of one role at once",
    );
    const out = mergeLiveBatch([lead], [tester, trace("delta", { text: "2", role: "tech-lead" })]);
    assert.deepEqual(
      out.map((m) => m.type === "trace" && m.text),
      ["a2", "b"],
    );
  })();
  (function mergeReplacesATaskLineWithTheSameCallAndKeepsOneResultPerTurn(): void {
    const first = trace("task", { call: "c1", text: "one" });
    const second = trace("task", { call: "c1", text: "two" });
    const other = trace("task", { call: "c2", text: "other" });
    assert.deepEqual(
      mergeLiveBatch([first, other], [second]).map((m) => m.type === "trace" && m.text),
      ["two", "other"],
    );
    const r1 = trace("result", { text: "r1", input: { costUsd: 1 } });
    const r2 = trace("result", { text: "r2", input: { costUsd: 2 } });
    const out = mergeLiveBatch([human(1), r1], [r2]);
    assert.deepEqual(
      out.map((m) => m.type === "trace" && m.text),
      [false, "r2"],
    );
    assert.equal(mergeLiveBatch([r1, human(2)], [r2]).length, 3);
  })();
  (function withHistoryPutsHistoryBeforeLiveAndKeepsARowOnce(): void {
    const live = [human(3), human(4)];
    const hist = [human(1), human(2), human(3)];
    assert.deepEqual(
      withHistory(live, hist).map((m) => m.id),
      [1, 2, 3, 4],
    );
    const notes: ChannelMessage[] = [{ type: "notify", channel: "", text: "a" }];
    assert.equal(withHistory(notes, [{ type: "notify", channel: "", text: "b" }]).length, 2);
  })();
  (function applyBatchDropsStateLinesAndForgetsAResetChannel(): void {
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
    const after = applyBatch(byChannel(prev), batch);
    assert.deepEqual(
      ["f1", "f2"].flatMap((channel) => linesOf(after, channel).map((m) => m.id)),
      [3, 2],
    );
  })();
  (function aBatchTouchesOnlyItsChannelsAndTheBellReadsThemAll(): void {
    const note = (channel: string, at: number): ChannelMessage => ({
      type: "notify",
      channel,
      text: channel,
      at,
      id: at,
    });
    const before = applyBatch(new Map(), [note(ROUTINES, 2), human(1)]);
    const after = applyBatch(before, [note(INBOX, 1)]);
    assert.equal(linesOf(after, ROUTINES), linesOf(before, ROUTINES));
    assert.equal(linesOf(after, ""), linesOf(before, ""));
    assert.deepEqual(
      bellNotes(after).map((line) => line.channel),
      [INBOX, ROUTINES],
      "oldest first across channels",
    );
    assert.equal(
      applyBatch(after, [{ type: "state", channel: "f", state: "x", costUsd: 0, chat: null }]),
      after,
      "nothing for a transcript keeps the same map",
    );
  })();
  assert.deepEqual(mergeLiveBatch([], []), []);
  const was: ChannelMessage[] = [trace("delta", { text: "đ", input: { start: true } })];
  const grown = mergeLiveBatch(was, [trace("delta", { text: "ường" })]);
  assert.equal((was[0] as TraceMessage).text, "đ");
  assert.equal((grown[0] as TraceMessage).text, "đường");
  const orphan = mergeLiveBatch([], [trace("delta", { text: "tail" })]);
  assert.deepEqual(
    orphan.map((m) => (m as TraceMessage).text),
    ["tail"],
  );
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
  const streaming = mergeLiveBatch(
    [],
    [call, json, inner, trace("delta", { text: "!", parent: "a" })],
  );
  assert.deepEqual(
    streaming.map((m) => (m as TraceMessage).text),
    ['{"command":"ls"}', "inner!"],
  );
  const settled = mergeLiveBatch(streaming, [
    trace("tool_use", { tool: "Bash", call: "c1", text: "ls", id: 9 }),
  ]);
  assert.deepEqual(
    settled.map((m) => [(m as TraceMessage).kind, (m as TraceMessage).text]),
    [
      ["tool_use", "ls"],
      ["delta", "inner!"],
    ],
  );
  const odd: ChannelMessage[] = [{ type: "notify", channel: "", text: "n" }];
  assert.deepEqual(mergeLiveBatch(odd, odd), [odd[0], odd[0]]);
  assert.deepEqual(linesOf(applyBatch(byChannel(odd), []), ""), odd);
  assert.equal(withHistory([], []).length, 0);
  assert.deepEqual(
    withHistory([], [human(1)]).map((m) => m.id),
    [1],
  );
});

test("test_a_subagent_is_running_done_failed_or_stopped_and_the_steps_nest_in_its_card", () => {
  (function subagentDoneEndsOnATerminalTaskOrANonAsyncResult(): void {
    const task = (status: string): TraceMessage => trace("task", { call: "c", input: { status } });
    const result = (async?: boolean): TraceMessage =>
      trace("tool_result", { call: "c", input: { async } });
    assert.equal(subagentDone(), false);
    assert.equal(subagentDone(task("running")), false);
    for (const status of ["completed", "failed", "killed", "stopped"])
      assert.equal(subagentDone(task(status)), true, status);
    assert.equal(subagentDone(undefined, result()), true);
    assert.equal(subagentDone(task("running"), result(false)), true);
    assert.equal(subagentDone(task("running"), result(true)), false);
    assert.equal(subagentDone(task("completed"), result(true)), true);
    assert.equal(subagentDone(task("constructor")), false);
  })();
  (function subagentsNestsStepsAndLightsRunningAndDoneAgents(): void {
    const call = (id: string, name: string): TraceMessage =>
      trace("tool_use", { tool: "Agent", call: id, input: { subagent_type: name }, id: 1 });
    const msgs: ChannelMessage[] = [
      human(1),
      call("a", "review"),
      trace("tool_use", { tool: "Read", call: "s1", parent: "a" }),
      trace("tool_result", { call: "a", input: { async: false } }),
      call("b", "test"),
      trace("tool_result", { call: "b", input: { async: true } }),
      trace("task", { call: "b", input: { status: "running" } }),
    ];
    const nested = subagents(msgs);
    assert.deepEqual(nested.activity, { review: "done", test: "running" });
    assert.equal(nested.steps.get("a")?.length, 1);
    assert.deepEqual([...nested.results.keys()], ["a", "b"]);
    assert.deepEqual([...nested.tasks.keys()], ["b"]);
    assert.deepEqual(
      nested.top.map((m) => m.type),
      ["human", "trace", "trace"],
    );
    const two = subagents([call("a", "x"), call("b", "x"), trace("tool_result", { call: "a" })]);
    assert.deepEqual(two.activity, { x: "running" });
  })();
  (function subagentStateIsRunningDoneFailedOrStoppedForTheCardTheDagAndTheOffice(): void {
    const table: [string, TraceMessage | undefined, TraceMessage | undefined, string][] = [
      ["nothing yet", undefined, undefined, "running"],
      ["progress line", task("running"), undefined, "running"],
      ["completed", task("completed"), undefined, "done"],
      ["failed", task("failed"), undefined, "failed"],
      ["killed", task("killed"), undefined, "stopped"],
      ["stopped", task("stopped"), undefined, "stopped"],
      ["result only", undefined, result(), "done"],
      ["running then result", task("running"), result(false), "done"],
      ["ack only", task("running"), result(true), "running"],
      ["ack then failed", task("failed"), result(true), "failed"],
      ["ack then completed", task("completed"), result(true), "done"],
      ["inherited name", task("constructor"), undefined, "running"],
    ];
    for (const [name, progress, outcome, want] of table)
      assert.equal(subagentState(progress, outcome), want, name);
  })();
});

test("test_history_is_loaded_once_per_channel_and_a_failure_gives_it_back_to_be_asked_again", async () => {
  await (async function loadHistoryGivesAFailedChannelBackSoItAsksAgain(): Promise<void> {
    const loaded = new Set<string>();
    const rows = [human(1)];
    assert.deepEqual(await loadHistory(loaded, "web:a", reply({ error: "down" }, 500)), []);
    assert.equal(loaded.has("web:a"), false);
    const refused = async (): Promise<never> => {
      throw new TypeError("fetch failed");
    };
    assert.deepEqual(await loadHistory(loaded, "web:a", refused), []);
    assert.equal(loaded.has("web:a"), false);
    assert.deepEqual(await loadHistory(loaded, "web:a", async () => new Response("<html>")), []);
    assert.equal(loaded.has("web:a"), false);
    assert.deepEqual(await loadHistory(loaded, "web:a", reply(rows)), rows);
    assert.equal(loaded.has("web:a"), true);
    let asked = 0;
    const count = async (): Promise<Response> => {
      asked++;
      return new Response("[]");
    };
    assert.deepEqual(await loadHistory(loaded, "web:a", count), []);
    assert.equal(asked, 0);
  })();
  await (async function loadHistoryAsksForTheChannelByItsEncodedName(): Promise<void> {
    let url = "";
    await loadHistory(new Set(), "web:a b", async (asked): Promise<Response> => {
      url = String(asked);
      return new Response("[]");
    });
    assert.equal(url, "/api/log?channel=web%3Aa%20b");
  })();
});

const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "executing",
  stopReason: "",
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
  mergeRequest: null,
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
  (function chatViewSlotsAFeatureRunAmongTheLinesByRowId(): void {
    const msgs: ChannelMessage[] = [
      { type: "human", channel: "web:a", text: "go", id: 1 },
      line(2, "F", "tool_use", { tool: "Read", call: "t1" }),
      line(3, "F", "result", { input: { costUsd: 0.1 } }),
      { type: "human", channel: "web:a", text: "and?", id: 5 },
    ];
    const view = transcriptOf(msgs, [feature("F", { chat: "web:a" })], "web:a");
    assert.deepEqual(
      view.items.map((m) => (m.type === "run" ? `run ${m.fid}` : m.id)),
      [1, "run F", 5],
    );
    const other = transcriptOf(msgs, [feature("F", { chat: "web:b" })], "web:a");
    assert.deepEqual(
      other.items.map((m) => (m.type === "run" ? "run" : m.id)),
      [1, 5],
    );
  })();
  (function chatViewPutsARunLastWhenTheLinesHaveNoLaterRow(): void {
    const msgs: ChannelMessage[] = [
      { type: "human", channel: "web:a", text: "go", id: 1 },
      line(9, "F", "text", { text: "hi" }),
    ];
    const view = transcriptOf(msgs, [feature("F", { chat: "web:a" })], "web:a");
    assert.deepEqual(
      view.items.map((m) => (m.type === "run" ? "run" : m.id)),
      [1, "run"],
    );
  })();
  (function aRunWithoutAResultIsLiveWhileItsFeatureIsWorking(): void {
    const msgs: ChannelMessage[] = [
      line(1, "F", "tool_use", { tool: "Read", call: "a", role: "business-analyst" }),
      line(2, "F", "tool_use", { tool: "Read", call: "b", role: "software-engineer" }),
      line(3, "G", "tool_use", { tool: "Read", call: "c", role: "software-engineer" }),
      line(4, "H", "tool_use", { tool: "Read", call: "d", role: "software-engineer" }),
      line(5, "H", "result", { role: "software-engineer" }),
    ];
    const live = (list: FeatureSummary[]): Record<string, boolean> =>
      Object.fromEntries(
        transcriptOf(msgs, list, "web:a")
          .items.flatMap((m) => (m.type === "run" ? [m] : []))
          .map((r) => [`${r.fid}/${r.role}`, r.live]),
      );
    const mine = { chat: "web:a" };
    const working = [
      feature("F", mine),
      feature("G", { ...mine, state: "halted" }),
      feature("H", { ...mine, state: "executing" }),
    ];
    assert.deepEqual(live(working), {
      "F/business-analyst": true,
      "F/software-engineer": true,
      "G/software-engineer": false,
      "H/software-engineer": false,
    });
    const waiting = { gate: "spec", taskId: null };
    const over = { "F/business-analyst": false, "F/software-engineer": false };
    assert.deepEqual(live([feature("F", { ...mine, waiting })]), over);
    assert.deepEqual(live([feature("F", { ...mine, state: "deployed" })]), over);
  })();
  (function aRunWithoutAResultIsDoneWhenItsFeatureWaitsOrDeployedAndStoppedOtherwise(): void {
    const msgs: ChannelMessage[] = [
      line(1, "F", "tool_use", { tool: "Read", call: "a", role: "business-analyst" }),
      line(2, "H", "tool_use", { tool: "Read", call: "b", role: "business-analyst" }),
      line(3, "H", "result", { role: "business-analyst" }),
    ];
    const ends = (list: FeatureSummary[]): Record<string, boolean> =>
      Object.fromEntries(
        transcriptOf(msgs, list, "web:a")
          .items.flatMap((m) => (m.type === "run" ? [m] : []))
          .map((r) => [r.fid, r.done]),
      );
    const mine = { chat: "web:a" };
    const waiting = { gate: "spec", taskId: null };
    const answered = feature("H", { ...mine, waiting });
    assert.deepEqual(ends([feature("F", { ...mine, waiting }), answered]), { F: true, H: false });
    assert.deepEqual(ends([feature("F", { ...mine, state: "deployed" }), answered]), {
      F: true,
      H: false,
    });
    assert.deepEqual(ends([feature("F", { ...mine, state: "halted" }), answered]), {
      F: false,
      H: false,
    });
    assert.deepEqual(ends([feature("F", mine), answered]), { F: false, H: false });
    assert.deepEqual(ends([answered]), { H: false });
  })();
  const mixed: ChannelMessage[] = [
    { type: "human", channel: "web:a", text: "go", id: 1 },
    line(2, "F", "delta", { text: "x" }),
    line(3, "F", "rate_limit"),
    line(4, "F", "task", { call: "c" }),
    line(5, "F", "text", { text: "a", task: "api" }),
    line(6, "F", "text", { text: "b", task: "model" }),
    trace("text", { channel: "F", id: undefined, text: "no id" }),
  ];
  const mixedView = transcriptOf(mixed, [feature("F", { chat: "web:a" })], "web:a");
  const runs = mixedView.items.flatMap((m) => (m.type === "run" ? [m] : []));
  assert.deepEqual(
    runs.map((r) => r.rows.map((x) => x.text)),
    [["a"], ["b"], ["no id"]],
  );
  assert.equal(mixedView.items.at(-1) === runs[2], true);
  assert.deepEqual(transcriptOf([], [], "web:a").items, []);
  assert.deepEqual(
    transcriptOf(mixed, [], "web:a").items.map((m) => (m.type === "run" ? "run" : m.id)),
    [1],
  );
});

test("test_the_chat_view_reads_its_gate_texts_its_turn_and_whether_the_developer_is_busy", () => {
  (function chatViewSlipsAreTheGateTextsWithoutTheMemoryTail(): void {
    const msgs: ChannelMessage[] = [
      asking(1, "F", "plan", "the plan\n\nMemory (kept if you approve):\n- a fact"),
      asking(2, "G", "plan", "not mine"),
    ];
    const view = transcriptOf(
      msgs,
      [feature("F", { chat: "web:a" }), feature("G", { chat: "web:b" })],
      "web:a",
    );
    assert.deepEqual([...view.gateTexts], ["the plan"]);
  })();
  (function chatViewReadsTheCurrentTurnAfterTheLastHumanLine(): void {
    const call = (id: number, callId: string): TraceMessage =>
      line(id, "", "tool_use", { tool: "Agent", call: callId, input: { subagent_type: "review" } });
    const msgs: ChannelMessage[] = [
      call(1, "old"),
      { type: "human", channel: "", text: "next", id: 2 },
      call(3, "new"),
      line(4, "", "tool_use", { tool: "Read", call: "r" }),
      line(5, "", "result", { input: { costUsd: 1 } }),
    ];
    const view = transcriptOf(msgs, [], "");
    assert.deepEqual(
      view.turnCalls.map((c) => c.call),
      ["new"],
    );
    assert.equal(view.turnResult?.id, 5);
  })();
  (function chatViewSaysTheDeveloperIsBusyWhileItStreamsOrASubagentRuns(): void {
    const streaming = transcriptOf([line(1, "", "delta", { text: "x" })], [], "");
    assert.equal(streaming.leadBusy, true);
    const quiet = transcriptOf([line(1, "", "text", { text: "x" })], [], "");
    assert.equal(quiet.leadBusy, false);
    const running = transcriptOf(
      [
        line(1, "", "tool_use", { tool: "Agent", call: "c", input: { subagent_type: "review" } }),
        line(2, "", "text", { text: "x" }),
      ],
      [],
      "",
    );
    assert.equal(running.leadBusy, true);
    assert.deepEqual(running.activity, { review: "running" });
  })();
});

test("test_the_traces_inputs_notes_and_turns_read_as_what_they_are", () => {
  assert.equal(agentName(trace("tool_use")), "agent");
  assert.equal(agentName(trace("tool_use", { input: { subagent_type: "review" } })), "review");
  assert.deepEqual(taskInput(undefined), {});
  assert.equal(taskInput(trace("task", { input: { status: "failed" } })).status, "failed");
  assert.deepEqual(resultInput(trace("result", { input: null })), {});
  assert.equal(resultInput(trace("result", { input: { isError: true } })).isError, true);
  (function onlyADatedLineOfAFeedChatIsANote(): void {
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
    assert.equal(isBellItem(note("web:a", { watchdog: "blocker" })), true);
    assert.equal(isBellItem(note("web:a", { watchdog: "concern" })), false);
    assert.equal(isBellItem(note("web:a", { watchdog: "blocker", id: undefined })), false);
    assert.equal(isBellItem({ type: "human", channel: "web:inbox", text: "x", id: 1 }), false);
  })();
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

const task = (status: string): TraceMessage => trace("task", { call: "c", input: { status } });
const result = (async?: boolean): TraceMessage =>
  trace("tool_result", { call: "c", input: { async } });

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
const keys = (rows: Record<BellTab, BellRow[]>, tab: BellTab): [string, boolean][] =>
  rows[tab].map((r) => [r.key, r.fresh]);

test("test_the_bell_sorts_what_needs_the_human_into_tabs_and_opens_what_each_row_names", () => {
  (function bellRowsSortGatesRequestsStoppedFeaturesAndNotesIntoTabs(): void {
    const features = [
      feature("g1", { waiting: { gate: "plan", taskId: null }, title: "A plan", chat: "web:c1" }),
      feature("h1", { state: "halted", stopReason: "quota", title: "Stuck", chat: "web:c2" }),
      feature("h2", { state: "halted", stopReason: "tests", chat: null }),
      feature("d1", { state: "deployed", title: "Shipped", costUsd: 1.234, chat: "web:c3" }),
    ];
    const notes = [note(1, 100), note(2, 200, "Digest\n • 3 mails"), note(3, 300)];
    const connections = { telegram: bot([{ id: "7", name: "Eve", text: "hi", at: 50 }]) };
    const slips = [waiting("g1", "plan", null)];
    const rows = bellRows({ features, slips, notes, connections, seen: 150, acked: ["h2"] });
    assert.deepEqual(keys(rows, "need"), [
      ["g1|gate:plan:", true],
      ["r:telegram:7", true],
      ["h1", true],
    ]);
    assert.deepEqual(keys(rows, "info"), [
      ["n3", true],
      ["n2", true],
    ]);
    assert.deepEqual(keys(rows, "done"), [
      ["n1", false],
      ["h2", false],
      ["d1", false],
    ]);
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
  })();
  (function bellRowsShowAGateNameWithItsTaskAndNothingWhenAllIsQuiet(): void {
    const rows = bellRows({
      features: [feature("f", { title: "T", waiting: { gate: "change", taskId: "t1" } })],
      slips: [waiting("f", "change", "t1")],
      notes: [],
      connections: null,
      seen: 0,
      acked: [],
    });
    assert.equal(rows.need[0].sub, "T · f · t1");
    const quiet = bellRows({
      features: [],
      slips: [],
      notes: [],
      connections: null,
      seen: 0,
      acked: [],
    });
    assert.deepEqual(quiet, { need: [], info: [], done: [] });
  })();
  (function aWatchdogBlockerIsANeedsYouRowUntilItsChatIsOpened(): void {
    const blocker: BellItem = {
      id: 9,
      channel: "web:c1",
      text: "watchdog (blocker): stop deleting src/auth.ts",
      at: 400,
      watchdog: "blocker",
    };
    const all = {
      features: [],
      slips: [],
      notes: [note(1, 100), blocker],
      connections: null,
      seen: 0,
    };
    const open = bellRows({ ...all, acked: [] });
    assert.deepEqual(keys(open, "need"), [["w9", true]]);
    assert.deepEqual(keys(open, "info"), [["n1", true]]);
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
  })();
  (function bellDoneTabKeepsTheEightNewestReadNotesAndDeployedFeatures(): void {
    const notes = Array.from({ length: 12 }, (_, i) => note(i + 1, i + 1));
    const features = Array.from({ length: 12 }, (_, i) =>
      feature(`d${i + 1}`, { state: "deployed", title: `T${i + 1}` }),
    );
    const done = bellRows({
      features,
      slips: [],
      notes,
      connections: null,
      seen: 100,
      acked: [],
    }).done;
    assert.deepEqual(
      done.map((r) => r.key),
      [
        ...Array.from({ length: 8 }, (_, i) => `n${12 - i}`),
        ...Array.from({ length: 8 }, (_, i) => `d${12 - i}`),
      ],
    );
  })();
  (function aDeclinedFeatureIsOverButNoFailureSoTheBellDoesNotListIt(): void {
    const features = [feature("n1", { state: "declined", stopReason: "not now", title: "No" })];
    const rows = bellRows({
      features,
      slips: [],
      notes: [],
      connections: null,
      seen: 0,
      acked: [],
    });
    assert.deepEqual(rows, { need: [], info: [], done: [] });
    const run: RunGroup = {
      type: "run",
      key: "k",
      fid: "n1",
      role: "qa",
      rows: [],
      rowId: 0,
      live: false,
      done: false,
    };
    assert.equal(runLive(run, features[0]), false);
  })();
});

test("test_the_acked_list_is_read_safely_and_grows_by_one_up_to_its_cap", () => {
  (function readAckedTakesOnlyAListOfStringsAndKeepsTheNewestHundred(): void {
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
  })();
  (function ackAddsAnIdAsTheNewestOnceAndNeverGrowsPastTheCap(): void {
    assert.deepEqual(withAcked(["a", "b"], "c"), ["a", "b", "c"]);
    assert.deepEqual(withAcked(["a", "b", "c"], "a"), ["b", "c", "a"]);
    const full = Array.from({ length: 100 }, (_, i) => `f${i}`);
    const next = withAcked(full, "new");
    assert.equal(next.length, 100);
    assert.equal(next[0], "f1");
    assert.equal(next.at(-1), "new");
  })();
});
