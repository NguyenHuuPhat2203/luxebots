import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, FeatureSummary } from "../../src/core/wire.ts";
import { chatView } from "../../web/src/feed.ts";
import { actsOn, type JobRow, type JobSource, jobRows } from "../../web/src/jobrows.ts";
import type { Trace } from "../../web/src/types.ts";

const CHAT = "web:c1";
const trace = (kind: Trace["kind"], extra: Record<string, unknown> = {}): Trace =>
  ({ type: "trace", channel: CHAT, role: "software-engineer", kind, text: "", ...extra }) as Trace;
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
const human: ChannelMsg = { type: "human", channel: CHAT, text: "go", id: 1, at: 90 };
const agent = (call: string, id: number) =>
  trace("tool_use", {
    tool: "Agent",
    call,
    id,
    at: 100,
    text: "review: x",
    input: { subagent_type: "review", description: "Review the export" },
  });
const row = (rows: JobRow[], kind: string) => rows.find((r) => r.kind === kind) as JobRow;

test("test_a_subagent_row_names_its_task_and_takes_stop_and_steer_while_it_runs_and_revive_after", () => {
  const msgs = [
    human,
    agent("r", 10),
    trace("task", { call: "r", text: "reading", input: { status: "running", task_id: "t1" } }),
  ];
  const running = row(jobRows(source(msgs)), "agent");
  assert.deepEqual(running.act, { channel: CHAT, id: "t1" });
  assert.deepEqual(actsOn(running), ["steer", "stop"]);

  // the turn is over: a Stop or the end of the turn cut it short, so it can be revived
  const cut = row(jobRows(source(msgs, { turnRuns: false })), "agent");
  assert.deepEqual(actsOn(cut), ["revive"]);
  const done = [
    ...msgs,
    trace("task", { call: "r", input: { status: "completed", task_id: "t1" } }),
  ];
  assert.deepEqual(actsOn(row(jobRows(source(done)), "agent")), ["revive"]);

  // no task line yet: nothing to name, so no buttons
  const early = row(jobRows(source([human, agent("r", 10)])), "agent");
  assert.equal(early.act, undefined);
  assert.deepEqual(actsOn(early), []);
});

test("test_a_feature_runs_task_is_a_run_of_its_own_and_takes_stop_only_while_it_works", () => {
  const line = (role: string, task: string | undefined, id: number) =>
    trace("text", { channel: "f1", role, task, id, at: 110 + id });
  const msgs = [
    human,
    line("software-engineer", "api", 40),
    line("ai-engineer", "model", 41),
    line("software-engineer", "api", 42),
  ];
  const flows = jobRows(source(msgs)).filter((r) => r.kind === "flow");
  assert.deepEqual(
    flows.map((r) => r.act),
    [
      { channel: "f1", id: "api" },
      { channel: "f1", id: "model" },
    ],
  ); // two parallel coders are two rows, not one card
  assert.ok(flows.every((r) => actsOn(r).join() === "stop"));

  // a run that is no plan task is named by its role
  const lone = row(jobRows(source([human, line("tech-lead", undefined, 50)])), "flow");
  assert.deepEqual(lone.act, { channel: "f1", id: "tech-lead" });

  // its feature halted: nothing runs, nothing to stop
  const halted = jobRows(source(msgs, { features: [feature({ state: "halted" })] }));
  assert.deepEqual(
    halted.filter((r) => r.kind === "flow"),
    [],
  );
});

test("test_a_shell_and_a_check_take_no_act", () => {
  const msgs = [
    human,
    trace("tool_use", {
      tool: "Bash",
      call: "b",
      id: 20,
      at: 105,
      text: "npm run dev",
      input: { command: "npm run dev" },
    }),
    trace("task", {
      call: "b",
      input: { status: "running", task_type: "local_bash", task_id: "sh1" },
    }),
  ];
  const rows = jobRows(source(msgs));
  assert.ok(rows.length > 0);
  for (const r of rows.filter((r) => r.kind === "bash" || r.kind === "lead")) {
    assert.deepEqual(actsOn(r), []);
  }
});
