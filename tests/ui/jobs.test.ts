import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, FeatureSummary, JobMsg } from "../../src/core/wire.ts";
import { readTranscriptView } from "../../ui/src/feed.ts";
import {
  actsOn,
  agentCells,
  agentsOf,
  applyJob,
  capRows,
  elapsed,
  type JobRow,
  type JobSource,
  jobRows,
  order,
  panelJobs,
  replaceJobs,
  rowText,
  seedJobs,
  stepText,
  summary,
} from "../../ui/src/job_rows.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

const CHAT = "web:c1";
const trace = (kind: TraceMessage["kind"], extra: Record<string, unknown> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: CHAT,
    role: "software-engineer",
    kind,
    text: "",
    ...extra,
  }) as TraceMessage;
const feature = (over: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id: "f1",
  title: "Export",
  state: "executing",
  stopReason: "",
  waiting: null,
  chat: CHAT,
  costUsd: 0,
  fixRound: 0,
  model: "",
  effort: "",
  urgent: false,
  tasks: [],
  sessions: {},
  branch: null,
  mergeRequest: null,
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
const source = (messages: ChannelMessage[], over: Partial<JobSource> = {}): JobSource => {
  const features = over.features ?? [feature()];
  return {
    view: readTranscriptView(messages, features, CHAT),
    features,
    checks: [],
    chat: CHAT,
    turnRuns: true,
    ...over,
  };
};
const names = (rows: readonly JobRow[]): string[] => rows.map((r) => r.name);

const human = (extra: Record<string, unknown> = {}): ChannelMessage => ({
  type: "human",
  channel: CHAT,
  text: "export the report",
  id: 1,
  at: 90,
  ...extra,
});
const agent = (call: string, type: string, id: number, at: number, extra = {}): TraceMessage =>
  trace("tool_use", {
    tool: "Agent",
    call,
    id,
    at,
    text: `${type}: x`,
    input: { subagent_type: type, description: `Do ${type}` },
    ...extra,
  });
const turn = (): ChannelMessage[] => [
  human(),
  agent("r", "review", 10, 100),
  trace("tool_use", {
    tool: "Read",
    text: "web/src/export.ts\nmore",
    parent: "r",
    id: 11,
    at: 117,
  }),
  trace("task", { call: "r", text: "reading", input: { status: "running", toolUses: 14 } }),
  trace("tool_use", {
    tool: "Bash",
    call: "b",
    id: 20,
    at: 105,
    text: "npm run dev",
    input: { command: "npm run dev", description: "dev server" },
  }),
  trace("tool_result", { call: "b", id: 21, input: { backgroundId: "b1" } }),
  trace("task", { call: "b", input: { status: "running", taskType: "local_bash" } }),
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

test("test_the_panel_lists_subagents_shells_runs_and_checks_and_names_a_shell_only_by_a_task_line_no_agent_owns", () => {
  function aTaskLineThatSaysItIsNoShellIsNotListedAsOne(): void {
    const messages = [
      trace("tool_use", { tool: "Foo", call: "x", id: 1, at: 100, text: "x" }),
      trace("task", { call: "x", input: { status: "running", taskType: "local_agent" } }),
    ];
    const rows = jobRows(source(messages));
    assert.deepEqual(
      rows.filter((r) => r.kind === "bash"),
      [],
    );
  }
  aTaskLineThatSaysItIsNoShellIsNotListedAsOne();
  function thePanelListsTheSubagentsTheShellsTheFeatureRunsAndTheChecksOfTheChat(): void {
    const meter = { label: "tests passed", done: 312, total: null };
    const checks = [
      check({ view: { glance: "tests passed 312", meter } }),
      check({ channel: "other", job: "x", label: "someone else" }),
      check({ channel: CHAT, job: "lint", label: "lint", started: 113 }),
    ];
    const rows = panelJobs(jobRows(source(turn(), { checks })), 120);
    assert.deepEqual(
      rows.map((r) => [r.kind, r.name, r.status]),
      [
        ["agent", "review", "running"],
        ["bash", "dev server", "running"],
        ["flow", "tech-lead", "running"],
        ["check", "tests", "running"],
        ["check", "lint", "running"],
      ],
      "another chat's check is not listed; the chat's own is",
    );
    const [agentRow, shell, flow, tests] = rows;
    assert.deepEqual(rowText(agentRow, 120), {
      head: "[agent] review: Do review - 14 tools",
      time: "0:20",
    });
    assert.equal(stepText(agentRow.tool, 120), "Read: web/src/export.ts - 3.0s");
    assert.deepEqual(rowText(shell, 120), { head: "[bash] dev server", time: "0:15" });
    assert.deepEqual(rowText(flow, 120), {
      head: "[flow] tech-lead: Export - 1 tool",
      time: "0:10",
    });
    assert.equal(flow.row, 40);
    assert.deepEqual(rowText(tests, 120), {
      head: "[check] tests - tests passed 312",
      time: "0:08",
    });
    assert.equal(tests.view?.meter?.done, 312);
    assert.deepEqual(
      [agentRow.row, shell.row, tests.row],
      [10, 20, undefined],
      "a click goes to the card",
    );
  }
  thePanelListsTheSubagentsTheShellsTheFeatureRunsAndTheChecksOfTheChat();
  function aShellInTheBackgroundIsATaskLineThatNoAgentCallOwns(): void {
    const messages = [
      ...turn(),
      trace("tool_use", { tool: "Agent", call: "n", parent: "r", id: 12, at: 102, input: {} }),
      trace("task", { call: "n", input: { status: "running" } }),
    ];
    const rows = jobRows(source(messages));
    assert.deepEqual(
      rows.filter((r) => r.kind === "bash").map((r) => r.key),
      ["b"],
      "a subagent's own subagent has a task line but is no shell",
    );
    const ended = [
      ...messages,
      trace("task", { call: "b", at: 130, input: { status: "completed" } }),
    ];
    const shellRow = jobRows(source(ended)).find((r) => r.kind === "bash");
    assert.deepEqual(
      [shellRow?.status, shellRow?.started, shellRow?.ended],
      ["done", 105, 130],
      "it ends with its own word, the notification's status",
    );
    assert.equal(rowText(shellRow as JobRow, 140).head, "dev server done");
    assert.equal(rowText(shellRow as JobRow, 140).time, "25.0s");
  }
  aShellInTheBackgroundIsATaskLineThatNoAgentCallOwns();
});

test("test_a_job_stays_a_minute_after_its_end_a_stop_cuts_subagents_short_and_a_feature_run_ends_with_its_result", () => {
  function aJobThatIsOverStaysAMinuteAndTheOnesThatRunComeFirst(): void {
    const messages: ChannelMessage[] = [
      human(),
      agent("d", "done-early", 10, 100, {}),
      trace("tool_result", { call: "d", id: 11, at: 140, input: { durationMs: 40_000 } }),
      agent("e", "done-late", 20, 101),
      trace("tool_result", { call: "e", id: 21, at: 186, input: {} }),
      agent("s", "stopped", 30, 102),
      trace("task", { call: "s", at: 150, input: { status: "killed" } }),
      agent("w", "working", 40, 103),
    ];
    const rows = jobRows(source(messages, { checks: [check({ status: "failed", ended: 170 })] }));
    assert.deepEqual(
      panelJobs(rows, 190).map((r) => [r.name, r.status]),
      [
        ["working", "running"],
        ["done-late", "done"],
        ["tests", "failed"],
        ["stopped", "stopped"],
        ["done-early", "done"],
      ],
      "the flow run of f1 has no line here: only the chat's own jobs",
    );
    assert.deepEqual(
      names(panelJobs(rows, 201)),
      ["working", "done-late", "tests", "stopped"],
      "60 s after its end a job leaves the panel; one that runs never does",
    );
    assert.deepEqual(names(panelJobs(rows, 246)), ["working", "done-late"]);
    assert.deepEqual(names(panelJobs(rows, 247)), ["working"]);
    const late = rows.find((r) => r.name === "done-late") as JobRow;
    assert.deepEqual(
      rowText(late, 190),
      { head: "done-late done", time: "1m25s" },
      "the times it reads",
    );
    const killed = rows.find((r) => r.name === "stopped") as JobRow;
    assert.equal(rowText(killed, 190).head, "stopped stopped");
  }
  aJobThatIsOverStaysAMinuteAndTheOnesThatRunComeFirst();
  function aSubagentThatAStopCutShortIsNotRunning(): void {
    const messages = turn();
    const stopped = jobRows(source(messages, { turnRuns: false }));
    const reviewRow = stopped.find((reviewRow) => reviewRow.name === "review") as JobRow;
    assert.equal(reviewRow.status, "stopped");
    assert.deepEqual(
      names(panelJobs(stopped, 120)),
      ["tech-lead"],
      "a feature's run still goes on",
    );
    assert.ok(
      agentsOf(stopped).some((a) => a.name === "review"),
      "the Agents table keeps it",
    );
    for (const [told, running] of [
      [false, false],
      [true, true],
    ] as const) {
      const more = [...messages, human({ id: 50, at: 119, told, text: "go on" })];
      const row = jobRows(source(more)).find((x) => x.name === "review");
      assert.equal(
        row?.status === "running",
        running,
        "a line the human typed after them starts another turn; a steered one does not",
      );
    }
  }
  aSubagentThatAStopCutShortIsNotRunning();
  function aFeatureRunIsRunningWhileItsFeatureWorksAndDoneWithItsResult(): void {
    const messages = turn();
    for (const changed of [
      feature({ waiting: { gate: "spec", taskId: null } }),
      feature({ state: "deployed" }),
    ]) {
      assert.ok(!jobRows(source(messages, { features: [changed] })).some((r) => r.kind === "flow"));
    }
    const ended = [
      ...messages,
      trace("result", {
        channel: "f1",
        role: "tech-lead",
        id: 42,
        at: 196,
        input: { tokens: 5000, contextTokens: 8000 },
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
        input: { isError: true },
      }),
    );
    assert.equal(jobRows(source(failed)).find((r) => r.kind === "flow")?.status, "failed");
  }
  aFeatureRunIsRunningWhileItsFeatureWorksAndDoneWithItsResult();
});

test("test_a_run_that_ended_shows_the_time_it_says_it_worked_not_the_whole_seconds_between_its_lines", () => {
  const ran = (durationMs?: number): JobRow | undefined =>
    jobRows(
      source([
        human(),
        trace("result", {
          channel: "f1",
          role: "tech-lead",
          id: 40,
          at: 130,
          input: { durationMs: durationMs },
        }),
      ]),
    ).find((r) => r.kind === "flow");
  assert.equal(
    agentCells(ran(3160) as JobRow, 200).time,
    "3.2s",
    "a planner that called no tool: its first line is its last",
  );
  assert.equal(ran(3160)?.ended, 130, "the order of the table stays the stream's");
  assert.equal(agentCells(ran() as JobRow, 200).time, "0ms", "an old line without it");
});

test("test_the_agents_table_the_header_counts_and_a_check_row_say_how_things_went", () => {
  function theAgentsTableListsTheLeadTheSubagentsAndTheFeatureAgents(): void {
    const messages = [
      ...turn(),
      trace("tool_result", {
        call: "r",
        id: 13,
        at: 150,
        input: {
          toolUses: 14,
          totalTokens: 32_100,
          requests: 9,
          contextTokens: 12_400,
          durationMs: 50_000,
        },
      }),
      trace("result", {
        id: 60,
        at: 160,
        input: { tokens: 90_000, contextTokens: 41_000, durationMs: 70_000 },
      }),
    ];
    const rows = agentsOf(jobRows(source(messages, { turnRuns: false, checks: [check()] })));
    assert.deepEqual(
      rows.map((r) => [r.kind, r.name, r.status]),
      [
        ["flow", "tech-lead", "running"],
        ["lead", "software-engineer", "done"],
        ["agent", "review", "done"],
      ],
      "the shell and the check are no agents; the finished first agent and the lead come by what ended last",
    );
    const lead = rows[1];
    assert.deepEqual(
      agentCells(lead, 200),
      {
        status: "done",
        name: "software-engineer",
        kind: "lead",
        doing: "export the report",
        tools: "2",
        requests: "",
        tokens: "90k",
        context: "41k",
        time: "1m10s",
      },
      "the lead's tools are the Agent call and the shell",
    );
    assert.deepEqual(agentCells(rows[2], 200), {
      status: "done",
      name: "review",
      kind: "agent",
      doing: "Do review",
      tools: "14",
      requests: "9",
      tokens: "32k",
      context: "12k",
      time: "50.0s",
    });
    assert.equal(
      agentCells(rows[0], 120).doing,
      "Bash: npm test",
      "what the running feature agent is doing",
    );
  }
  theAgentsTableListsTheLeadTheSubagentsAndTheFeatureAgents();
  function theHeaderCountsWhatRunsAndWhatEndedAndThePanelKeepsEightRows(): void {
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
    const { shown, more } = capRows(nine);
    assert.deepEqual([shown.length, more], [8, 1]);
    assert.deepEqual(capRows(nine.slice(0, 8)).more, 0);
    assert.deepEqual(names(order([row("done", 1), row("running", 2)])), ["a2", "a1"]);
  }
  theHeaderCountsWhatRunsAndWhatEndedAndThePanelKeepsEightRows();
  function aCheckRowSaysHowItEnded(): void {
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
      panelJobs(rows, 210).map((r) => rowText(r, 210)),
      [
        { head: "tests done", time: "1m28s" },
        { head: "lint failed", time: "10.0s" },
        { head: "e2e stopped", time: "5.0s" },
      ],
    );
  }
  aCheckRowSaysHowItEnded();
  const madeRow = (over: Partial<JobRow>): JobRow => ({
    key: "k",
    kind: "agent",
    name: "review",
    label: "",
    status: "running",
    ...over,
  });
  const TEXTS: [string, JobRow, number, { head: string; time: string }][] = [
    ["no start: no time", madeRow({}), 100, { head: "[agent] review", time: "" }],
    [
      "one tool",
      madeRow({ started: 90, stats: { tools: 1 }, label: "Do it" }),
      100,
      { head: "[agent] review: Do it - 1 tool", time: "0:10" },
    ],
    [
      "no tool yet",
      madeRow({ started: 90, stats: { tools: 0 } }),
      100,
      { head: "[agent] review - 0 tools", time: "0:10" },
    ],
    [
      "a shell counts no tools, a check adds its glance",
      madeRow({ kind: "check", started: 90, stats: { tools: 4 }, view: { glance: "12 passed" } }),
      100,
      { head: "[check] review - 12 passed", time: "0:10" },
    ],
    [
      "a glance on an agent follows its name",
      madeRow({ started: 99, view: { glance: "3 files" } }),
      100,
      { head: "[agent] review - 3 files", time: "0:01" },
    ],
    [
      "a clock never runs backwards",
      madeRow({ started: 120 }),
      100,
      { head: "[agent] review", time: "0:00" },
    ],
    [
      "over with no end: no time",
      madeRow({ status: "done", started: 90 }),
      100,
      { head: "review done", time: "" },
    ],
    [
      "over before it began is zero",
      madeRow({ status: "failed", started: 90, ended: 80 }),
      100,
      { head: "review failed", time: "0ms" },
    ],
    [
      "Vietnamese name and label",
      madeRow({ name: "kiểm-tra", label: "Sửa lỗi", started: 99 }),
      100,
      { head: "[agent] kiểm-tra: Sửa lỗi", time: "0:01" },
    ],
  ];
  for (const [name, jobRow, now, want] of TEXTS) assert.deepEqual(rowText(jobRow, now), want, name);
  assert.equal(elapsed(madeRow({ status: "done", started: 0, ended: 3600 }), 0), "60m00s");
  const STEPS: [string, ReturnType<typeof stepText>][] = [
    [stepText(undefined), ""],
    [stepText({ name: "", target: "" }), ""],
    [stepText({ name: "Read", target: "" }), "Read"],
    [stepText({ name: "", target: "a.ts" }), "a.ts"],
    [
      stepText({ name: "Read", target: "D:/repo/web/a.ts" }, undefined, "D:/repo"),
      "Read: web/a.ts",
    ],
    [stepText({ name: "Read", target: "a.ts", at: 100 }, 99), "Read: a.ts - 0ms"],
    [stepText({ name: "Read", target: "a.ts", at: 100 }), "Read: a.ts"],
  ];
  for (const [got, want] of STEPS) assert.equal(got, want);
  assert.deepEqual(
    agentCells(madeRow({ status: "running", tool: { name: "Grep", target: "x" }, label: "L" }), 5),
    {
      status: "running",
      name: "review",
      kind: "agent",
      doing: "Grep: x",
      tools: "",
      requests: "",
      tokens: "",
      context: "",
      time: "",
    },
    "the cells of a row with nothing counted are empty, a running one says what it does, a lead is a lead",
  );
  assert.equal(agentCells(madeRow({ status: "running", label: "L" }), 5).doing, "L");
  assert.equal(
    agentCells(madeRow({ status: "done", tool: { name: "Grep", target: "x" }, label: "L" }), 5)
      .doing,
    "L",
  );
  assert.deepEqual(
    [
      agentCells(
        madeRow({ kind: "lead", stats: { tools: 0, requests: 0, tokens: 0, context: 0 } }),
        5,
      ),
    ].map((c) => [c.kind, c.tools, c.requests, c.tokens, c.context]),
    [["lead", "0", "0", "0", "0"]],
  );
  const ORDER = [
    madeRow({ key: "a", status: "done", ended: 10 }),
    madeRow({ key: "b", status: "running", started: 50 }),
    madeRow({ key: "c", status: "running", started: 20 }),
    madeRow({ key: "d", status: "failed", started: 90, ended: 95 }),
    madeRow({ key: "e", status: "stopped" }),
  ];
  assert.deepEqual(
    order(ORDER).map((r) => r.key),
    ["c", "b", "d", "a", "e"],
    "order: the longest running first, the latest end first, a row with no times last among its kind",
  );
  assert.deepEqual(order([]), []);
  assert.deepEqual(
    summary([
      madeRow({ status: "running" }),
      madeRow({ status: "done" }),
      madeRow({ status: "failed" }),
      madeRow({ status: "stopped" }),
    ]),
    "1 running - 1 done - 1 failed - 1 stopped",
  );
  assert.deepEqual(capRows([], 3), { shown: [], more: 0 });
  assert.deepEqual(capRows(ORDER, 0), { shown: [], more: 5 });
  assert.deepEqual(
    actsOn(madeRow({ kind: "flow", status: "done", act: { channel: "f", id: "x" } })),
    [],
    "what a row takes: a finished feature run and a lead take nothing",
  );
  assert.deepEqual(actsOn(madeRow({ kind: "lead", act: { channel: "f", id: "x" } })), []);
  assert.deepEqual(actsOn(madeRow({ status: "failed", act: { channel: "c", id: "t" } })), [
    "revive",
  ]);
});

test("test_live_job_messages_replace_each_other_and_the_server_list_seeds_them", () => {
  const first = applyJob({}, check(), 120);
  const second = applyJob(first, check({ status: "done", ended: 150 }), 150);
  assert.deepEqual(
    Object.values(second).map((j) => j.status),
    ["done"],
  );
  const later = applyJob(second, check({ channel: "g", job: "x" }), 150 + 301);
  assert.deepEqual(
    Object.keys(later),
    ["g/x"],
    "one that ended long ago falls away when the next arrives",
  );
  const live = { "f1/tests": check({ status: "done", ended: 150 }) };
  const list = [check(), check({ job: "lint", label: "lint" })];
  assert.equal(
    seedJobs(live, list)["f1/tests"].status,
    "done",
    "load: the stream spoke first, its word stays; reconnect: the server's list is the truth",
  );
  assert.deepEqual(Object.keys(seedJobs(live, list)).sort(), ["f1/lint", "f1/tests"]);
  assert.equal(replaceJobs(list)["f1/tests"].status, "running");
  assert.deepEqual(Object.keys(replaceJobs([])), []);
});
