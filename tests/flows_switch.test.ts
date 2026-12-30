import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { type BrainRequest, type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { projectDir } from "../src/core/home.ts";
import { Settings } from "../src/core/settings.ts";
import { Memory } from "../src/memory/index.ts";
import { FLOWS_OFF, Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { EventKind, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import { Routines } from "../src/reports/routines.ts";
import { routineCommand } from "../src/server/commands/inbox.ts";
import type { Project } from "../src/server/project.ts";
import { sleep } from "../src/std/aio.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { lobbyDeps, personalApp, startServer, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const spec = () => newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "low",
  flow: "start",
  feature_id: "",
  approved: false,
  reason: "",
};

async function typed(p: Project, text: string): Promise<string> {
  const out: string[] = [];
  await p.commands.run(text, { ...WEB_OWNER_CALL, say: async (t) => void out.push(t) });
  return out.join("\n");
}

/** An orchestrator over `store` whose flow switch is the returned settings (on, as the helpers leave it). */
function orchOn(brain: FakeBrain, store = new EventStore()): [Orchestrator, Settings] {
  const deps = lobbyDeps();
  const orch = new Orchestrator(
    store,
    brain,
    new InMemorySessionStore(),
    new FakeHumans(),
    {},
    { ...deps, links: new Links() },
  );
  return [orch, deps.settings];
}

test("test_the_flow_switch_is_off_by_default_round_trips_and_settings_flows_takes_on_or_off", async () => {
  {
    const s = new Settings(path.join(tmpDir(), "s", "settings.json"));
    assert.equal(s.flowsOn(), false);
    s.setFlows(true);
    assert.equal(s.flowsOn(), true);
    assert.equal(new Settings(path.join(tmpDir(), "s", "settings.json")).flowsOn(), false);
    assert.ok(s.describe().endsWith("flows: feature flow on"));
    s.set("coder", "sonnet"); // a role override does not turn it off
    assert.equal(s.flowsOn(), true);
    s.setFlows(false);
    assert.equal(s.flowsOn(), false);
    assert.equal(s.role("flows").model, null); // the key is no role's
  }
  {
    const p = personalApp(tmpDir(), new FakeBrain()).project;
    assert.match(await typed(p, "/settings flows off"), /flows: feature flow off$/);
    assert.equal(p.settings.flowsOn(), false);
    assert.match(await typed(p, "/settings flows on"), /flows: feature flow on$/);
    assert.equal(p.settings.flowsOn(), true);
    assert.match(await typed(p, "/settings flows maybe"), /^usage: \/settings flows on \| off/);
    assert.equal(p.settings.flowsOn(), true);
  }
});

test("test_while_the_flow_is_off_the_router_start_feature_decide_and_the_flow_commands_refuse", async () => {
  {
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
      newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE }),
      spec(),
    );
    const p = personalApp(tmpDir(), brain).project;
    p.settings.setFlows(false);
    await p.lobby.say("build a login API", { chat: "web:1" }).promise;
    await p.orch.waitIdle();
    assert.equal(p.orch.featureIds().length, 0);
    assert.ok(brain.requests[1].claudeCode); // the developer answered
    p.settings.setFlows(true);
    await p.lobby.say("build a login API", { chat: "web:1" }).promise;
    await p.orch.waitIdle();
    assert.equal(p.orch.featureIds().length, 1); // back on: the router starts one again
  }
  {
    const [orch, settings] = orchOn(new FakeBrain(spec()));
    settings.setFlows(false);
    await assert.rejects(
      orch.startFeature("r"),
      (e) => e instanceof InvalidValueError && e.message.includes("/settings flows on"),
    );
    assert.equal(orch.featureIds().length, 0);
    settings.setFlows(true);
    await orch.startFeature("r");
    await orch.waitIdle();
    assert.equal(orch.featureIds().length, 1);
  }
  {
    const [orch, settings] = orchOn(new FakeBrain(spec(), spec()));
    const fid = await orch.startFeature("r");
    await orch.waitIdle();
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    settings.setFlows(false);
    await assert.rejects(orch.decide(fid, true), { message: FLOWS_OFF });
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    settings.setFlows(true);
    const note = await orch.decide(fid, false, { reason: "shorter" });
    assert.ok(note);
  }
  {
    const p = personalApp(tmpDir(), new FakeBrain()).project;
    p.settings.setFlows(false);
    for (const line of [
      "/flow",
      "/flow default build it",
      "/delete",
      "/delete abc123",
      "/retry",
      "/cancel abc123",
      "/urgent abc123",
      "/fix abc123",
    ]) {
      assert.equal(await typed(p, line), FLOWS_OFF, line);
    }
    assert.match(await typed(p, "/approve abc123"), /flow is off/); // the general tools stay
    p.settings.setFlows(true);
    assert.match(await typed(p, "/flow"), /^flows \(declared in /);
    assert.equal(await typed(p, "/delete"), "usage: /delete <feature id>");
  }
});

