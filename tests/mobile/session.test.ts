import assert from "node:assert/strict";
import { test } from "node:test";
import type { Machine } from "../../mobile/src/machines.ts";
import {
  applyStreamMessage,
  createSessionState,
  nextBackoffMs,
  ProjectSession,
  type ScheduleFn,
  type SessionState,
} from "../../mobile/src/session.ts";
import {
  FakeMachineTransport,
  type MachineTransport,
  type StreamHandlers,
} from "../../mobile/src/transport.ts";
import type {
  ChangeBody,
  ChangeDiffBody,
  ChannelMsg,
  Chat,
  FeatureSummary,
  JobMsg,
  QueuedMsg,
  QueueView,
  SettingsStatus,
  SlipMsg,
  StatusBody,
  StopBody,
} from "../../src/core/wire.ts";
import { chatView } from "../../ui/src/feed.ts";
import { slipId } from "../../ui/src/slips.ts";

const REPO = "C:\\Users\\Nguyễn\\My Project";

function makeMachine(id = "m1"): Machine {
  return {
    id,
    name: "Work PC",
    url: "https://work-pc.tailnet.ts.net",
    added_at: 1_700_000_000,
    device_id: null,
    sas: null,
  };
}

function makeStatus(repo = REPO): StatusBody {
  return {
    logged_in: true,
    rate_limit: null,
    repo,
    repos: [repo],
    user: "",
    app: true,
    admin: true,
    routines: true,
    preview: null,
    setup: null,
    updates: false,
    email: "",
    flows: true,
    copies: true,
    host: "work-pc",
  };
}

function makeSettings(): SettingsStatus {
  return {
    roles: [],
    models: ["claude-sonnet-5-5", "claude-opus-5-5"],
    readers: [],
    efforts: ["low", "medium", "high"],
    cache: null,
    flows: true,
    approval: "exec",
    watchdog: null,
    cost: null,
    daily: null,
    spent_today: 0,
    parallel: null,
    remote: { on: true, origins: ["https://mobile.example.com"] },
  };
}

function makeFeature(overrides: Partial<FeatureSummary> = {}): FeatureSummary {
  return {
    id: "f1",
    title: "Add OAuth refresh",
    state: "executing",
    halted: "",
    waiting: null,
    chat: "web:1",
    cost_usd: 0.25,
    fix_round: 0,
    model: "claude-sonnet-5-5",
    effort: "medium",
    urgent: false,
    tasks: [],
    sessions: {},
    branch: "feat/f1",
    pr: null,
    ...overrides,
  };
}

function makeChat(id: string, overrides: Partial<Chat> = {}): Chat {
  return {
    id,
    title: `Task ${id}`,
    updated: 1_700_000_100,
    cost_usd: 0.1,
    source: "web",
    running: false,
    ...overrides,
  };
}

