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
  ChannelMessage,
  ChatListing,
  FeatureSummary,
  JobMsg,
  QueuedMessage,
  QueueView,
  SettingsStatus,
  SlipMessage,
  StatusBody,
  StopBody,
} from "../../src/core/wire.ts";
import { ownedFeatures, readTranscriptView } from "../../ui/src/feed.ts";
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

function makeStatus(project = REPO): StatusBody {
  return {
    loggedIn: true,
    rateLimit: null,
    project,
    projects: [project],
    user: "",
    admin: true,
    hasRoutines: true,
    preview: null,
    setup: null,
    hasUpdates: false,
    email: "",
    isTeamEnabled: true,
    approval: "exec",
    canUseCopies: true,
    host: "work-pc",
  };
}

function makeSettings(): SettingsStatus {
  return {
    roles: [],
    readers: [],
    efforts: ["low", "medium", "high"],
    cache: null,
    flows: true,
    approval: "exec",
    watchdog: null,
    cost: null,
    daily: null,
    spentToday: 0,
    parallel: null,
    remote: { on: true, origins: ["https://mobile.example.com"] },
  };
}

function makeFeature(overrides: Partial<FeatureSummary> = {}): FeatureSummary {
  return {
    id: "f1",
    title: "Add OAuth refresh",
    state: "executing",
    stopReason: "",
    waiting: null,
    chat: "web:1",
    costUsd: 0.25,
    fixRound: 0,
    model: "claude-sonnet-5-5",
    effort: "medium",
    urgent: false,
    tasks: [],
    sessions: {},
    branch: "feat/f1",
    mergeRequest: null,
    ...overrides,
  };
}