test("test_nothing_starts_while_the_flow_is_off_and_turning_it_on_picks_up_cut_off_work_without_replaying_the_memory", async () => {
  {
    const brain = new FakeBrain(spec());
    const store = new EventStore();
    store.append(newEvent("F1", EventKind.REQUESTED, { request: "r" }));
    const [orch, settings] = orchOn(brain, store);
    settings.setFlows(false);
    assert.equal(await orch.resume(), 0);
    await orch.waitIdle();
    assert.equal(brain.requests.length, 0);
    settings.setFlows(true);
    assert.equal(await orch.resume(), 1); // its log stayed: it is picked up
    await orch.waitIdle();
    assert.equal(brain.requests.length, 1);
  }
  {
    const brain = new FakeBrain(spec());
    const store = new EventStore();
    const [orch, settings] = orchOn(brain, store);
    settings.setFlows(false);
    await orch.handle(newEvent("F1", EventKind.REQUESTED, { request: "r" })); // as a feature running when it went off
    await orch.waitIdle();
    assert.equal(brain.requests.length, 0); // no agent started
    settings.setFlows(true);
    assert.equal(await orch.resume(), 1); // the log still says an agent was owed
    await orch.waitIdle();
    assert.equal(brain.requests.length, 1);
    assert.equal(orch.feature("F1").state, State.SPEC_GATE);
  }
  {
    const repo = realpathSync.native(tmpDir());
    mkdirSync(repo, { recursive: true });
    const state = projectDir(repo);
    mkdirSync(state, { recursive: true });
    writeFileSync(path.join(state, "repo.txt"), repo);
    new EventStore(path.join(state, "events.db")).append(
      newEvent("F1", EventKind.REQUESTED, { request: "r" }),
    ); // asked for, nothing done: the server stopped here
    const brain = new FakeBrain(spec());
    const { project } = personalApp(tmpDir(), brain, { repo });
    project.settings.setFlows(false);
    await typed(project, "/settings flows off"); // already off: nothing to pick up
    assert.equal(brain.requests.length, 0);
    await typed(project, "/settings flows on");
    await project.orch.waitIdle();
    assert.equal(brain.requests.length, 1);
    assert.equal(project.orch.feature("F1").state, State.SPEC_GATE);
  }
  {
    const store = new EventStore();
    store.append(newEvent("F1", EventKind.REQUESTED, { request: "r" }));
    const memory = new Memory(path.join(tmpDir(), "memory.db"), null);
    const deps = { ...lobbyDeps(), memory };
    const orch = new Orchestrator(
      store,
      new FakeBrain(spec(), spec()),
      new InMemorySessionStore(),
      new FakeHumans(),
      {},
      { ...deps, links: new Links() },
    );
    const replayed = mock.method(memory.harness, "feature");
    await orch.resume();
    await orch.waitIdle();
    const first = replayed.mock.callCount();
    assert.ok(first > 0); // a new graph is filled from the log, once
    await orch.resume();
    assert.equal(replayed.mock.callCount(), first);
  }
});

test("test_a_cleanup_routine_is_refused_and_the_features_route_hides_old_features_while_the_flow_is_off", async () => {
  {
    const tmp = tmpDir();
    const brain = new FakeBrain();
    const notes: string[] = [];
    const [orch, settings] = orchOn(brain);
    const rs = new Routines(path.join(tmp, "routines.json"), tmp, brain, orch, {
      memory: null,
      links: new Links(),
      notify: (t) => notes.push(t),
    });
    settings.setFlows(false);
    await assert.rejects(routineCommand(rs, "cleanup weekly fri 17:00"), /flow is off/);
    assert.match(await routineCommand(rs, "report weekly fri 17:00"), /added/); // other kinds are unchanged
    settings.setFlows(true);
    await routineCommand(rs, "cleanup weekly fri 17:00");
    const rid = rs.status().find((r) => r.kind === "cleanup")?.id as string;
    settings.setFlows(false);
    await routineCommand(rs, `run ${rid}`); // what the clock would run
    assert.equal(brain.requests.length, 0);
    assert.ok(notes.some((n) => n.includes("skipped") && n.includes("flow is off")));
  }
  {
    const brain = new FakeBrain(spec());
    const { app, project } = personalApp(tmpDir(), brain);
    const server = await startServer(app);
    try {
      await project.orch.startFeature("r");
      await project.orch.waitIdle();
      const list = async () =>
        (await (await fetch(`${server.url}/api/features`)).json()) as unknown[];
      assert.equal((await list()).length, 1);
      project.settings.setFlows(false);
      assert.deepEqual(await list(), []);
      project.settings.setFlows(true);
      assert.equal((await list()).length, 1);
    } finally {
      await server.close();
    }
  }
});