function makeChange(id: number, file = "src/auth.ts"): NonNullable<ChangeBody["change"]> {
  return {
    id,
    waiting: false,
    files: [{ file, removed: 2, added: 8, endings: 0, edited: false }],
    checks: [{ name: "test", ok: true }],
    held: [],
    hints: [],
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !(value instanceof Set) && !(value instanceof Map)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

class FakeScheduler {
  readonly delays: number[] = [];
  private readonly timers: { fn: () => void; cancelled: boolean }[] = [];

  readonly schedule: ScheduleFn = (fn, ms) => {
    this.delays.push(ms);
    const entry = { fn, cancelled: false };
    this.timers.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };

  pendingCount(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }

  runNext(): boolean {
    const idx = this.timers.findIndex((t) => !t.cancelled);
    if (idx < 0) return false;
    const [entry] = this.timers.splice(idx, 1);
    entry.fn();
    return true;
  }
}

function registerBaseRoutes(
  transport: FakeMachineTransport,
  overrides: {
    status?: () => StatusBody;
    settings?: () => SettingsStatus;
    chats?: () => Chat[];
    slips?: () => SlipMsg[];
    features?: () => FeatureSummary[];
    queues?: () => Record<string, QueueView>;
    jobs?: () => JobMsg[];
  } = {},
): void {
  transport
    .onRequest("GET", "/api/status", () => ({
      ok: true,
      body: overrides.status ? overrides.status() : makeStatus(),
    }))
    .onRequest("GET", "/api/settings", () => ({
      ok: true,
      body: overrides.settings ? overrides.settings() : makeSettings(),
    }))
    .onRequest("GET", "/api/chats", () => ({
      ok: true,
      body: overrides.chats ? overrides.chats() : [makeChat("web:1"), makeChat("web:2")],
    }))
    .onRequest("GET", "/api/slips", () => ({
      ok: true,
      body: { slips: overrides.slips ? overrides.slips() : [] },
    }))
    .onRequest("GET", "/api/features", () => ({
      ok: true,
      body: overrides.features ? overrides.features() : [],
    }))
    .onRequest("GET", "/api/queues", () => ({
      ok: true,
      body: overrides.queues ? overrides.queues() : {},
    }))
    .onRequest("GET", "/api/jobs", () => ({
      ok: true,
      body: { jobs: overrides.jobs ? overrides.jobs() : [] },
    }));
}

test("test_applyStreamMessage_handles_every_channel_msg_kind_without_mutating_prior_state", () => {
  const base: SessionState = deepFreeze({
    ...createSessionState("m1", REPO),
    status: makeStatus(),
    chats: [makeChat("web:1"), makeChat("web:2")],
    features: [makeFeature({ id: "f1", chat: "web:1", state: "planning", cost_usd: 0.1 })],
    activeChat: "web:1",
    change: makeChange(1),
  });

  // 1. human (unsteered client line marks read and appends to active log)
  const rHuman = applyStreamMessage(base, {
    type: "human",
    channel: "web:1",
    text: "Fix token refresh",
    client: "c-alone",
    id: 1,
  });
  assert.equal(base.log.length, 0);
  assert.equal(rHuman.state.log.length, 1);
  assert.equal(rHuman.state.log[0]?.type, "human");
  assert.equal(rHuman.state.marks["c-alone"], "read");

  // human in inactive chat does not pollute active log
  const rOtherHuman = applyStreamMessage(deepFreeze(rHuman.state), {
    type: "human",
    channel: "web:2",
    text: "Other chat",
    id: 2,
  });
  assert.equal(rOtherHuman.state.log.length, 1);

  // 2. trace: delta start + delta append (immutable, merges into live line)
  const rDeltaStart = applyStreamMessage(deepFreeze(rHuman.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "Hello ",
    input: { start: true },
  });
  const sBeforeAppend = deepFreeze(rDeltaStart.state);
  const rDeltaAppend = applyStreamMessage(sBeforeAppend, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "world",
  });
  assert.equal(sBeforeAppend.log[1]?.type === "trace" && sBeforeAppend.log[1].text, "Hello ");
  assert.equal(rDeltaAppend.state.log.length, 2);
  assert.equal(
    rDeltaAppend.state.log[1]?.type === "trace" && rDeltaAppend.state.log[1].text,
    "Hello world",
  );

  // 3. trace: text replaces the live delta line
  const rText = applyStreamMessage(deepFreeze(rDeltaAppend.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "text",
    text: "Hello world!",
    id: 3,
  });
  assert.equal(rText.state.log.length, 2);
  assert.equal(rText.state.log[1]?.type === "trace" && rText.state.log[1].kind, "text");
  assert.equal(rText.state.log[1]?.type === "trace" && rText.state.log[1].text, "Hello world!");

  // 4. trace: tool_use, tool_result, task, diff, result, rate_limit
  const rToolUse = applyStreamMessage(deepFreeze(rText.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "tool_use",
    tool: "Read",
    call: "call-1",
    text: "src/auth.ts",
    id: 4,
  });
  const rToolResult = applyStreamMessage(deepFreeze(rToolUse.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "tool_result",
    tool: "Read",
    call: "call-1",
    text: "ok",
    id: 5,
  });
  const rTask1 = applyStreamMessage(deepFreeze(rToolResult.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "task",
    call: "agent-1",
    text: "Reviewing",
    input: { status: "running", task_id: "t1" },
  });
  const rTask2 = applyStreamMessage(deepFreeze(rTask1.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "task",
    call: "agent-1",
    text: "Done reviewing",
    input: { status: "completed", task_id: "t1" },
  });
  assert.equal(rTask2.state.log.length, rTask1.state.log.length);

  const rDiff = applyStreamMessage(deepFreeze(rTask2.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "diff",
    text: "+line",
    input: { file: "src/auth.ts", add: 1, del: 0 },
    id: 6,
  });
  assert.equal(rDiff.refreshChange, true);

  const rResult = applyStreamMessage(deepFreeze(rDiff.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "result",
    text: "",
    input: { cost_usd: 0.05, tokens: 1200 },
    id: 7,
  });
  assert.equal(rResult.refreshChange, true);

  const logLenBeforeRate = rResult.state.log.length;
  const rRate = applyStreamMessage(deepFreeze(rResult.state), {
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind: "rate_limit",
    text: "",
    input: { status: "allowed_warning", utilization: 0.85 },
  });
  assert.equal(rRate.state.status?.rate_limit?.status, "allowed_warning");
  assert.equal(rRate.state.status?.rate_limit?.utilization, 0.85);
  assert.equal(rRate.state.log.length, logLenBeforeRate);

  // 5. turn start / end (adds/removes from running, triggers refreshLists + refreshChange on end)
  const priorRunningBeforeStart = [...rRate.state.running];
  const rTurnStart = applyStreamMessage(deepFreeze(rRate.state), {
    type: "turn",
    channel: "web:1",
    running: true,
  });
  assert.deepEqual([...rRate.state.running], priorRunningBeforeStart);
  assert.equal(rTurnStart.state.running.has("web:1"), true);
  assert.equal(rTurnStart.state.chats.find((c) => c.id === "web:1")?.running, true);
  assert.equal(rTurnStart.refreshLists, undefined);

  const rTurnEnd = applyStreamMessage(deepFreeze(rTurnStart.state), {
    type: "turn",
    channel: "web:1",
    running: false,
    ended: "done",
  });
  assert.equal(rTurnStart.state.running.has("web:1"), true);
  assert.equal(rTurnEnd.state.running.has("web:1"), false);
  assert.equal(rTurnEnd.state.chats.find((c) => c.id === "web:1")?.running, false);
  assert.equal(rTurnEnd.refreshLists, true);
  assert.equal(rTurnEnd.refreshChange, true);

  // background chat turn end refreshes lists, not active chat's change
  const rOtherTurnEnd = applyStreamMessage(deepFreeze(rTurnEnd.state), {
    type: "turn",
    channel: "web:2",
    running: false,
    ended: "done",
  });
  assert.equal(rOtherTurnEnd.refreshLists, true);
  assert.equal(rOtherTurnEnd.refreshChange, undefined);

  // 6. ask upserts slip by slipId (append then replace in place)
  const changeSlip1: SlipMsg = {
    type: "ask",
    kind: "change",
    key: "change:1",
    channel: "web:1",
    gate: null,
    text: "1 file changed",
    task_id: null,
    id: 5,
  };
  const rAsk1 = applyStreamMessage(deepFreeze(rTurnEnd.state), changeSlip1);
  assert.equal(rAsk1.state.slips.length, 1);
  assert.equal(slipId(rAsk1.state.slips[0]), "web:1|change:1");
  assert.equal(rAsk1.refreshChange, true);

  const changeSlipUpdated: SlipMsg = { ...changeSlip1, text: "2 files changed", id: 6 };
  const rAsk2 = applyStreamMessage(deepFreeze(rAsk1.state), changeSlipUpdated);
  assert.equal(rAsk2.state.slips.length, 1);
  assert.equal(rAsk2.state.slips[0]?.text, "2 files changed");

  // 7. decision removes slip by slipId
  const rDec = applyStreamMessage(deepFreeze(rAsk2.state), {
    type: "decision",
    kind: "change",
    key: "change:1",
    channel: "web:1",
    gate: null,
    task_id: null,
    approved: true,
  });
  assert.equal(rAsk2.state.slips.length, 1);
  assert.equal(rDec.state.slips.length, 0);
  assert.equal(rDec.refreshChange, true);

  // 8. state updates feature summary and triggers refreshLists (feature refresh)
  const rState = applyStreamMessage(deepFreeze(rDec.state), {
    type: "state",
    channel: "f1",
    state: "executing",
    cost_usd: 0.42,
    chat: "web:1",
  });
  assert.equal(rDec.state.features[0]?.state, "planning");
  assert.equal(rState.state.features[0]?.state, "executing");
  assert.equal(rState.state.features[0]?.cost_usd, 0.42);
  assert.equal(rState.refreshLists, true);

  // 9. delivered marks client steer read
  const rDelivered = applyStreamMessage(deepFreeze(rState.state), {
    type: "delivered",
    channel: "web:1",
    client: "steer-42",
  });
  assert.equal(rDelivered.state.marks["steer-42"], "read");

  // 10. queue updates and removes follow-up view
  const rQueue = applyStreamMessage(deepFreeze(rDelivered.state), {
    type: "queue",
    channel: "web:1",
    cards: [{ id: "q1", text: "Also update docs", images: 0 }],
    paused: "stopped",
  });
  assert.deepEqual(rQueue.state.queues["web:1"], {
    cards: [{ id: "q1", text: "Also update docs", images: 0 }],
    paused: "stopped",
  });
  const rQueueEmpty = applyStreamMessage(deepFreeze(rQueue.state), {
    type: "queue",
    channel: "web:1",
    cards: [],
    paused: null,
  });
  assert.equal(rQueueEmpty.state.queues["web:1"], undefined);

  // 11. job upserts check job
  const jobRunning: JobMsg = {
    type: "job",
    channel: "web:1",
    job: "test",
    kind: "check",
    label: "npm test",
    status: "running",
    started: 100,
  };
  const rJob1 = applyStreamMessage(deepFreeze(rQueueEmpty.state), jobRunning);
  assert.equal(rJob1.state.jobs.length, 1);
  const rJob2 = applyStreamMessage(deepFreeze(rJob1.state), {
    ...jobRunning,
    status: "done",
    ended: 105,
  });
  assert.equal(rJob2.state.jobs.length, 1);
  assert.equal(rJob2.state.jobs[0]?.status, "done");

  // 12. notify & fork
  const rNotify = applyStreamMessage(deepFreeze(rJob2.state), {
    type: "notify",
    channel: "web:1",
    text: "Check passed",
    id: 7,
  });
  assert.equal(rNotify.state.log.at(-1)?.type, "notify");
  const rInboxNotify = applyStreamMessage(deepFreeze(rNotify.state), {
    type: "notify",
    channel: "web:inbox",
    text: "New mail",
    at: 200,
    id: 8,
  });
  assert.equal(rInboxNotify.refreshLists, true);

  const rFork = applyStreamMessage(deepFreeze(rNotify.state), {
    type: "fork",
    channel: "web:1",
    from: "web:0",
    title: "Parent",
    id: 9,
  });
  assert.equal(rFork.refreshLists, true);
  assert.equal(rFork.state.log.at(-1)?.type, "fork");

  // 13. project & connections are ignored safely on mobile
  const frozenBeforeIgnore = deepFreeze(rFork.state);
  const rProject = applyStreamMessage(frozenBeforeIgnore, {
    type: "project",
    channel: "",
    repo: "/other/repo",
  });
  assert.equal(rProject.state, frozenBeforeIgnore);
  assert.equal(rProject.refreshLists, undefined);
  assert.equal(rProject.refreshChange, undefined);

  const rConnections = applyStreamMessage(frozenBeforeIgnore, {
    type: "connections",
    channel: "",
  });
  assert.equal(rConnections.state, frozenBeforeIgnore);
  assert.equal(rConnections.refreshLists, undefined);
  assert.equal(rConnections.refreshChange, undefined);

  // Unknown future message types and Object.prototype keys are ignored safely without throwing
  const rUnknown = applyStreamMessage(frozenBeforeIgnore, {
    type: "future_server_event",
    channel: "web:1",
  } as unknown as ChannelMsg);
  assert.equal(rUnknown.state, frozenBeforeIgnore);
  assert.equal(rUnknown.refreshLists, undefined);
  assert.equal(rUnknown.refreshChange, undefined);

  const rProtoKey = applyStreamMessage(frozenBeforeIgnore, {
    type: "toString",
    channel: "web:1",
  } as unknown as ChannelMsg);
  assert.equal(rProtoKey.state, frozenBeforeIgnore);

  // 14. reset clears channel's slips, active log, and change
  const withSlip = applyStreamMessage(frozenBeforeIgnore, changeSlip1).state;
  const rReset = applyStreamMessage(deepFreeze(withSlip), {
    type: "reset",
    channel: "web:1",
  });
  assert.equal(rReset.state.slips.length, 0);
  assert.equal(rReset.state.log.length, 0);
  assert.equal(rReset.state.change, null);
  assert.equal(rReset.refreshLists, true);
});

test("test_ProjectSession_drops_stale_chat_loads_on_rapid_switch_and_resyncs_after_stream_drop", async () => {
  // Verify pure backoff schedule first
  assert.deepEqual(
    [-1, 0, 1, 2, 3, 4, 5, 10].map((a) => nextBackoffMs(a)),
    [1000, 1000, 2000, 4000, 8000, 15000, 15000, 15000],
  );

  const fake = new FakeMachineTransport(makeMachine("m1"));
  let serverSlips: SlipMsg[] = [];
  let serverChats: Chat[] = [makeChat("web:1", { running: true }), makeChat("web:2")];
  let serverJobs: JobMsg[] = [
    {
      type: "job",
      channel: "web:1",
      job: "lint",
      kind: "check",
      label: "npm run lint",
      status: "running",
      started: 100,
    },
  ];
  let web2Log: ChannelMsg[] = [{ type: "human", channel: "web:2", text: "Second chat", id: 20 }];
  let web2Change: ChangeBody["change"] = makeChange(2, "src/web2.ts");

  registerBaseRoutes(fake, {
    chats: () => serverChats,
    slips: () => serverSlips,
    jobs: () => serverJobs,
  });

  const log1 = Promise.withResolvers<ChannelMsg[]>();
  const log2 = Promise.withResolvers<ChannelMsg[]>();
  const change1 = Promise.withResolvers<ChangeBody>();
  const change2 = Promise.withResolvers<ChangeBody>();
  let web2LogCalls = 0;

  fake
    .onRequest("GET", "/api/log", async (req) => {
      if (req.path.includes("web%3A1")) {
        return { ok: true, body: await log1.promise };
      }
      if (req.path.includes("web%3A2")) {
        web2LogCalls++;
        if (web2LogCalls === 1) return { ok: true, body: await log2.promise };
        return { ok: true, body: web2Log };
      }
      return { ok: true, body: [] };
    })
    .onRequest("GET", "/api/changes", async (req) => {
      if (req.path.includes("web%3A1")) {
        return { ok: true, body: await change1.promise };
      }
      if (req.path.includes("web%3A2")) {
        if (web2LogCalls <= 1) return { ok: true, body: await change2.promise };
        return { ok: true, body: { change: web2Change } };
      }
      return { ok: true, body: { change: null } };
    });

  // Wrap transport so we can script stream connection failures on reconnect attempts
  let failNextOpens = 0;
  const openedHandlers: StreamHandlers[] = [];
  let streamOpenCount = 0;
  const scriptedTransport: MachineTransport = {
    machine: fake.machine,
    request: (req) => fake.request(req),
    blob: (path, repo, signal) => fake.blob(path, repo, signal),
    stream: (repo, handlers) => {
      streamOpenCount++;
      if (failNextOpens > 0) {
        failNextOpens--;
        handlers.onError?.("Network unreachable");
        return () => {};
      }
      openedHandlers.push(handlers);
      return fake.stream(repo, handlers);
    },
  };

  const scheduler = new FakeScheduler();
  const snapshots: SessionState[] = [];
  const session = new ProjectSession({
    transport: scriptedTransport,
    repo: REPO,
    schedule: scheduler.schedule,
    onState: (s) => snapshots.push(s),
  });

  await session.open();
  assert.equal(session.getState().streamState, "live");
  assert.equal(session.getState().running.has("web:1"), true);
  assert.equal(session.getState().jobs.length, 1);
  assert.equal(session.getState().jobs[0]?.status, "running");

  // Review Focus #3: rapid selectChat("web:1") -> selectChat("web:2")
  const p1 = session.selectChat("web:1");
  const p2 = session.selectChat("web:2");

  // Also emit a live delta for web:2 while its initial /api/log is still in flight
  fake.emit(REPO, {
    type: "trace",
    channel: "web:2",
    role: "software-engineer",
    kind: "delta",
    text: "Streaming live...",
    input: { start: true },
  });

  // Resolve web:2 first
  log2.resolve(web2Log);
  change2.resolve({ change: web2Change });
  await p2;

  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(session.getState().log.length, 2);
  assert.equal(session.getState().log[0]?.type, "human");
  const liveLine = session.getState().log[1];
  assert.equal(liveLine?.type === "trace" && liveLine.text, "Streaming live...");
  assert.equal(session.getState().change?.id, 2);

  // Resolve web:1 LATE — must be dropped completely!
  log1.resolve([{ type: "human", channel: "web:1", text: "Stale web:1 line", id: 10 }]);
  change1.resolve({ change: makeChange(1, "src/stale.ts") });
  await p1;

  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(
    session.getState().log.every((m) => m.channel === "web:2"),
    true,
  );
  assert.equal(session.getState().change?.id, 2);

  // Now simulate stream drop + 5 consecutive failed reconnect attempts -> 1000, 2000, 4000, 8000, 15000, 15000
  failNextOpens = 5;
  fake.failStream(REPO, "Stream closed.");
  assert.equal(session.getState().streamState, "reconnecting");
  assert.equal(session.getState().error, "Stream closed.");
  assert.deepEqual(scheduler.delays, [1000]);

  // Run 5 failed retries (each fails to open and schedules the next capped backoff)
  for (let i = 0; i < 5; i++) {
    assert.equal(scheduler.runNext(), true);
    assert.equal(session.getState().streamState, "reconnecting");
  }
  assert.deepEqual(scheduler.delays, [1000, 2000, 4000, 8000, 15000, 15000]);

  // Server state changed while phone was disconnected (missed slip, turn ended, new chat line)
  const missedSlip: SlipMsg = {
    type: "ask",
    kind: "tool",
    key: "tool:99",
    channel: "web:2",
    gate: null,
    text: "Allow npm test?",
    task_id: null,
  };
  serverSlips = [missedSlip];
  serverChats = [makeChat("web:1", { running: false }), makeChat("web:2", { running: false })];
  serverJobs = [
    {
      type: "job",
      channel: "web:1",
      job: "lint",
      kind: "check",
      label: "npm run lint",
      status: "done",
      started: 100,
      ended: 108,
    },
  ];
  web2Log = [
    { type: "human", channel: "web:2", text: "Second chat", id: 20 },
    {
      type: "trace",
      channel: "web:2",
      role: "software-engineer",
      kind: "text",
      text: "Done",
      id: 21,
    },
  ];
  web2Change = makeChange(3, "src/recovered.ts");

  const listCallsBeforeReconnect = fake.requests.filter((r) => r.path === "/api/slips").length;

  // Next retry succeeds -> reopens stream, resets backoff, resyncs lists + active chat + change
  assert.equal(scheduler.runNext(), true);
  // Flush microtasks from async resync
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(session.getState().streamState, "live");
  assert.equal(session.getState().error, null);
  assert.equal(
    fake.requests.filter((r) => r.path === "/api/slips").length > listCallsBeforeReconnect,
    true,
  );
  assert.equal(session.getState().slips.length, 1);
  assert.equal(slipId(session.getState().slips[0]), "web:2|tool:99");
  assert.equal(session.getState().running.has("web:1"), false);
  assert.equal(session.getState().jobs.length, 1);
  assert.equal(session.getState().jobs[0]?.status, "done");
  assert.equal(session.getState().log.length, 2);
  const recoveredLine = session.getState().log[1];
  assert.equal(recoveredLine?.type === "trace" && recoveredLine.text, "Done");
  assert.equal(session.getState().change?.id, 3);

  // Drop again: attempt counter must have reset to 0 (delay = 1000ms again!)
  fake.failStream(REPO, "Dropped again");
  assert.equal(scheduler.delays.at(-1), 1000);
  assert.equal(scheduler.pendingCount(), 1);

  // reconnectNow() cancels pending timer and reconnects immediately
  const opensBeforeNow = streamOpenCount;
  session.reconnectNow();
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(streamOpenCount, opensBeforeNow + 1);
  assert.equal(session.getState().streamState, "live");

  // close() while a chat load is in flight drops late replies and stops emitting updates
  const lateLog = Promise.withResolvers<ChannelMsg[]>();
  fake.onRequest("GET", "/api/log", async () => ({ ok: true, body: await lateLog.promise }));
  const inflightSelect = session.selectChat("web:1");

  const countBeforeClose = snapshots.length;
  session.close();
  assert.equal(session.getState().streamState, "closed");
  assert.equal(snapshots.length, countBeforeClose + 1);

  lateLog.resolve([{ type: "human", channel: "web:1", text: "Late after close", id: 98 }]);
  await inflightSelect;
  assert.equal(session.getState().log.length, 0);
  assert.equal(snapshots.length, countBeforeClose + 1);

  // Stream events after close are ignored
  openedHandlers.at(-1)?.onMessage({
    type: "human",
    channel: "web:2",
    text: "After close",
    id: 99,
  });
  assert.equal(snapshots.length, countBeforeClose + 1);
});

test("test_ProjectSession_actions_scope_repo_and_guard_overlapping_list_refreshes", async () => {
  const fake = new FakeMachineTransport(makeMachine("m1"));
  const slip: SlipMsg = {
    type: "ask",
    kind: "change",
    key: "change:7",
    channel: "web:1",
    gate: null,
    text: "Review auth.ts",
    task_id: null,
  };
  registerBaseRoutes(fake, { slips: () => [slip] });

  const diffBody: ChangeDiffBody = {
    file: "src/auth.ts",
    diff: "@@ -1,1 +1,1 @@\n-old\n+new\n",
    endings: "",
    binary: false,
    truncated: false,
  };
  const stopBody: StopBody = {
    stopped: true,
    back: [{ id: "steer-1", text: "Wait", images: [] }],
    follow_ups: [],
  };
  const queuedItem: QueuedMsg = { id: "q-1", text: "Next task", images: [] };

  fake
    .onRequest("GET", "/api/changes/diff", () => ({ ok: true, body: diffBody }))
    .onRequest("POST", "/api/slips/answer", () => ({ ok: true, body: { note: "Approved" } }))
    .onRequest("POST", "/api/copy", () => ({ ok: true, body: { note: "Merged into folder" } }))
    .onRequest("POST", "/api/features/f1/retry", () => ({ ok: true, body: { ok: true } }))
    .onRequest("POST", "/api/lobby", () => ({ ok: true, body: { ok: true } }))
    .onRequest("POST", "/api/lobby/stop", () => ({ ok: true, body: stopBody }))
    .onRequest("POST", "/api/lobby/withdraw", () => ({ ok: true, body: { removed: true } }))
    .onRequest("POST", "/api/agents/stop", () => ({
      ok: true,
      body: { ok: true, note: "Stopped" },
    }))
    .onRequest("POST", "/api/queue/take", () => ({ ok: true, body: { item: queuedItem } }))
    .onRequest("POST", "/api/queue/next", () => ({ ok: true, body: { ok: true } }))
    .onBlob("/api/features/f1/shots/home.png", () => ({
      ok: true,
      body: new Blob(["png"], { type: "image/png" }),
    }));

  const session = new ProjectSession({
    transport: fake,
    repo: REPO,
    onState: () => {},
  });

  await session.open();

  // Verify settings omits repo while all project-scoped endpoints carry repo
  const settingsReq = fake.requests.find((r) => r.path === "/api/settings");
  assert.equal(settingsReq?.repo, undefined);
  for (const path of [
    "/api/status",
    "/api/chats",
    "/api/slips",
    "/api/features",
    "/api/queues",
    "/api/jobs",
  ]) {
    const req = fake.requests.find((r) => r.path === path);
    assert.equal(req?.repo, REPO, `expected ${path} to scope repo`);
  }

  // loadDiff
  const diffRes = await session.loadDiff("web:1", "src/auth.ts");
  assert.equal(diffRes.ok, true);
  if (diffRes.ok) assert.equal(diffRes.body.file, "src/auth.ts");
  assert.equal(fake.requests.at(-1)?.repo, REPO);
  assert.equal(fake.requests.at(-1)?.path, "/api/changes/diff?chat=web%3A1&file=src%2Fauth.ts");

  // answerSlip optimistically removes slip and sends x-luxebots-repo
  assert.equal(session.getState().slips.length, 1);
  const ansRes = await session.answerSlip(slip, { approved: true, to: "pr" });
  assert.equal(ansRes.ok, true);
  assert.equal(session.getState().slips.length, 0);
  const ansReq = fake.requests.find((r) => r.path === "/api/slips/answer");
  assert.equal(ansReq?.repo, REPO);
  assert.deepEqual(ansReq?.body, {
    channel: "web:1",
    key: "change:7",
    approved: true,
    to: "pr",
  });

  // actCopy
  const copyRes = await session.actCopy("web:1", "folder");
  assert.equal(copyRes.ok, true);
  const copyReq = fake.requests.find((r) => r.path === "/api/copy");
  assert.equal(copyReq?.repo, REPO);
  assert.deepEqual(copyReq?.body, { chat: "web:1", to: "folder" });

  // actFeature
  const featRes = await session.actFeature("f1", "retry", "fix CI");
  assert.equal(featRes.ok, true);
  const featReq = fake.requests.find((r) => r.path === "/api/features/f1/retry");
  assert.equal(featReq?.repo, REPO);
  assert.deepEqual(featReq?.body, { reason: "fix CI" });

  // send
  const sendRes = await session.send({
    chat: "web:1",
    text: "Run checks",
    model: "claude-sonnet-5-5",
    effort: "medium",
    mode: "one",
    place: "copy",
    kind: "steer",
    id: "steer-2",
  });
  assert.equal(sendRes.ok, true);
  const sendReq = fake.requests.find((r) => r.path === "/api/lobby");
  assert.equal(sendReq?.repo, REPO);
  assert.deepEqual(sendReq?.body, {
    text: "Run checks",
    chat: "web:1",
    model: "claude-sonnet-5-5",
    effort: "medium",
    mode: "one",
    place: "copy",
    kind: "steer",
    id: "steer-2",
  });

  // stop marks returned unread steers as "back"
  const stopRes = await session.stop("web:1");
  assert.equal(stopRes.ok, true);
  assert.equal(session.getState().marks["steer-1"], "back");

  // withdrawSteer marks removed steer as "back"
  const withdrawRes = await session.withdrawSteer("web:1", "steer-2");
  assert.equal(withdrawRes.ok, true);
  assert.equal(session.getState().marks["steer-2"], "back");

  // stopAgent, takeQueueItem, resumeQueue, loadShot
  const agentRes = await session.stopAgent("web:1", "task-9");
  assert.equal(agentRes.ok, true);
  assert.deepEqual(fake.requests.find((r) => r.path === "/api/agents/stop")?.body, {
    channel: "web:1",
    id: "task-9",
  });

  const takeRes = await session.takeQueueItem("web:1", "q-1");
  assert.equal(takeRes.ok, true);
  if (takeRes.ok) assert.deepEqual(takeRes.body.item, queuedItem);

  const resumeRes = await session.resumeQueue("web:1");
  assert.equal(resumeRes.ok, true);
  assert.deepEqual(fake.requests.find((r) => r.path === "/api/queue/next")?.body, {
    chat: "web:1",
  });

  const shotRes = await session.loadShot("f1", "home.png");
  assert.equal(shotRes.ok, true);
  assert.equal(fake.blobRequests.at(-1)?.path, "/api/features/f1/shots/home.png");
  assert.equal(fake.blobRequests.at(-1)?.repo, REPO);

  // Overlapping refreshLists() race: stale #1 resolving after fresh #2 must be dropped
  const slowChats = Promise.withResolvers<Chat[]>();
  let listCall = 0;
  fake.onRequest("GET", "/api/chats", async () => {
    listCall++;
    if (listCall === 1) return { ok: true, body: await slowChats.promise };
    return { ok: true, body: [makeChat("web:fresh")] };
  });

  const r1 = session.refreshLists();
  const r2 = session.refreshLists();
  await r2;
  assert.deepEqual(
    session.getState().chats.map((c) => c.id),
    ["web:fresh"],
  );

  slowChats.resolve([makeChat("web:stale")]);
  await r1;
  assert.deepEqual(
    session.getState().chats.map((c) => c.id),
    ["web:fresh"],
  );

  session.close();
});

test("test_ProjectSession_inflight_chat_buffer_filters_control_msgs_collapses_deltas_and_honors_reset", async () => {
  const fake = new FakeMachineTransport(makeMachine("m1"));
  registerBaseRoutes(fake);

  const log1 = Promise.withResolvers<ChannelMsg[]>();
  const log2 = Promise.withResolvers<ChannelMsg[]>();
  fake
    .onRequest("GET", "/api/log", async (req) => {
      if (req.path.includes("web%3A1")) return { ok: true, body: await log1.promise };
      if (req.path.includes("web%3A2")) return { ok: true, body: await log2.promise };
      return { ok: true, body: [] };
    })
    .onRequest("GET", "/api/changes", () => ({ ok: true, body: { change: null } }));

  const session = new ProjectSession({
    transport: fake,
    repo: REPO,
    onState: () => {},
  });
  await session.open();

  // Part A: control messages, tool slip, rate_limit, and delta+text(id) arriving during load
  const select1 = session.selectChat("web:1");

  fake.emit(REPO, { type: "turn", channel: "web:1", running: true });
  fake.emit(REPO, {
    type: "queue",
    channel: "web:1",
    cards: [{ id: "q1", text: "Queued", images: 0 }],
    paused: null,
  });
  fake.emit(REPO, {
    type: "job",
    channel: "web:1",
    job: "test",
    kind: "check",
    label: "npm test",
    status: "running",
    started: 100,
  });
  fake.emit(REPO, { type: "delivered", channel: "web:1", client: "steer-1" });
  fake.emit(REPO, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "rate_limit",
    text: "",
    input: { status: "allowed", utilization: 0.2 },
  });
  fake.emit(REPO, {
    type: "ask",
    kind: "tool",
    key: "tool:1",
    channel: "web:1",
    gate: null,
    text: "Run bash?",
    task_id: null,
  });
  fake.emit(REPO, {
    type: "future_server_event",
    channel: "web:1",
  } as unknown as ChannelMsg);

  // Streamed deltas followed by finalized text whose id is already present in server history
  fake.emit(REPO, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "Hello ",
    input: { start: true },
  });
  fake.emit(REPO, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "world",
  });
  fake.emit(REPO, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "text",
    text: "Hello world",
    id: 2,
  });

  log1.resolve([
    { type: "human", channel: "web:1", text: "Say hi", id: 1 },
    {
      type: "trace",
      channel: "web:1",
      role: "software-engineer",
      kind: "text",
      text: "Hello world",
      id: 2,
    },
  ]);
  await select1;

  const state1 = session.getState();
  assert.deepEqual(
    state1.log.map((m) =>
      m.type === "trace" ? `${m.type}:${m.kind}:${m.id}` : `${m.type}:${m.id}`,
    ),
    ["human:1", "trace:text:2"],
  );
  assert.equal(chatView(state1.log, state1.features, "web:1").leadBusy, false);

  // Part B: [msgBeforeReset, reset, msgAfterReset] during in-flight load drops pre-reset history & buffer
  const select2 = session.selectChat("web:2");

  fake.emit(REPO, { type: "human", channel: "web:2", text: "Before reset", id: 21 });
  fake.emit(REPO, { type: "reset", channel: "web:2" });
  fake.emit(REPO, { type: "human", channel: "web:2", text: "After reset", id: 22 });

  log2.resolve([{ type: "human", channel: "web:2", text: "Old server history", id: 20 }]);
  await select2;

  const state2 = session.getState();
  assert.equal(state2.log.length, 1);
  const onlyLine = state2.log[0];
  assert.equal(onlyLine?.type === "human" && onlyLine.text, "After reset");
  assert.equal(onlyLine?.id, 22);

  session.close();
});

