import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { newBrainResult } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import type { ChannelMessage, SlipsBody } from "../src/core/wire.ts";
import { FLOWS_OFF } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Project } from "../src/server/project.ts";
import { Channels } from "../src/server/project.ts";
import { answer, asking, listSlips } from "../src/server/slips.ts";
import type { Queue } from "../src/std/aio.ts";
import { personalApp, startServer, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const spec = () => newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });

/** A personal app whose developer is a `Writer`, with a feature waiting at its spec gate in the chat. */
async function waiting() {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new ScriptedWriter(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  brain.script = null; // the feature's agents take scripted results
  brain.queue(spec());
  const fid = await project.orch.startFeature("build it", { chat: CHAT });
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
  brain.script = {};
  return { app, project, brain, fid, repo };
}

/** The chat's developer writes `a.txt`: a change waits for its decision. */
async function leave(p: Project, brain: ScriptedWriter): Promise<string> {
  brain.script = { "a.txt": "x\n" };
  await p.lobby.say("go", { chat: CHAT }).promise;
  await p.orch.waitIdle();
  const key = asking(p, CHAT).change;
  assert.ok(key);
  return key;
}

async function typed(p: Project, text: string, chat = CHAT): Promise<string> {
  const out: string[] = [];
  await p.commands.run(text, { ...WEB_OWNER_CALL, chat, say: async (t) => void out.push(t) });
  return out.join("\n");
}

const post = (url: string, body: unknown) =>
  fetch(`${url}/api/slips/answer`, { method: "POST", body: JSON.stringify(body) });

/** What the subscribers have been sent so far. */
async function drain(q: Queue<ChannelMessage>): Promise<ChannelMessage[]> {
  const out: ChannelMessage[] = [];
  while (!q.empty()) out.push(await q.get());
  return out;
}

test("test_asks_list_each_gate_and_change_and_the_funnel_answers_each_once_with_the_flow_on_or_off", async () => {
  {
    // asks lists each gate and change and the route answers each once
    freshHome();
    const { app, project, brain, fid } = await waiting();
    const key = await leave(project, brain);
    const server = await startServer(app);
    try {
      const list = async () =>
        ((await (await fetch(`${server.url}/api/slips`)).json()) as SlipsBody).slips;
      const [gate, change] = await list();
      assert.deepEqual(
        [gate.kind, gate.key, gate.channel, gate.gate],
        ["gate", "gate:spec:", fid, "spec"],
      );
      assert.deepEqual([change.kind, change.key, change.channel], ["change", key, CHAT]);
      assert.match(change.text, /^Change #1: 1 file/);

      const bad = await post(server.url, { channel: CHAT, key });
      assert.equal(bad.status, 400); // approved is missing
      const kept = await post(server.url, { channel: CHAT, key, approved: true });
      assert.equal(kept.status, 200);
      assert.deepEqual(await kept.json(), { note: "change #1 approved" });
      const late = await post(server.url, { channel: CHAT, key, approved: true });
      assert.equal(late.status, 409); // first answer won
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
  {
    // the funnel sends a gate to the flow and a change to the lobby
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
        [fid, "gate:spec:", false], // a gate's answer carries its key
        [CHAT, key, true],
      ],
    );
  }
  {
    // with the flow off a gate is refused and a change is still answered
    freshHome();
    const { app, project, brain, fid } = await waiting();
    const key = await leave(project, brain);
    project.settings.setFlows(false);
    assert.deepEqual(await answer(project, fid, "gate:spec:", { approved: true }), {
      error: FLOWS_OFF,
      status: 409,
    });
    assert.deepEqual(
      listSlips(project).map((a) => a.kind),
      ["change"],
    ); // no gate listed
    const server = await startServer(app);
    try {
      const kept = await post(server.url, { channel: CHAT, key, approved: true });
      assert.deepEqual(await kept.json(), { note: "change #1 approved" });
    } finally {
      await server.close();
    }
    // answered once: the same key again is still the lobby's, never read as a feature's change gate
    const again = await answer(project, CHAT, key, { approved: true });
    assert.ok("error" in again && again.status === 409 && again.error !== FLOWS_OFF);
  }
});

test("test_approve_and_reject_with_no_id_take_the_waiting_call_then_the_change_then_the_gate", async () => {
  {
    // approve and reject with no id take the chats change before its gate
    freshHome();
    const { project, brain, fid } = await waiting();
    await leave(project, brain);
    assert.equal(await typed(project, "/approve"), "change #1 approved"); // the change, not the gate
    assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
    brain.script = null;
    brain.queue(spec());
    assert.equal(
      await typed(project, "/reject tighten it"),
      `feature ${fid} spec rejected: tighten it`,
    );
    await project.orch.waitIdle();
    assert.equal(project.orch.feature(fid).state, State.SPEC_GATE); // the rerun is waiting again
  }
  {
    // a reject with words and no id reads them as the reason and redoes the change
    freshHome();
    const { project, brain, repo } = await waiting();
    await leave(project, brain);
    const said = await typed(project, "/reject make it smaller");
    assert.match(said, /^change #1 rejected: make it smaller; put back: a\.txt$/);
    await project.orch.waitIdle();
    assert.ok(!existsSync(path.join(repo, "a.txt")));
    assert.match(brain.asked.at(-1) ?? "", /sent your change back: make it smaller\./);
  }
  {
    // approve with no id takes a waiting tool call first then the change then the gate
    freshHome();
    const { project, fid } = await waiting();
    const calls: string[] = [];
    let up: { tool: string | null; change: string | null } = { tool: "tool:7", change: "change:2" };
    mock.method(project.approvals, "asking", () => up.tool);
    mock.method(project.changes, "asking", () => up.change);
    mock.method(
      project.lobby,
      "answerSlip",
      (_chat: string, key: string, a: { approved: boolean; reason: string }) => {
        calls.push(`${key} ${a.approved} ${a.reason}`);
        return `answered ${key}`;
      },
    );
    assert.equal(await typed(project, "/approve"), "answered tool:7");
    assert.equal(await typed(project, "/reject no way"), "answered tool:7");
    up = { tool: null, change: "change:2" };
    assert.equal(await typed(project, "/approve"), "answered change:2");
    assert.equal(await typed(project, "/approve change:2"), "answered change:2"); // named: same
    up = { tool: null, change: null };
    mock.method(project.orch, "decide", async () => "spec approved");
    assert.equal(await typed(project, "/approve"), `feature ${fid} spec approved`);
    assert.deepEqual(calls, [
      "tool:7 true ",
      "tool:7 false no way",
      "change:2 true ",
      "change:2 true ",
    ]);
    mock.restoreAll();
  }
  {
    // approve with a word that is no id does not approve the one waiting gate
    freshHome();
    const { project, fid } = await waiting();
    assert.equal(await typed(project, "/approve typo"), "feature typo is not waiting at a gate");
    assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
    assert.match(await typed(project, "/approve typo", ""), /^feature typo is not waiting/); // unlinked chat too
  }
  {
    // approve with a word that is no id names what it would answer while a change waits
    freshHome();
    const { project, brain, fid } = await waiting();
    const key = await leave(project, brain);
    const said = `nothing named typo; \`/approve\` alone answers ${key}`;
    assert.equal(await typed(project, "/approve typo"), said);
    project.settings.setFlows(false); // not a question about the flow, whatever its switch says
    assert.equal(await typed(project, "/approve typo"), said);
    project.settings.setFlows(true);
    assert.equal(asking(project, CHAT).change, key); // nothing was answered
    assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);
  }
});

test("test_slips_logged_before_kinds_read_as_gates_and_the_channel_logs_a_slip_once", async () => {
  {
    // an ask logged before slips had kinds reads as a gate with its key
    freshHome();
    const log = new UiLog();
    log.append("f1", { type: "ask", feature_id: "f1", gate: "change", text: "t", taskId: "api" });
    log.append("f1", { type: "ask", feature_id: "f1", gate: "spec", text: "s", taskId: null });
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
  {
    // the channel logs a change slip but not a tool slip and settles by key
    freshHome();
    const log = new UiLog();
    const channels = new Channels(log);
    const seen = channels.subscribe();
    channels.slip(CHAT, "change", "change:1", "a change", { id: 1 });
    channels.slip(CHAT, "tool", "tool:9", "Bash: ls", { tool: "Bash" });
    channels.settle(CHAT, "change", "change:1", true);
    channels.settle(CHAT, "tool", "tool:9", null);
    const logged = log.load(CHAT);
    assert.equal(logged.length, 1); // the tool slip lives only in the run that asked
    assert.deepEqual(
      logged.map((m) => m.type === "ask" && [m.kind, m.key, m.gate, m.channel]),
      [["change", "change:1", null, CHAT]],
    );
    const sent = await drain(seen); // every one went to the subscribers
    assert.deepEqual(
      sent.map((m) =>
        m.type === "ask"
          ? [m.kind, m.key]
          : m.type === "decision"
            ? [m.type, m.key, m.approved]
            : [],
      ),
      [
        ["change", "change:1"],
        ["tool", "tool:9"],
        ["decision", "change:1", true],
        ["decision", "tool:9", false],
      ],
    );
    const gone = sent[3];
    assert.ok(gone.type === "decision" && gone.withdrawn === true && gone.kind === "tool");
  }
  {
    // a slip put up again unchanged is logged once and a changed one is logged again
    freshHome();
    const { project, brain } = await waiting();
    const seen = project.channels.subscribe();
    await leave(project, brain);
    const changeAsks = () =>
      project.log.load(CHAT).filter((m) => m.type === "ask" && m.kind === "change");
    assert.equal(changeAsks().length, 1);
    brain.script = {}; // a turn that leaves the change as it was
    brain.cost = 0.25; // and costs money: the cost is not part of the slip
    await project.lobby.say("just a question", { chat: CHAT }).promise;
    await project.orch.waitIdle();
    assert.equal(changeAsks().length, 1); // the same slip is not logged twice
    brain.script = { "b.txt": "y\n" }; // one more file: another slip
    await project.lobby.say("more", { chat: CHAT }).promise;
    await project.orch.waitIdle();
    assert.equal(changeAsks().length, 2);
    const live = (await drain(seen)).filter((m) => m.type === "ask" && m.kind === "change");
    assert.equal(live.length, 3); // the surfaces got each one, to replace it by key
    assert.equal(new Set(live.map((m) => m.type === "ask" && m.key)).size, 1);
  }
});