const reply = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s", text: "", structured });

/**
 * Runs a plan of two parallel tasks; `api` and `model` finish when their gates open. A test
 * that fails must `release` both: a run left waiting keeps its agent's watchdog (and so the
 * test process) alive for its idle limit.
 */
class Parallel extends FakeBrain {
  readonly api = Promise.withResolvers<void>();
  readonly model = Promise.withResolvers<void>();

  release(): void {
    this.api.resolve();
    this.model.resolve();
  }

  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    const i = request.instruction;
    const done = { status: "changed", summary: "s" };
    if (i.includes("The repo's checks failed")) return reply(done);
    if (i.includes("DO-API")) {
      await this.api.promise;
      return reply(done);
    }
    if (i.includes("DO-MODEL")) {
      await this.model.promise;
      return reply(done);
    }
    return reply(i.includes("Plan the approved spec") ? PARALLEL : SPEC);
  }
}
const PARALLEL = {
  tasks: [
    {
      id: "api",
      role: "software-engineer",
      instruction: "DO-API",
      dependsOn: [],
      files: ["a.py"],
    },
    { id: "model", role: "ai-engineer", instruction: "DO-MODEL", dependsOn: [], files: ["m.py"] },
  ],
};

/** Waits for `ok` up to 20 s of wall time (a loaded machine runs the agents slowly), then asserts it. */
async function until(what: string, ok: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!ok() && Date.now() < end) await sleep(10);
  assert.ok(ok(), what);
}

/**
 * Two tasks run; the flow goes off; `api` finishes (its follow-up is dropped) while `model`
 * still runs. `red`: the repo declares a check that fails, so a change goes back to its coder.
 */
async function frozenWhileRunning(brain: Parallel, red: boolean) {
  const tmp = tmpDir();
  if (red) {
    mkdirSync(path.join(tmp, ".luxebots"), { recursive: true });
    const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "process.exit(1)"]);
    writeFileSync(path.join(tmp, CHECKS_FILE), `[checks.tests]\nrun = ${argv}\n`, "utf-8");
  }
  const deps = lobbyDeps();
  const human = new FakeHumans();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    Object.fromEntries(Object.values(Role).map((r) => [r, tmp])),
    { ...deps, links: new Links() },
  );
  const req = { request: "r", bypass: true, model: null, effort: null };
  const seen = (mark: string) => brain.requests.some((r) => r.instruction.includes(mark));
  try {
    await orch.handle(newEvent("F1", EventKind.REQUESTED, req));
    await until("both tasks run", () => seen("DO-API") && seen("DO-MODEL"));
    deps.settings.setFlows(false);
    brain.api.resolve();
    await until("api handled", () => orch.feature("F1").touched.has("api"));
    await sleep(30); // its follow-up reached execute
  } catch (e) {
    brain.release();
    throw e;
  }
  return { orch, human, settings: deps.settings, seen };
}

test("test_work_and_slips_dropped_while_off_run_and_are_raised_when_on_even_if_another_task_still_runs", async () => {
  {
    const brain = new Parallel();
    const { orch, settings, seen } = await frozenWhileRunning(brain, true);
    try {
      assert.ok(!seen("The repo's checks failed")); // the rework was dropped, not started
      settings.setFlows(true);
      assert.ok((await orch.resume()) >= 1); // model still runs, yet the dropped rework goes on
      await until("api rerun", () => seen("The repo's checks failed"));
    } finally {
      brain.release();
    }
    await orch.waitIdle();
  }
  {
    const brain = new Parallel();
    const { orch, human, settings } = await frozenWhileRunning(brain, false); // no check: a human decides
    try {
      assert.deepEqual(human.asked, []);
      settings.setFlows(true);
      await orch.resume();
      assert.deepEqual(human.asked, [["F1", "change", "api"]]);
    } finally {
      brain.release();
    }
    await orch.waitIdle();
  }
});
