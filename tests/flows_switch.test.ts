import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { type BrainRequest, type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { projectDir } from "../src/core/home.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Settings } from "../src/core/settings.ts";
import { Memory } from "../src/memory/index.ts";
import { FLOWS_OFF, Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { EventKind, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore, FeatureChats } from "../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { Routines } from "../src/reports/routines.ts";
import { routineCommand } from "../src/server/commands/inbox.ts";
import type { Project } from "../src/server/project.ts";
import { sleep } from "../src/std/aio.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import {
  lobbyDependencies,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const spec = (): BrainResult => newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "low",
  flow: "start",
  feature_id: "",
  approved: false,
  reason: "",
};

async function typed(project: Project, text: string): Promise<string> {
  const out: string[] = [];
  await project.commands.run(text, {
    ...WEB_OWNER_CALL,
    say: async (reply: string): Promise<void> => void out.push(reply),
  });
  return out.join("\n");
}

function orchOn(brain: FakeBrain, store = new EventStore()): [Orchestrator, Settings] {
  const deps = lobbyDependencies();
  const orch = new Orchestrator(
    store,
    brain,
    new InMemorySessionStore(),
    new FakeHumans(),
    {},
    { ...deps, links: new FeatureChats() },
  );
  return [orch, deps.settings];
}

test("test_the_flow_switch_is_off_by_default_round_trips_and_settings_flows_takes_on_or_off", async () => {
  {
    const settings = new Settings(path.join(temporaryFolder(), "s", "settings.json"));
    assert.equal(settings.flowsOn(), false);
    settings.setFlows(true);
    assert.equal(settings.flowsOn(), true);
    assert.equal(new Settings(path.join(temporaryFolder(), "s", "settings.json")).flowsOn(), false);
    assert.ok(settings.describe().endsWith("flows: feature flow on"));
    settings.setRoleModel("coder", "sonnet");
    assert.equal(settings.flowsOn(), true);
    settings.setFlows(false);
    assert.equal(settings.flowsOn(), false);
    assert.equal(settings.role("flows").model, null, "the key is no role's");
  }
  {
    const project = personalApp(temporaryFolder(), new FakeBrain()).project;
    assert.match(await typed(project, "/settings flows off"), /flows: feature flow off$/);
    assert.equal(project.settings.flowsOn(), false);
    assert.match(await typed(project, "/settings flows on"), /flows: feature flow on$/);
    assert.equal(project.settings.flowsOn(), true);
    assert.match(
      await typed(project, "/settings flows maybe"),
      /^usage: \/settings flows on \| off/,
    );
    assert.equal(project.settings.flowsOn(), true);
  }
});

test("test_while_the_flow_is_off_the_router_start_feature_decide_and_the_flow_commands_refuse", async () => {
  {
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s-dev", text: "done" }),
      newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE }),
      spec(),
    );
    const project = personalApp(temporaryFolder(), brain).project;
    project.settings.setFlows(false);
    await project.lobby.say("build a login API", { chat: "web:1" }).promise;
    await project.orch.waitIdle();
    assert.equal(project.orch.featureIds().length, 0);
    assert.equal(brain.requests.length, 1, "no router is asked: nothing it says could change");
    assert.ok(brain.requests[0].claudeCode, "the developer answered");
    project.settings.setFlows(true);
    await project.lobby.say("build a login API", { chat: "web:1" }).promise;
    await project.orch.waitIdle();
    assert.equal(project.orch.featureIds().length, 1, "back on: the router starts one again");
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
    const project = personalApp(temporaryFolder(), new FakeBrain()).project;
    project.settings.setFlows(false);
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
      assert.equal(await typed(project, line), FLOWS_OFF, line);
    }
    assert.match(await typed(project, "/approve abc123"), /flow is off/, "the general tools stay");
    project.settings.setFlows(true);
    assert.match(await typed(project, "/flow"), /^flows \(declared in /);
    assert.equal(await typed(project, "/delete"), "usage: /delete <feature id>");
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
    assert.equal(await orch.resume(), 1, "its log stayed: it is picked up");
    await orch.waitIdle();
    assert.equal(brain.requests.length, 1);
  }
  {
    const brain = new FakeBrain(spec());
    const store = new EventStore();
    const [orch, settings] = orchOn(brain, store);
    settings.setFlows(false);
    await orch.handle(newEvent("F1", EventKind.REQUESTED, { request: "r" }));
    await orch.waitIdle();
    assert.equal(brain.requests.length, 0, "no agent started");
    settings.setFlows(true);
    assert.equal(await orch.resume(), 1, "the log still says an agent was owed");
    await orch.waitIdle();
    assert.equal(brain.requests.length, 1);
    assert.equal(orch.feature("F1").state, State.SPEC_GATE);
  }
  {
    const repo = realpathSync.native(temporaryFolder());
    mkdirSync(repo, { recursive: true });
    const state = projectDir(repo);
    mkdirSync(state, { recursive: true });
    writeFileSync(path.join(state, "repo.txt"), repo);
    new EventStore(path.join(state, "events.db")).append(
      newEvent("F1", EventKind.REQUESTED, { request: "r" }),
    );
    const brain = new FakeBrain(spec());
    const { project } = personalApp(temporaryFolder(), brain, { repo });
    project.settings.setFlows(false);
    await typed(project, "/settings flows off");
    assert.equal(brain.requests.length, 0);
    await typed(project, "/settings flows on");
    await project.orch.waitIdle();
    assert.equal(brain.requests.length, 1);
    assert.equal(project.orch.feature("F1").state, State.SPEC_GATE);
  }
  {
    const store = new EventStore();
    store.append(newEvent("F1", EventKind.REQUESTED, { request: "r" }));
    const memory = new Memory(path.join(temporaryFolder(), "memory.db"), null);
    const deps = { ...lobbyDependencies(), memory };
    const orch = new Orchestrator(
      store,
      new FakeBrain(spec(), spec()),
      new InMemorySessionStore(),
      new FakeHumans(),
      {},
      { ...deps, links: new FeatureChats() },
    );
    const replayed = mock.method(memory.harness, "recordFeature");
    await orch.resume();
    await orch.waitIdle();
    const first = replayed.mock.callCount();
    assert.ok(first > 0, "a new graph is filled from the log, once");
    await orch.resume();
    assert.equal(replayed.mock.callCount(), first);
  }
});