test("test_ProjectSession_retries_failed_feature_logs_and_refreshes_them_on_reconnect", async () => {
  const fake = new FakeMachineTransport(makeMachine("m1"));
  let features: FeatureSummary[] = [makeFeature({ id: "f1", chat: "web:1" })];
  registerBaseRoutes(fake, { features: () => features });

  let f1Attempts = 0;
  const f2Stale = Promise.withResolvers<ChannelMsg[]>();
  let f2Attempts = 0;

  fake
    .onRequest("GET", "/api/log", async (req) => {
      if (req.path.includes("channel=web%3A1")) {
        return {
          ok: true,
          body: [{ type: "human", channel: "web:1", text: "Build feature", id: 1 }],
        };
      }
      if (req.path.includes("channel=f1")) {
        f1Attempts++;
        if (f1Attempts === 1) {
          return { ok: false, error: "temporary backend error", status: 503 };
        }
        return {
          ok: true,
          body: [
            {
              type: "trace",
              channel: "f1",
              role: "software-engineer",
              kind: "text",
              text: "Feature f1 recovered",
              id: 50,
            },
          ],
        };
      }
      if (req.path.includes("channel=f2")) {
        f2Attempts++;
        if (f2Attempts === 1) {
          return { ok: true, body: await f2Stale.promise };
        }
        return {
          ok: true,
          body: [
            {
              type: "trace",
              channel: "f2",
              role: "software-engineer",
              kind: "text",
              text: "Feature f2 fresh after reconnect",
              id: 61,
            },
          ],
        };
      }
      return { ok: true, body: [] };
    })
    .onRequest("GET", "/api/changes", () => ({ ok: true, body: { change: null } }));

  const scheduler = new FakeScheduler();
  const session = new ProjectSession({
    transport: fake,
    repo: REPO,
    schedule: scheduler.schedule,
    onState: () => {},
  });

  await session.open();
  await session.selectChat("web:1");

  // First f1 fetch failed — must NOT permanently poison loadedFeatureLogs
  assert.equal(f1Attempts, 1);
  assert.equal(
    session.getState().log.some((m) => m.channel === "f1"),
    false,
  );

  // Next refreshLists() retries f1 and loads its log
  await session.refreshLists();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(f1Attempts, 2);
  assert.equal(
    session.getState().log.some((m) => m.channel === "f1" && m.id === 50),
    true,
  );

  // Discover f2 -> triggers loadMissingFeatureLogs("web:1") whose fetch hangs
  features = [makeFeature({ id: "f1", chat: "web:1" }), makeFeature({ id: "f2", chat: "web:1" })];
  await session.refreshLists();
  assert.equal(f2Attempts, 1);

  // Stream drops and reconnects while pre-reconnect f2 fetch is still pending
  fake.failStream(REPO, "Stream closed.");
  assert.equal(scheduler.runNext(), true);
  await new Promise((r) => setTimeout(r, 0));

  // Reconnect bumped chatEpoch & cleared loadedFeatureLogs, fetching f2 fresh (attempt #2)
  assert.equal(f2Attempts, 2);
  assert.equal(
    session.getState().log.some((m) => m.channel === "f2" && m.id === 61),
    true,
  );

  // Late resolution of stale pre-reconnect f2 fetch must be discarded
  f2Stale.resolve([
    {
      type: "trace",
      channel: "f2",
      role: "software-engineer",
      kind: "text",
      text: "Stale pre-reconnect f2",
      id: 60,
    },
  ]);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    session.getState().log.some((m) => m.id === 60),
    false,
  );

  session.close();
});

