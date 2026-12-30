import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import type { ChannelMessage, SlipsBody } from "../src/core/wire.ts";
import { FLOWS_OFF } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Project } from "../src/server/project.ts";
import { Channels } from "../src/server/project.ts";
import { answer, asking, listSlips } from "../src/server/slips.ts";
import type { Queue } from "../src/std/aio.ts";
import {
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const spec = (): BrainResult => newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });

interface Waiting extends Pick<PersonalApp, "app" | "project" | "repo"> {
  brain: ScriptedWriter;
  fid: string;
}

async function waiting(): Promise<Waiting> {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new ScriptedWriter(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  brain.script = null;
  brain.queue(spec());
  const fid = await project.orch.startFeature("build it", { chat: CHAT });
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
  brain.script = {};
  return { app, project, brain, fid, repo };
}

async function leave(project: Project, brain: ScriptedWriter): Promise<string> {
  brain.script = { "a.txt": "x\n" };
  await project.lobby.say("go", { chat: CHAT }).promise;
  await project.orch.waitIdle();
  const key = asking(project, CHAT).change;
  assert.ok(key);
  return key;
}

async function typed(project: Project, text: string, chat = CHAT): Promise<string> {
  const lines: string[] = [];
  await project.commands.run(text, {
    ...WEB_OWNER_CALL,
    chat,
    say: async (said: string): Promise<void> => void lines.push(said),
  });
  return lines.join("\n");
}

const post = (url: string, body: unknown): Promise<Response> =>
  fetch(`${url}/api/slips/answer`, { method: "POST", body: JSON.stringify(body) });

function summaryOf(message: ChannelMessage): unknown[] {
  if (message.type === "ask") return [message.kind, message.key];
  if (message.type === "decision") return [message.type, message.key, message.approved];
  return [];
}

async function drain(queue: Queue<ChannelMessage>): Promise<ChannelMessage[]> {
  const messages: ChannelMessage[] = [];
  while (!queue.empty()) messages.push(await queue.get());
  return messages;
}

async function asksListsEachGateAndChangeAndTheRouteAnswersEachOnce(): Promise<void> {
  freshHome();
  const { app, project, brain, fid } = await waiting();
  const key = await leave(project, brain);
  const server = await startServer(app);
  try {
    const list = async (): Promise<SlipsBody["slips"]> =>
      ((await (await fetch(`${server.url}/api/slips`)).json()) as SlipsBody).slips;
    const [gate, change] = await list();
    assert.deepEqual(
      [gate.kind, gate.key, gate.channel, gate.gate],
      ["gate", "gate:spec:", fid, "spec"],
    );
    assert.deepEqual([change.kind, change.key, change.channel], ["change", key, CHAT]);
    assert.match(change.text, /^Change #1: 1 file/);

    const bad = await post(server.url, { channel: CHAT, key });
    assert.equal(bad.status, 400, "approved is missing");
    const kept = await post(server.url, { channel: CHAT, key, approved: true });
    assert.equal(kept.status, 200);
    assert.deepEqual(await kept.json(), { note: "change #1 approved" });
    const late = await post(server.url, { channel: CHAT, key, approved: true });
    assert.equal(late.status, 409, "first answer won");
    assert.equal((await list()).length, 1);

    brain.script = null;
    brain.queue(spec());
    const sent = await post(server.url, {
      channel: fid,
      key: "gate:spec:",
      approved: false,
      reason: "again",
    });
    assert.deepEqual(await sent.json(), { note: "spec rejected: again" });
    await project.orch.waitIdle();
    assert.equal(
      (await post(server.url, { channel: fid, key: "gate:plan:", approved: true })).status,
      409,
    );
  } finally {
    await server.close();
  }
}

async function theFunnelSendsAGateToTheFlowAndAChangeToTheLobby(): Promise<void> {
  freshHome();
  const { project, brain, fid } = await waiting();
  const key = await leave(project, brain);
  const events = project.channels.subscribe();
  brain.script = null;
  brain.queue(spec());
  assert.deepEqual(await answer(project, fid, "gate:spec:", { approved: false, reason: "r" }), {
    note: "spec rejected: r",
  });
  await project.orch.waitIdle();
  assert.deepEqual(await answer(project, CHAT, key, { approved: true }), {
    note: "change #1 approved",
  });
  assert.deepEqual(await answer(project, CHAT, key, { approved: true }), {
    error: `nothing waits at ${key} in ${CHAT}`,
    status: 409,
  });
  const decisions = (await drain(events)).filter((m) => m.type === "decision");
  assert.deepEqual(
    decisions.map((m) => [m.channel, m.key, m.approved]),
    [
      [fid, "gate:spec:", false],
      [CHAT, key, true],
    ],
  );
}

async function withTheFlowOffAGateIsRefusedAndAChangeIsStillAnswered(): Promise<void> {
  freshHome();
  const { app, project, brain, fid } = await waiting();
  const key = await leave(project, brain);
  project.settings.setFlows(false);
  assert.deepEqual(await answer(project, fid, "gate:spec:", { approved: true }), {
    error: FLOWS_OFF,
    status: 409,
    flowsOff: true,
  });
  assert.deepEqual(
    listSlips(project).map((a) => a.kind),
    ["change"],
    "no gate listed",
  );
  const server = await startServer(app);
  try {
    const kept = await post(server.url, { channel: CHAT, key, approved: true });
    assert.deepEqual(await kept.json(), { note: "change #1 approved" });
  } finally {
    await server.close();
  }
  const again = await answer(project, CHAT, key, { approved: true });
  assert.ok("error" in again && again.status === 409 && again.error !== FLOWS_OFF);
}

test("test_asks_list_each_gate_and_change_and_the_funnel_answers_each_once_with_the_flow_on_or_off", async () => {
  await asksListsEachGateAndChangeAndTheRouteAnswersEachOnce();
  await theFunnelSendsAGateToTheFlowAndAChangeToTheLobby();
  await withTheFlowOffAGateIsRefusedAndAChangeIsStillAnswered();
});

async function approveAndRejectWithNoIdTakeTheChatsChangeBeforeItsGate(): Promise<void> {
  freshHome();
  const { project, brain, fid } = await waiting();
  await leave(project, brain);
  assert.equal(await typed(project, "/approve"), "change #1 approved", "the change, not the gate");
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
  brain.script = null;
  brain.queue(spec());
  assert.equal(
    await typed(project, "/reject tighten it"),
    `feature ${fid} spec rejected: tighten it`,
  );
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE, "the rerun is waiting again");
}

async function aRejectWithWordsAndNoIdReadsThemAsTheReasonAndRedoesTheChange(): Promise<void> {
  freshHome();
  const { project, brain, repo } = await waiting();
  await leave(project, brain);
  const said = await typed(project, "/reject make it smaller");
  assert.match(said, /^change #1 rejected: make it smaller; put back: a\.txt$/);
  await project.orch.waitIdle();
  assert.ok(!existsSync(path.join(repo, "a.txt")));
  assert.match(brain.asked.at(-1) ?? "", /sent your change back: make it smaller\./);
}

async function approveWithNoIdTakesAWaitingToolCallFirstThenTheChangeThenTheGate(): Promise<void> {
  freshHome();
  const { project, fid } = await waiting();
  const calls: string[] = [];
  let pending: { tool: string | null; change: string | null } = {
    tool: "tool:7",
    change: "change:2",
  };
  mock.method(project.approvals, "asking", (): string | null => pending.tool);
  mock.method(project.changes, "slipKeyOf", (): string | null => pending.change);
  mock.method(
    project.lobby,
    "answerSlip",
    (_chat: string, key: string, reply: { approved: boolean; reason: string }) => {
      calls.push(`${key} ${reply.approved} ${reply.reason}`);
      return `answered ${key}`;
    },
  );
  assert.equal(await typed(project, "/approve"), "answered tool:7");
  assert.equal(await typed(project, "/reject no way"), "answered tool:7");
  pending = { tool: null, change: "change:2" };
  assert.equal(await typed(project, "/approve"), "answered change:2");
  assert.equal(await typed(project, "/approve change:2"), "answered change:2", "named: same");
  pending = { tool: null, change: null };
  mock.method(project.orch, "decide", async () => ({
    gate: "spec",
    taskId: null,
    approved: true,
  }));
  assert.equal(await typed(project, "/approve"), `feature ${fid} spec approved`);
  assert.deepEqual(calls, [
    "tool:7 true ",
    "tool:7 false no way",
    "change:2 true ",
    "change:2 true ",
  ]);
  mock.restoreAll();
}

async function approveWithAWordThatIsNoIdDoesNotApproveTheOneWaitingGate(): Promise<void> {
  freshHome();
  const { project, fid } = await waiting();
  assert.equal(await typed(project, "/approve typo"), "feature typo is not waiting at a gate");
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
  assert.match(
    await typed(project, "/approve typo", ""),
    /^feature typo is not waiting/,
    "unlinked chat too",
  );
}

async function approveWithAWordThatIsNoIdNamesWhatItWouldAnswerWhileAChangeWaits(): Promise<void> {
  freshHome();
  const { project, brain, fid } = await waiting();
  const key = await leave(project, brain);
  const said = `nothing named typo; \`/approve\` alone answers ${key}`;
  assert.equal(await typed(project, "/approve typo"), said);
  project.settings.setFlows(false);
  assert.equal(await typed(project, "/approve typo"), said);
  project.settings.setFlows(true);
  assert.equal(asking(project, CHAT).change, key, "nothing was answered");
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
}

test("test_approve_and_reject_with_no_id_take_the_waiting_call_then_the_change_then_the_gate", async () => {
  await approveAndRejectWithNoIdTakeTheChatsChangeBeforeItsGate();
  await aRejectWithWordsAndNoIdReadsThemAsTheReasonAndRedoesTheChange();
  await approveWithNoIdTakesAWaitingToolCallFirstThenTheChangeThenTheGate();
  await approveWithAWordThatIsNoIdDoesNotApproveTheOneWaitingGate();
  await approveWithAWordThatIsNoIdNamesWhatItWouldAnswerWhileAChangeWaits();
});

async function anAskLoggedBeforeSlipsHadKindsReadsAsAGateWithItsKey(): Promise<void> {
  freshHome();
  const log = new UiLog();
  log.append("f1", { type: "ask", channel: "f1", gate: "change", text: "t", taskId: "api" });
  log.append("f1", { type: "ask", channel: "f1", gate: "spec", text: "s", taskId: null });
  const [change, spec] = log.load("f1");
  assert.deepEqual(
    [change, spec].map((m) => m.type === "ask" && [m.kind, m.key, m.channel]),
    [
      ["gate", "gate:change:api", "f1"],
      ["gate", "gate:spec:", "f1"],
    ],
  );
  const last = log.lastSlip("f1", "gate:change:api");
  assert.equal(last?.text, "t");
  assert.equal(log.lastSlip("f1", "gate:plan:"), null);
}

async function theChannelLogsAChangeSlipButNotAToolSlipAndSettlesByKey(): Promise<void> {
  freshHome();
  const log = new UiLog();
  const channels = new Channels(log);
  const seen = channels.subscribe();
  channels.slip(CHAT, "change", "change:1", "a change", { id: 1 });
  channels.slip(CHAT, "tool", "tool:9", "Bash: ls", { tool: "Bash" });
  channels.slipClosed(CHAT, "change", "change:1", "approved");
  channels.slipClosed(CHAT, "tool", "tool:9", "withdrawn");
  const logged = log.load(CHAT);
  assert.equal(logged.length, 1, "the tool slip lives only in the run that asked");
  assert.deepEqual(
    logged.map((m) => m.type === "ask" && [m.kind, m.key, m.gate, m.channel]),
    [["change", "change:1", null, CHAT]],
  );
  const sent = await drain(seen);
  assert.deepEqual(sent.map(summaryOf), [
    ["change", "change:1"],
    ["tool", "tool:9"],
    ["decision", "change:1", true],
    ["decision", "tool:9", false],
  ]);
  const gone = sent[3];
  assert.ok(gone.type === "decision" && gone.withdrawn === true && gone.kind === "tool");
}

async function aSlipPutUpAgainUnchangedIsLoggedOnceAndAChangedOneIsLoggedAgain(): Promise<void> {
  freshHome();
  const { project, brain } = await waiting();
  const seen = project.channels.subscribe();
  await leave(project, brain);
  const changeAsks = (): ChannelMessage[] =>
    project.log.load(CHAT).filter((m) => m.type === "ask" && m.kind === "change");
  assert.equal(changeAsks().length, 1);
  brain.script = {};
  brain.cost = 0.25;
  await project.lobby.say("just a question", { chat: CHAT }).promise;
  await project.orch.waitIdle();
  assert.equal(changeAsks().length, 1, "the same slip is not logged twice");
  brain.script = { "b.txt": "y\n" };
  await project.lobby.say("more", { chat: CHAT }).promise;
  await project.orch.waitIdle();
  assert.equal(changeAsks().length, 2);
  const live = (await drain(seen)).filter((m) => m.type === "ask" && m.kind === "change");
  assert.equal(live.length, 3, "the surfaces got each one, to replace it by key");
  assert.equal(new Set(live.map((m) => m.type === "ask" && m.key)).size, 1);
}

test("test_slips_logged_before_kinds_read_as_gates_and_the_channel_logs_a_slip_once", async () => {
  await anAskLoggedBeforeSlipsHadKindsReadsAsAGateWithItsKey();
  await theChannelLogsAChangeSlipButNotAToolSlipAndSettlesByKey();
  await aSlipPutUpAgainUnchangedIsLoggedOnceAndAChangedOneIsLoggedAgain();
});
