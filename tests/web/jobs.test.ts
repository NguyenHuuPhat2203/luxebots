import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, FeatureSummary, JobMsg } from "../../src/core/wire.ts";
import { chatView } from "../../web/src/feed.ts";
import {
  agentCells,
  agentsOf,
  applyJob,
  cap,
  type JobRow,
  type JobSource,
  jobRows,
  jobs,
  order,
  rowText,
  seedJobs,
  stepText,
  summary,
} from "../../web/src/jobrows.ts";
import type { Trace } from "../../web/src/types.ts";

const CHAT = "web:c1";
const trace = (kind: Trace["kind"], extra: Record<string, unknown> = {}): Trace =>
  ({
    type: "trace",
    channel: CHAT,
    role: "software-engineer",
    kind,
    text: "",
    ...extra,
  }) as Trace;
const feature = (over: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id: "f1",
  title: "Export",
  state: "executing",
  halted: "",
  waiting: null,
  chat: CHAT,
  cost_usd: 0,
  fix_round: 0,
  model: "",
  effort: "",
  tasks: [],
  sessions: {},
  branch: null,
  pr: null,
  ...over,
});
const check = (over: Partial<JobMsg> = {}): JobMsg => ({
  type: "job",
  channel: "f1",
  job: "tests",
  kind: "check",
  label: "tests",
  status: "running",
  started: 112,
  ...over,
});
const source = (msgs: ChannelMsg[], over: Partial<JobSource> = {}): JobSource => {
  const features = over.features ?? [feature()];
  return {
    view: chatView(msgs, features, CHAT),
    features,
    checks: [],
    chat: CHAT,
    turnRuns: true,
    ...over,
  };
};
const names = (rows: readonly JobRow[]) => rows.map((r) => r.name);

const human = (extra: Record<string, unknown> = {}): ChannelMsg => ({
  type: "human",
  channel: CHAT,
  text: "export the report",
  id: 1,
  at: 90,
  ...extra,
});
const agent = (call: string, type: string, id: number, at: number, extra = {}) =>
  trace("tool_use", {
    tool: "Agent",
    call,
    id,
    at,
    text: `${type}: x`,
    input: { subagent_type: type, description: `Do ${type}` },
    ...extra,
  });
/** a lead's turn: a subagent at work with a step, a shell in the background and a feature's run */
const turn = (): ChannelMsg[] => [
  human(),
  agent("r", "review", 10, 100),
  trace("tool_use", {
    tool: "Read",
    text: "web/src/export.ts\nmore",
    parent: "r",
    id: 11,
    at: 117,
  }),
  trace("task", { call: "r", text: "reading", input: { status: "running", tool_uses: 14 } }),
  trace("tool_use", {
    tool: "Bash",
    call: "b",
    id: 20,
    at: 105,
    text: "npm run dev",
    input: { command: "npm run dev", description: "dev server" },
  }),
  trace("tool_result", { call: "b", id: 21, input: { background_id: "b1" } }),
  trace("task", { call: "b", input: { status: "running", task_type: "local_bash" } }),
  trace("text", { channel: "f1", role: "tech-lead", id: 40, at: 110 }),
  trace("tool_use", {
    channel: "f1",
    role: "tech-lead",
    tool: "Bash",
    text: "npm test",
    id: 41,
    at: 111,
  }),
];

test("test_a_task_line_that_says_it_is_no_shell_is_not_listed_as_one", () => {
  const msgs = [
    trace("tool_use", { tool: "Foo", call: "x", id: 1, at: 100, text: "x" }),
    trace("task", { call: "x", input: { status: "running", task_type: "local_agent" } }),
  ];
  const rows = jobRows(source(msgs));
  assert.deepEqual(
    rows.filter((r) => r.kind === "bash"),
    [],
  );
});

test("test_the_panel_lists_the_subagents_the_shells_the_feature_runs_and_the_checks_of_the_chat", () => {
  const meter = { label: "tests passed", done: 312, total: null };
  const checks = [
    check({ view: { glance: "tests passed 312", meter } }),
    check({ channel: "other", job: "x", label: "someone else" }), // not this chat's
    check({ channel: CHAT, job: "lint", label: "lint", started: 113 }), // the chat's own
  ];
  const rows = jobs(jobRows(source(turn(), { checks })), 120);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.name, r.status]),
    [
      ["agent", "review", "running"],
      ["bash", "dev server", "running"],
      ["flow", "tech-lead", "running"],
      ["check", "tests", "running"],
      ["check", "lint", "running"],
    ],
  );
  const [agent_, shell, flow, tests] = rows;
  assert.deepEqual(rowText(agent_, 120), {
    head: "[agent] review: Do review - 14 tools",
    time: "0:20",
  });
  assert.equal(stepText(agent_.tool, 120), "Read: web/src/export.ts - 3.0s");
  assert.deepEqual(rowText(shell, 120), { head: "[bash] dev server", time: "0:15" });
  assert.deepEqual(rowText(flow, 120), { head: "[flow] tech-lead: Export - 1 tool", time: "0:10" });
  assert.equal(flow.row, 40);
  assert.deepEqual(rowText(tests, 120), { head: "[check] tests - tests passed 312", time: "0:08" });
  assert.equal(tests.view?.meter?.done, 312);
  // a click goes to the card
  assert.deepEqual([agent_.row, shell.row, tests.row], [10, 20, undefined]);
});

