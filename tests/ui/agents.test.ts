import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, FeatureSummary, JobMsg } from "../../src/core/wire.ts";
import { readTranscriptView } from "../../ui/src/feed.ts";
import { actsOn, type JobRow, type JobSource, jobRows } from "../../ui/src/job_rows.ts";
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
const source = (msgs: ChannelMessage[], over: Partial<JobSource> = {}): JobSource => {
  const features = over.features ?? [feature()];
  return {
    view: readTranscriptView(msgs, features, CHAT),
    features,
    checks: [],
    chat: CHAT,
    turnRuns: true,
    ...over,
  };
};
const human: ChannelMessage = { type: "human", channel: CHAT, text: "go", id: 1, at: 90 };
const agent = (call: string, id: number): TraceMessage =>
  trace("tool_use", {
    tool: "Agent",
    call,
    id,
    at: 100,
    text: "review: x",
    input: { subagent_type: "review", description: "Review the export" },
  });
const check = (): JobMsg => ({
  type: "job",
  channel: "f1",
  job: "tests",
  kind: "check",
  label: "tests",
  status: "running",
  started: 112,
});
const row = (rows: JobRow[], kind: string): JobRow => rows.find((r) => r.kind === kind) as JobRow;

test("test_a_subagent_a_feature_run_and_a_shell_take_the_acts_they_can_and_a_check_none", () => {
  {
    const msgs = [
      human,
      agent("r", 10),
      trace("task", { call: "r", text: "reading", input: { status: "running", taskId: "t1" } }),
    ];
    const running = row(jobRows(source(msgs)), "agent");
    assert.deepEqual(running.act, { channel: CHAT, id: "t1" });
    assert.deepEqual(actsOn(running), ["steer", "stop"]);

    const cut = row(jobRows(source(msgs, { turnRuns: false })), "agent");
    assert.deepEqual(actsOn(cut), ["revive"]);
    const done = [
      ...msgs,
      trace("task", { call: "r", input: { status: "completed", taskId: "t1" } }),
    ];
    assert.deepEqual(actsOn(row(jobRows(source(done)), "agent")), ["revive"]);

    const early = row(jobRows(source([human, agent("r", 10)])), "agent");
    assert.equal(early.act, undefined);
    assert.deepEqual(actsOn(early), []);
  }
  {
    const line = (role: string, task: string | undefined, id: number): TraceMessage =>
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
    );
    assert.ok(flows.every((r) => actsOn(r).join() === "stop"));

    const lone = row(jobRows(source([human, line("tech-lead", undefined, 50)])), "flow");
    assert.deepEqual(lone.act, { channel: "f1", id: "tech-lead" });

    const halted = jobRows(source(msgs, { features: [feature({ state: "halted" })] }));
    assert.deepEqual(
      halted.filter((r) => r.kind === "flow"),
      [],
    );
  }
  {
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
        input: { status: "running", taskType: "local_bash", taskId: "sh1" },
      }),
      trace("tool_use", { tool: "Read", call: "rd", id: 22, at: 106, text: "a.ts" }),
      trace("tool_use", { tool: "Agent", id: 23, at: 107, text: "x", input: {} }),
    ];
    const rows = jobRows(source(msgs, { checks: [check()] }));
    assert.ok(rows.length > 0);
    assert.ok(rows.some((r) => r.kind === "check"));
    assert.deepEqual(
      rows.filter((r) => r.kind === "agent"),
      [],
    );
    for (const still of rows.filter(
      (r) => r.kind === "bash" || r.kind === "check" || r.kind === "lead",
    )) {
      assert.deepEqual(actsOn(still), [], still.kind);
    }
  }
});