test("test_a_cleanup_routine_is_refused_and_the_features_route_hides_old_features_while_the_flow_is_off", async () => {
  {
    const tmp = temporaryFolder();
    const brain = new FakeBrain();
    const notes: string[] = [];
    const [orch, settings] = orchOn(brain);
    const routines = new Routines(path.join(tmp, "routines.json"), tmp, brain, orch, {
      memory: null,
      links: new FeatureChats(),
      secrets: Secrets.inHome(temporaryFolder()),
      refusal: NEVER_REFUSED,
      notify: (note: string): number => notes.push(note),
    });
    settings.setFlows(false);
    await assert.rejects(routineCommand(routines, "cleanup weekly fri 17:00"), /flow is off/);
    assert.match(
      await routineCommand(routines, "report weekly fri 17:00"),
      /added/,
      "other kinds are unchanged",
    );
    settings.setFlows(true);
    await routineCommand(routines, "cleanup weekly fri 17:00");
    const rid = routines.status().find((r) => r.kind === "cleanup")?.id as string;
    settings.setFlows(false);
    await routineCommand(routines, `run ${rid}`);
    assert.equal(brain.requests.length, 0);
    assert.ok(notes.some((n) => n.includes("skipped") && n.includes("flow is off")));
  }
  {
    const brain = new FakeBrain(spec());
    const { app, project } = personalApp(temporaryFolder(), brain);
    const server = await startServer(app);
    try {
      await project.orch.startFeature("r");
      await project.orch.waitIdle();
      const list = async (): Promise<unknown[]> =>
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

async function until(what: string, ok: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!ok() && Date.now() < end) await sleep(10);
  assert.ok(ok(), what);
}

interface FrozenRun {
  orch: Orchestrator;
  human: FakeHumans;
  settings: ReturnType<typeof lobbyDependencies>["settings"];
  seen: (mark: string) => boolean;
}

async function frozenWhileRunning(brain: Parallel, red: boolean): Promise<FrozenRun> {
  const tmp = temporaryFolder();
  if (red) {
    mkdirSync(path.join(tmp, ".luxebots"), { recursive: true });
    const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "process.exit(1)"]);
    writeFileSync(path.join(tmp, CHECKS_FILE), `[checks.tests]\nrun = ${argv}\n`, "utf-8");
  }
  const deps = lobbyDependencies();
  const human = new FakeHumans();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    Object.fromEntries(Object.values(Role).map((r) => [r, tmp])),
    { ...deps, links: new FeatureChats() },
  );
  const req = { request: "r", bypass: true, model: null, effort: null };
  const seen = (mark: string): boolean => brain.requests.some((r) => r.instruction.includes(mark));
  try {
    await orch.handle(newEvent("F1", EventKind.REQUESTED, req));
    await until("both tasks run", () => seen("DO-API") && seen("DO-MODEL"));
    deps.settings.setFlows(false);
    brain.api.resolve();
    await until("api handled", () => orch.feature("F1").touched.has("api"));
    await sleep(30);
  } catch (error) {
    brain.release();
    throw error;
  }
  return { orch, human, settings: deps.settings, seen };
}

test("test_work_and_slips_dropped_while_off_run_and_are_raised_when_on_even_if_another_task_still_runs", async () => {
  {
    const brain = new Parallel();
    const { orch, settings, seen } = await frozenWhileRunning(brain, true);
    try {
      assert.ok(!seen("The repo's checks failed"), "the rework was dropped, not started");
      settings.setFlows(true);
      assert.ok((await orch.resume()) >= 1, "model still runs, yet the dropped rework goes on");
      await until("api rerun", () => seen("The repo's checks failed"));
    } finally {
      brain.release();
    }
    await orch.waitIdle();
  }
  {
    const brain = new Parallel();
    const { orch, human, settings } = await frozenWhileRunning(brain, false);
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