test("test_a_shell_in_the_background_is_a_task_line_that_no_agent_call_owns", () => {
  const msgs = [
    ...turn(),
    // a subagent's own subagent: its task line is no shell
    trace("tool_use", { tool: "Agent", call: "n", parent: "r", id: 12, at: 102, input: {} }),
    trace("task", { call: "n", input: { status: "running" } }),
  ];
  const rows = jobRows(source(msgs));
  assert.deepEqual(
    rows.filter((r) => r.kind === "bash").map((r) => r.key),
    ["b"],
  );
  // it ends with its own word, the notification's status
  const ended = [...msgs, trace("task", { call: "b", at: 130, input: { status: "completed" } })];
  const b = jobRows(source(ended)).find((r) => r.kind === "bash");
  assert.deepEqual([b?.status, b?.started, b?.ended], ["done", 105, 130]);
  assert.equal(rowText(b as JobRow, 140).head, "dev server done");
  assert.equal(rowText(b as JobRow, 140).time, "25.0s");
});

test("test_a_job_that_is_over_stays_a_minute_and_the_ones_that_run_come_first", () => {
  const msgs: ChannelMsg[] = [
    human(),
    agent("d", "done-early", 10, 100, {}),
    trace("tool_result", { call: "d", id: 11, at: 140, input: { duration_ms: 40_000 } }),
    agent("e", "done-late", 20, 101),
    trace("tool_result", { call: "e", id: 21, at: 186, input: {} }),
    agent("s", "stopped", 30, 102),
    trace("task", { call: "s", at: 150, input: { status: "killed" } }),
    agent("w", "working", 40, 103),
  ];
  const rows = jobRows(source(msgs, { checks: [check({ status: "failed", ended: 170 })] }));
  // the flow run of f1 has no line here: only the chat's own jobs
  assert.deepEqual(
    jobs(rows, 190).map((r) => [r.name, r.status]),
    [
      ["working", "running"], // runs: first
      ["done-late", "done"], // then the latest end first
      ["tests", "failed"],
      ["stopped", "stopped"],
      ["done-early", "done"],
    ],
  );
  // 60 s after its end a job leaves the panel; one that runs never does
  assert.deepEqual(names(jobs(rows, 201)), ["working", "done-late", "tests", "stopped"]);
  assert.deepEqual(names(jobs(rows, 246)), ["working", "done-late"]);
  assert.deepEqual(names(jobs(rows, 247)), ["working"]);
  // the times it reads
  const late = rows.find((r) => r.name === "done-late") as JobRow;
  assert.deepEqual(rowText(late, 190), { head: "done-late done", time: "1m25s" });
  const killed = rows.find((r) => r.name === "stopped") as JobRow;
  assert.equal(rowText(killed, 190).head, "stopped stopped");
});

test("test_a_subagent_that_a_stop_cut_short_is_not_running", () => {
  const msgs = turn();
  const stopped = jobRows(source(msgs, { turnRuns: false }));
  const r = stopped.find((r) => r.name === "review") as JobRow;
  assert.equal(r.status, "stopped");
  assert.deepEqual(names(jobs(stopped, 120)), ["tech-lead"]); // a feature's run still goes on
  // the Agents table keeps it
  assert.ok(agentsOf(stopped).some((a) => a.name === "review"));
  // a line the human typed after them starts another turn; a steered one does not
  for (const [told, running] of [
    [false, false],
    [true, true],
  ] as const) {
    const more = [...msgs, human({ id: 50, at: 119, told, text: "go on" })];
    const row = jobRows(source(more)).find((x) => x.name === "review");
    assert.equal(row?.status === "running", running);
  }
});

test("test_a_feature_run_is_running_while_its_feature_works_and_done_with_its_result", () => {
  const msgs = turn();
  for (const f of [
    feature({ waiting: { gate: "spec", task_id: null } }),
    feature({ state: "deployed" }),
  ]) {
    assert.ok(!jobRows(source(msgs, { features: [f] })).some((r) => r.kind === "flow"));
  }
  const ended = [
    ...msgs,
    trace("result", {
      channel: "f1",
      role: "tech-lead",
      id: 42,
      at: 196,
      input: { tokens: 5000, context_tokens: 8000 },
    }),
  ];
  const flow = jobRows(source(ended)).find((r) => r.kind === "flow") as JobRow;
  assert.deepEqual([flow.status, flow.started, flow.ended], ["done", 110, 196]);
  assert.deepEqual(rowText(flow, 200), { head: "tech-lead done", time: "1m26s" });
  const failed = ended.slice(0, -1).concat(
    trace("result", {
      channel: "f1",
      role: "tech-lead",
      id: 42,
      at: 196,
      input: { is_error: true },
    }),
  );
  assert.equal(jobRows(source(failed)).find((r) => r.kind === "flow")?.status, "failed");
});