function makeChat(id: string, overrides: Partial<ChatListing> = {}): ChatListing {
  return {
    id,
    title: `Task ${id}`,
    updatedAt: 1_700_000_100,
    costUsd: 0.1,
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
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

class FakeScheduler {
  readonly delays: number[] = [];
  private readonly timers: { task: () => void; cancelled: boolean }[] = [];

  readonly schedule: ScheduleFn = (task: () => void, delayMs: number): (() => void) => {
    this.delays.push(delayMs);
    const entry = { task, cancelled: false };
    this.timers.push(entry);
    return (): void => {
      entry.cancelled = true;
    };
  };

  pendingCount(): number {
    return this.timers.filter((timer) => !timer.cancelled).length;
  }

  runNext(): boolean {
    const idx = this.timers.findIndex((timer) => !timer.cancelled);
    if (idx < 0) return false;
    const [entry] = this.timers.splice(idx, 1);
    entry.task();
    return true;
  }
}

function registerBaseRoutes(
  transport: FakeMachineTransport,
  overrides: {
    status?: () => StatusBody;
    settings?: () => SettingsStatus;
    chats?: () => ChatListing[];
    slips?: () => SlipMessage[];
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
    features: [makeFeature({ id: "f1", chat: "web:1", state: "planning", costUsd: 0.1 })],
    activeChat: "web:1",
    change: makeChange(1),
  });

  const resHuman = applyStreamMessage(base, {
    type: "human",
    channel: "web:1",
    text: "Fix token refresh",
    client: "c-alone",
    id: 1,
  });
  assert.equal(base.log.length, 0);
  assert.equal(resHuman.state.log.length, 1);
  assert.equal(resHuman.state.log[0]?.type, "human");
  assert.equal(resHuman.state.marks["c-alone"], "read");

  const resOtherHuman = applyStreamMessage(deepFreeze(resHuman.state), {
    type: "human",
    channel: "web:2",
    text: "Other chat",
    id: 2,
  });
  assert.equal(resOtherHuman.state.log.length, 1);

  const resDeltaStart = applyStreamMessage(deepFreeze(resHuman.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "Hello ",
    input: { start: true },
  });
  const beforeAppend = deepFreeze(resDeltaStart.state);
  const resDeltaAppend = applyStreamMessage(beforeAppend, {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "delta",
    text: "world",
  });
  assert.equal(beforeAppend.log[1]?.type === "trace" && beforeAppend.log[1].text, "Hello ");
  assert.equal(resDeltaAppend.state.log.length, 2);
  assert.equal(
    resDeltaAppend.state.log[1]?.type === "trace" && resDeltaAppend.state.log[1].text,
    "Hello world",
  );

  const resText = applyStreamMessage(deepFreeze(resDeltaAppend.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "text",
    text: "Hello world!",
    id: 3,
  });
  assert.equal(resText.state.log.length, 2);
  assert.equal(resText.state.log[1]?.type === "trace" && resText.state.log[1].kind, "text");
  assert.equal(resText.state.log[1]?.type === "trace" && resText.state.log[1].text, "Hello world!");

  const resToolUse = applyStreamMessage(deepFreeze(resText.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "tool_use",
    tool: "Read",
    call: "call-1",
    text: "src/auth.ts",
    id: 4,
  });
  const resToolResult = applyStreamMessage(deepFreeze(resToolUse.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "tool_result",
    tool: "Read",
    call: "call-1",
    text: "ok",
    id: 5,
  });
  const resTask1 = applyStreamMessage(deepFreeze(resToolResult.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "task",
    call: "agent-1",
    text: "Reviewing",
    input: { status: "running", taskId: "t1" },
  });
  const resTask2 = applyStreamMessage(deepFreeze(resTask1.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "task",
    call: "agent-1",
    text: "Done reviewing",
    input: { status: "completed", taskId: "t1" },
  });
  assert.equal(resTask2.state.log.length, resTask1.state.log.length);

  const resDiff = applyStreamMessage(deepFreeze(resTask2.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "diff",
    text: "+line",
    input: { file: "src/auth.ts", add: 1, del: 0 },
    id: 6,
  });
  assert.equal(resDiff.refreshChange, true);

  const resResult = applyStreamMessage(deepFreeze(resDiff.state), {
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind: "result",
    text: "",
    input: { costUsd: 0.05, tokens: 1200 },
    id: 7,
  });
  assert.equal(resResult.refreshChange, true);

  const logLenBeforeRate = resResult.state.log.length;
  const resRate = applyStreamMessage(deepFreeze(resResult.state), {
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind: "rate_limit",
    text: "",
    input: { status: "allowed_warning", utilization: 0.85 },
  });
  assert.equal(resRate.state.status?.rateLimit?.status, "allowed_warning");
  assert.equal(resRate.state.status?.rateLimit?.utilization, 0.85);
  assert.equal(resRate.state.log.length, logLenBeforeRate);

  const priorRunningBeforeStart = [...resRate.state.running];
  const resTurnStart = applyStreamMessage(deepFreeze(resRate.state), {
    type: "turn",
    channel: "web:1",
    running: true,
  });
  assert.deepEqual([...resRate.state.running], priorRunningBeforeStart);
  assert.equal(resTurnStart.state.running.has("web:1"), true);
  assert.equal(resTurnStart.state.chats.find((chat) => chat.id === "web:1")?.running, true);
  assert.equal(resTurnStart.refreshLists, undefined);

  const resTurnEnd = applyStreamMessage(deepFreeze(resTurnStart.state), {
    type: "turn",
    channel: "web:1",
    running: false,
    ended: "done",
  });
  assert.equal(resTurnStart.state.running.has("web:1"), true);
  assert.equal(resTurnEnd.state.running.has("web:1"), false);
  assert.equal(resTurnEnd.state.chats.find((chat) => chat.id === "web:1")?.running, false);
  assert.equal(resTurnEnd.refreshLists, true);
  assert.equal(resTurnEnd.refreshChange, true);

  const resOtherTurnEnd = applyStreamMessage(deepFreeze(resTurnEnd.state), {
    type: "turn",
    channel: "web:2",
    running: false,
    ended: "done",
  });
  assert.equal(resOtherTurnEnd.refreshLists, true);
  assert.equal(resOtherTurnEnd.refreshChange, undefined);

  const changeSlip1: SlipMessage = {
    type: "ask",
    kind: "change",
    key: "change:1",
    channel: "web:1",
    gate: null,
    text: "1 file changed",
    taskId: null,
    id: 5,
  };
  const resAsk1 = applyStreamMessage(deepFreeze(resTurnEnd.state), changeSlip1);
  assert.equal(resAsk1.state.slips.length, 1);
  assert.equal(slipId(resAsk1.state.slips[0]), "web:1|change:1");
  assert.equal(resAsk1.refreshChange, true);

  const changeSlipUpdated: SlipMessage = { ...changeSlip1, text: "2 files changed", id: 6 };
  const resAsk2 = applyStreamMessage(deepFreeze(resAsk1.state), changeSlipUpdated);
  assert.equal(resAsk2.state.slips.length, 1);
  assert.equal(resAsk2.state.slips[0]?.text, "2 files changed");

  const resDec = applyStreamMessage(deepFreeze(resAsk2.state), {
    type: "decision",
    kind: "change",
    key: "change:1",
    channel: "web:1",
    gate: null,
    taskId: null,
    approved: true,
  });
  assert.equal(resAsk2.state.slips.length, 1);
  assert.equal(resDec.state.slips.length, 0);
  assert.equal(resDec.refreshChange, true);

  const resState = applyStreamMessage(deepFreeze(resDec.state), {
    type: "state",
    channel: "f1",
    state: "executing",
    costUsd: 0.42,
    chat: "web:1",
  });
  assert.equal(resDec.state.features[0]?.state, "planning");
  assert.equal(resState.state.features[0]?.state, "executing");
  assert.equal(resState.state.features[0]?.costUsd, 0.42);
  assert.equal(resState.refreshLists, true);

  const resDelivered = applyStreamMessage(deepFreeze(resState.state), {
    type: "delivered",
    channel: "web:1",
    client: "steer-42",
  });
  assert.equal(resDelivered.state.marks["steer-42"], "read");

  const resQueue = applyStreamMessage(deepFreeze(resDelivered.state), {
    type: "queue",
    channel: "web:1",
    cards: [{ id: "q1", text: "Also update docs", images: 0 }],
    paused: "stopped",
  });
  assert.deepEqual(resQueue.state.queues["web:1"], {
    cards: [{ id: "q1", text: "Also update docs", images: 0 }],
    paused: "stopped",
  });
  const resQueueEmpty = applyStreamMessage(deepFreeze(resQueue.state), {
    type: "queue",
    channel: "web:1",
    cards: [],
    paused: null,
  });
  assert.equal(resQueueEmpty.state.queues["web:1"], undefined);

  const jobRunning: JobMsg = {
    type: "job",
    channel: "web:1",
    job: "test",
    kind: "check",
    label: "npm test",
    status: "running",
    started: 100,
  };
  const resJob1 = applyStreamMessage(deepFreeze(resQueueEmpty.state), jobRunning);
  assert.equal(resJob1.state.jobs.length, 1);
  const resJob2 = applyStreamMessage(deepFreeze(resJob1.state), {
    ...jobRunning,
    status: "done",
    ended: 105,
  });
  assert.equal(resJob2.state.jobs.length, 1);
  assert.equal(resJob2.state.jobs[0]?.status, "done");

  const resNotify = applyStreamMessage(deepFreeze(resJob2.state), {
    type: "notify",
    channel: "web:1",
    text: "Check passed",
    id: 7,
  });
  assert.equal(resNotify.state.log.at(-1)?.type, "notify");
  const resInboxNotify = applyStreamMessage(deepFreeze(resNotify.state), {
    type: "notify",
    channel: "web:inbox",
    text: "New mail",
    at: 200,
    id: 8,
  });
  assert.equal(resInboxNotify.refreshLists, true);

  const resFork = applyStreamMessage(deepFreeze(resNotify.state), {
    type: "fork",
    channel: "web:1",
    from: "web:0",
    title: "Parent",
    id: 9,
  });
  assert.equal(resFork.refreshLists, true);
  assert.equal(resFork.state.log.at(-1)?.type, "fork");

  const frozenBeforeIgnore = deepFreeze(resFork.state);
  const resProject = applyStreamMessage(frozenBeforeIgnore, {
    type: "project",
    channel: "",
    repo: "/other/repo",
  });
  assert.equal(resProject.state, frozenBeforeIgnore);
  assert.equal(resProject.refreshLists, undefined);
  assert.equal(resProject.refreshChange, undefined);

  const resConnections = applyStreamMessage(frozenBeforeIgnore, {
    type: "connections",
    channel: "",
  });
  assert.equal(resConnections.state, frozenBeforeIgnore);
  assert.equal(resConnections.refreshLists, undefined);
  assert.equal(resConnections.refreshChange, undefined);

  const resUnknown = applyStreamMessage(frozenBeforeIgnore, {
    type: "future_server_event",
    channel: "web:1",
  } as unknown as ChannelMessage);
  assert.equal(resUnknown.state, frozenBeforeIgnore);
  assert.equal(resUnknown.refreshLists, undefined);
  assert.equal(resUnknown.refreshChange, undefined);

  const resProtoKey = applyStreamMessage(frozenBeforeIgnore, {
    type: "toString",
    channel: "web:1",
  } as unknown as ChannelMessage);
  assert.equal(resProtoKey.state, frozenBeforeIgnore);

  const withSlip = applyStreamMessage(frozenBeforeIgnore, changeSlip1).state;
  const resReset = applyStreamMessage(deepFreeze(withSlip), {
    type: "reset",
    channel: "web:1",
  });
  assert.equal(resReset.state.slips.length, 0);
  assert.equal(resReset.state.log.length, 0);
  assert.equal(resReset.state.change, null);
  assert.equal(resReset.refreshLists, true);
});