test("test_ProjectSession_clears_stale_chat_load_error_on_selectChat_transitions", async () => {
  const fake = new FakeMachineTransport(makeMachine("m1"));
  registerBaseRoutes(fake, {
    chats: () => [makeChat("web:1"), makeChat("web:2")],
  });

  fake
    .onRequest("GET", "/api/log", (req) => {
      if (req.path.includes("channel=web%3A1")) {
        return { ok: false, error: "chat log unavailable", status: 500 };
      }
      return {
        ok: true,
        body: [{ type: "human", channel: "web:2", text: "Healthy chat", id: 1 }],
      };
    })
    .onRequest("GET", "/api/changes", () => ({ ok: true, body: { change: null } }));

  const scheduler = new FakeScheduler();
  const session = new ProjectSession({
    transport: fake,
    repo: REPO,
    schedule: scheduler.schedule,
    onState: () => {},
  });

  await session.open();

  // Failed GET /api/log sets error, then navigating back via selectChat(null) clears it
  await session.selectChat("web:1");
  assert.equal(session.getState().error, "chat log unavailable");
  await session.selectChat(null);
  assert.equal(session.getState().activeChat, null);
  assert.equal(session.getState().error, null);

  // Failed GET /api/log sets error, then opening healthy web:2 clears it
  await session.selectChat("web:1");
  assert.equal(session.getState().error, "chat log unavailable");
  await session.selectChat("web:2");
  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(session.getState().error, null);

  // Active stream reconnecting error is preserved across selectChat(null) and healthy selectChat
  fake.failStream(REPO, "Stream disconnected.");
  assert.equal(session.getState().streamState, "reconnecting");
  assert.equal(session.getState().error, "Stream disconnected.");
  await session.selectChat(null);
  assert.equal(session.getState().error, "Stream disconnected.");
  await session.selectChat("web:2");
  assert.equal(session.getState().error, "Stream disconnected.");

  session.close();
});