test("test_the_agents_table_lists_the_lead_the_subagents_and_the_feature_agents", () => {
  const msgs = [
    ...turn(),
    trace("tool_result", {
      call: "r",
      id: 13,
      at: 150,
      input: {
        tool_uses: 14,
        total_tokens: 32_100,
        requests: 9,
        context_tokens: 12_400,
        duration_ms: 50_000,
      },
    }),
    trace("result", {
      id: 60,
      at: 160,
      input: { tokens: 90_000, context_tokens: 41_000, duration_ms: 70_000 },
    }),
  ];
  const rows = agentsOf(jobRows(source(msgs, { turnRuns: false, checks: [check()] })));
  // the shell and the check are no agents; the finished first agent and the lead come by what ended last
  assert.deepEqual(
    rows.map((r) => [r.kind, r.name, r.status]),
    [
      ["flow", "tech-lead", "running"],
      ["lead", "software-engineer", "done"],
      ["agent", "review", "done"],
    ],
  );
  const lead = rows[1];
  assert.deepEqual(agentCells(lead, 200), {
    status: "done",
    name: "software-engineer",
    kind: "lead",
    doing: "export the report",
    tools: "2", // the Agent call and the shell
    requests: "",
    tokens: "90.0K",
    context: "41.0K",
    time: "1m10s",
  });
  assert.deepEqual(agentCells(rows[2], 200), {
    status: "done",
    name: "review",
    kind: "agent",
    doing: "Do review",
    tools: "14",
    requests: "9",
    tokens: "32.1K",
    context: "12.4K",
    time: "50.0s",
  });
  // what the running feature agent is doing
  assert.equal(agentCells(rows[0], 120).doing, "Bash: npm test");
});

test("test_the_header_counts_what_runs_and_what_ended_and_the_panel_keeps_eight_rows", () => {
  const row = (status: JobRow["status"], i = 0): JobRow => ({
    key: `k${i}`,
    kind: "agent",
    name: `a${i}`,
    label: "",
    status,
  });
  assert.equal(summary([row("running"), row("running"), row("done")]), "2 running - 1 done");
  assert.equal(summary([row("failed"), row("stopped")]), "1 failed - 1 stopped");
  assert.equal(summary([]), "");
  const nine = Array.from({ length: 9 }, (_, i) => row("running", i));
  const { shown, more } = cap(nine);
  assert.deepEqual([shown.length, more], [8, 1]);
  assert.deepEqual(cap(nine.slice(0, 8)).more, 0);
  assert.deepEqual(names(order([row("done", 1), row("running", 2)])), ["a2", "a1"]);
});

test("test_a_check_row_says_how_it_ended", () => {
  const rows = jobRows(
    source([], {
      checks: [
        check({ status: "done", ended: 200 }),
        check({ job: "lint", label: "lint", status: "failed", started: 150, ended: 160 }),
        check({ job: "e2e", label: "e2e", status: "cancelled", started: 150, ended: 155 }),
      ],
    }),
  );
  assert.deepEqual(
    jobs(rows, 210).map((r) => rowText(r, 210)),
    [
      { head: "tests done", time: "1m28s" },
      { head: "lint failed", time: "10.0s" },
      { head: "e2e stopped", time: "5.0s" },
    ],
  );
});

test("test_live_job_messages_replace_each_other_and_the_server_list_seeds_them", () => {
  const first = applyJob({}, check(), 120);
  const second = applyJob(first, check({ status: "done", ended: 150 }), 150);
  assert.deepEqual(
    Object.values(second).map((j) => j.status),
    ["done"],
  );
  // one that ended long ago falls away when the next arrives
  const later = applyJob(second, check({ channel: "g", job: "x" }), 150 + 301);
  assert.deepEqual(Object.keys(later), ["g/x"]);
  // load: the stream spoke first, its word stays; reconnect: the server's list is the truth
  const live = { "f1/tests": check({ status: "done", ended: 150 }) };
  const list = [check(), check({ job: "lint", label: "lint" })];
  assert.equal(seedJobs(live, list, false)["f1/tests"].status, "done");
  assert.deepEqual(Object.keys(seedJobs(live, list, false)).sort(), ["f1/lint", "f1/tests"]);
  assert.equal(seedJobs(live, list, true)["f1/tests"].status, "running");
  assert.deepEqual(Object.keys(seedJobs(live, [], true)), []);
});