test("test_ProjectSession_drops_stale_chat_loads_on_rapid_switch_and_resyncs_after_stream_drop", async () => {
  assert.deepEqual(
    [-1, 0, 1, 2, 3, 4, 5, 10].map((attempt) => nextBackoffMs(attempt)),
    [1000, 1000, 2000, 4000, 8000, 15000, 15000, 15000],
  );

  const fake = new FakeMachineTransport(makeMachine("m1"));
  let serverSlips: SlipMessage[] = [];
  let serverChats: ChatListing[] = [makeChat("web:1", { running: true }), makeChat("web:2")];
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
  let web2Log: ChannelMessage[] = [
    { type: "human", channel: "web:2", text: "Second chat", id: 20 },
  ];
  let web2Change: ChangeBody["change"] = makeChange(2, "src/web2.ts");

  registerBaseRoutes(fake, {
    chats: () => serverChats,
    slips: () => serverSlips,
    jobs: () => serverJobs,
  });

  const log1 = Promise.withResolvers<ChannelMessage[]>();
  const log2 = Promise.withResolvers<ChannelMessage[]>();
  const change1 = Promise.withResolvers<ChangeBody>();
  const change2 = Promise.withResolvers<ChangeBody>();
  let web2LogCalls = 0;

  fake
    .onRequest("GET", "/api/log", async (req) => {
      if (req.path.includes("web%3A1")) return { ok: true, body: await log1.promise };
      if (req.path.includes("web%3A2")) {
        web2LogCalls++;
        if (web2LogCalls === 1) return { ok: true, body: await log2.promise };
        return { ok: true, body: web2Log };
      }
      return { ok: true, body: [] };
    })
    .onRequest("GET", "/api/changes", async (req) => {
      if (req.path.includes("web%3A1")) return { ok: true, body: await change1.promise };
      if (req.path.includes("web%3A2")) {
        if (web2LogCalls <= 1) return { ok: true, body: await change2.promise };
        return { ok: true, body: { change: web2Change } };
      }
      return { ok: true, body: { change: null } };
    });

  let failNextOpens = 0;
  const openedHandlers: StreamHandlers[] = [];
  let streamOpenCount = 0;
  const scriptedTransport: MachineTransport = {
    machine: fake.machine,
    request: <T>(req: Parameters<MachineTransport["request"]>[0]) => fake.request<T>(req),
    blob: (path: string, repo?: string, signal?: AbortSignal) => fake.blob(path, repo, signal),
    stream: (repo: string, handlers: StreamHandlers): (() => void) => {
      streamOpenCount++;
      if (failNextOpens > 0) {
        failNextOpens--;
        handlers.onError?.("Network unreachable");
        return (): void => {};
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
    onState: (state: SessionState) => snapshots.push(state),
  });

  await session.open();
  assert.equal(session.getState().streamState, "live");
  assert.equal(session.getState().running.has("web:1"), true);
  assert.equal(session.getState().jobs.length, 1);
  assert.equal(session.getState().jobs[0]?.status, "running");

  const firstSelect = session.selectChat("web:1");
  const secondSelect = session.selectChat("web:2");

  fake.emit(REPO, {
    type: "trace",
    channel: "web:2",
    role: "software-engineer",
    kind: "delta",
    text: "Streaming live...",
    input: { start: true },
  });

  log2.resolve(web2Log);
  change2.resolve({ change: web2Change });
  await secondSelect;

  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(session.getState().log.length, 2);
  assert.equal(session.getState().log[0]?.type, "human");
  const liveLine = session.getState().log[1];
  assert.equal(liveLine?.type === "trace" && liveLine.text, "Streaming live...");
  assert.equal(session.getState().change?.id, 2);

  log1.resolve([{ type: "human", channel: "web:1", text: "Stale web:1 line", id: 10 }]);
  change1.resolve({ change: makeChange(1, "src/stale.ts") });
  await firstSelect;

  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(
    session.getState().log.every((line) => line.channel === "web:2"),
    true,
  );
  assert.equal(session.getState().change?.id, 2);

  failNextOpens = 5;
  fake.failStream(REPO, "Stream closed.");
  assert.equal(session.getState().streamState, "reconnecting");
  assert.equal(session.getState().error, "Stream closed.");
  assert.deepEqual(scheduler.delays, [1000]);

  for (let i = 0; i < 5; i++) {
    assert.equal(scheduler.runNext(), true);
    assert.equal(session.getState().streamState, "reconnecting");
  }
  assert.deepEqual(scheduler.delays, [1000, 2000, 4000, 8000, 15000, 15000]);

  const missedSlip: SlipMessage = {
    type: "ask",
    kind: "tool",
    key: "tool:99",
    channel: "web:2",
    gate: null,
    text: "Allow npm test?",
    taskId: null,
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

  const listCallsBeforeReconnect = fake.requests.filter((req) => req.path === "/api/slips").length;

  assert.equal(scheduler.runNext(), true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(session.getState().streamState, "live");
  assert.equal(session.getState().error, null);
  assert.equal(
    fake.requests.filter((req) => req.path === "/api/slips").length > listCallsBeforeReconnect,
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

  fake.failStream(REPO, "Dropped again");
  assert.equal(scheduler.delays.at(-1), 1000);
  assert.equal(scheduler.pendingCount(), 1);

  const opensBeforeNow = streamOpenCount;
  session.reconnectNow();
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(streamOpenCount, opensBeforeNow + 1);
  assert.equal(session.getState().streamState, "live");

  const lateLog = Promise.withResolvers<ChannelMessage[]>();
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
  const slip: SlipMessage = {
    type: "ask",
    kind: "change",
    key: "change:7",
    channel: "web:1",
    gate: null,
    text: "Review auth.ts",
    taskId: null,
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
    followUps: [],
  };
  const queuedItem: QueuedMessage = { id: "q-1", text: "Next task", images: [] };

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
    onState: (): void => {},
  });

  await session.open();

  const settingsReq = fake.requests.find((req) => req.path === "/api/settings");
  assert.equal(settingsReq?.repo, undefined);
  for (const path of [
    "/api/status",
    "/api/chats",
    "/api/slips",
    "/api/features",
    "/api/queues",
    "/api/jobs",
  ]) {
    const req = fake.requests.find((item) => item.path === path);
    assert.equal(req?.repo, REPO, `expected ${path} to scope repo`);
  }

  const diffRes = await session.loadDiff("web:1", "src/auth.ts");
  assert.equal(diffRes.ok, true);
  if (diffRes.ok) assert.equal(diffRes.body.file, "src/auth.ts");
  assert.equal(fake.requests.at(-1)?.repo, REPO);
  assert.equal(fake.requests.at(-1)?.path, "/api/changes/diff?chat=web%3A1&file=src%2Fauth.ts");

  assert.equal(session.getState().slips.length, 1);
  const ansRes = await session.answerSlip(slip, { approved: true, to: "pr" });
  assert.equal(ansRes.ok, true);
  assert.equal(session.getState().slips.length, 0);
  const ansReq = fake.requests.find((req) => req.path === "/api/slips/answer");
  assert.equal(ansReq?.repo, REPO);
  assert.deepEqual(ansReq?.body, {
    channel: "web:1",
    key: "change:7",
    approved: true,
    to: "pr",
  });

  const copyRes = await session.actCopy("web:1", "folder");
  assert.equal(copyRes.ok, true);
  const copyReq = fake.requests.find((req) => req.path === "/api/copy");
  assert.equal(copyReq?.repo, REPO);
  assert.deepEqual(copyReq?.body, { chat: "web:1", to: "folder" });

  const featRes = await session.actFeature("f1", "retry", "fix CI");
  assert.equal(featRes.ok, true);
  const featReq = fake.requests.find((req) => req.path === "/api/features/f1/retry");
  assert.equal(featReq?.repo, REPO);
  assert.deepEqual(featReq?.body, { reason: "fix CI" });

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
  const sendReq = fake.requests.find((req) => req.path === "/api/lobby");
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

  const stopRes = await session.stop("web:1");
  assert.equal(stopRes.ok, true);
  assert.equal(session.getState().marks["steer-1"], "back");

  const withdrawRes = await session.withdrawSteer("web:1", "steer-2");
  assert.equal(withdrawRes.ok, true);
  assert.equal(session.getState().marks["steer-2"], "back");

  const agentRes = await session.stopAgent("web:1", "task-9");
  assert.equal(agentRes.ok, true);
  assert.deepEqual(fake.requests.find((req) => req.path === "/api/agents/stop")?.body, {
    channel: "web:1",
    id: "task-9",
  });

  const takeRes = await session.takeQueueItem("web:1", "q-1");
  assert.equal(takeRes.ok, true);
  if (takeRes.ok) assert.deepEqual(takeRes.body.item, queuedItem);

  const resumeRes = await session.resumeQueue("web:1");
  assert.equal(resumeRes.ok, true);
  assert.deepEqual(fake.requests.find((req) => req.path === "/api/queue/next")?.body, {
    chat: "web:1",
  });

  const shotRes = await session.loadShot("f1", "home.png");
  assert.equal(shotRes.ok, true);
  assert.equal(fake.blobRequests.at(-1)?.path, "/api/features/f1/shots/home.png");
  assert.equal(fake.blobRequests.at(-1)?.repo, REPO);

  const slowChats = Promise.withResolvers<ChatListing[]>();
  let listCall = 0;
  fake.onRequest("GET", "/api/chats", async () => {
    listCall++;
    if (listCall === 1) return { ok: true, body: await slowChats.promise };
    return { ok: true, body: [makeChat("web:fresh")] };
  });

  const firstRefresh = session.refreshLists();
  const secondRefresh = session.refreshLists();
  await secondRefresh;
  assert.deepEqual(
    session.getState().chats.map((chat) => chat.id),
    ["web:fresh"],
  );

  slowChats.resolve([makeChat("web:stale")]);
  await firstRefresh;
  assert.deepEqual(
    session.getState().chats.map((chat) => chat.id),
    ["web:fresh"],
  );

  session.close();
});

test("test_ProjectSession_inflight_chat_buffer_filters_control_msgs_collapses_deltas_and_honors_reset", async () => {
  const fake = new FakeMachineTransport(makeMachine("m1"));
  registerBaseRoutes(fake);

  const log1 = Promise.withResolvers<ChannelMessage[]>();
  const log2 = Promise.withResolvers<ChannelMessage[]>();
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
    onState: (): void => {},
  });
  await session.open();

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
    taskId: null,
  });
  fake.emit(REPO, {
    type: "future_server_event",
    channel: "web:1",
  } as unknown as ChannelMessage);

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
    state1.log.map((line) =>
      line.type === "trace" ? `${line.type}:${line.kind}:${line.id}` : `${line.type}:${line.id}`,
    ),
    ["human:1", "trace:text:2"],
  );
  const owned = new Set(ownedFeatures(state1.features, "web:1"));
  const transcript = readTranscriptView({
    shown: state1.log.filter((line) => line.channel === "web:1"),
    featureLines: state1.log.filter((line) => owned.has(line.channel)),
    features: state1.features,
  });
  assert.equal(transcript.leadBusy, false);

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
  const f2Stale = Promise.withResolvers<ChannelMessage[]>();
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
        if (f2Attempts === 1) return { ok: true, body: await f2Stale.promise };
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
    onState: (): void => {},
  });

  await session.open();
  await session.selectChat("web:1");

  assert.equal(f1Attempts, 1);
  assert.equal(
    session.getState().log.some((line) => line.channel === "f1"),
    false,
  );

  await session.refreshLists();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(f1Attempts, 2);
  assert.equal(
    session.getState().log.some((line) => line.channel === "f1" && line.id === 50),
    true,
  );

  features = [makeFeature({ id: "f1", chat: "web:1" }), makeFeature({ id: "f2", chat: "web:1" })];
  await session.refreshLists();
  assert.equal(f2Attempts, 1);

  fake.failStream(REPO, "Stream closed.");
  assert.equal(scheduler.runNext(), true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(f2Attempts, 2);
  assert.equal(
    session.getState().log.some((line) => line.channel === "f2" && line.id === 61),
    true,
  );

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
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    session.getState().log.some((line) => line.id === 60),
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
    onState: (): void => {},
  });

  await session.open();

  await session.selectChat("web:1");
  assert.equal(session.getState().error, "chat log unavailable");
  await session.selectChat(null);
  assert.equal(session.getState().activeChat, null);
  assert.equal(session.getState().error, null);

  await session.selectChat("web:1");
  assert.equal(session.getState().error, "chat log unavailable");
  await session.selectChat("web:2");
  assert.equal(session.getState().activeChat, "web:2");
  assert.equal(session.getState().error, null);

  fake.failStream(REPO, "Stream disconnected.");
  assert.equal(session.getState().streamState, "reconnecting");
  assert.equal(session.getState().error, "Stream disconnected.");
  await session.selectChat(null);
  assert.equal(session.getState().error, "Stream disconnected.");
  await session.selectChat("web:2");
  assert.equal(session.getState().error, "Stream disconnected.");

  session.close();
});
