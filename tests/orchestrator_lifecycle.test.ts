/** What a human does to a feature beside its gates: retry what failed, cancel it, send finished work back. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { FLOWS_OFF, Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import {
  type Action,
  type Event,
  EventKind,
  Feature,
  Gate,
  inFlight,
  newEvent,
  newLimits,
  RETRIED,
  type RunAgent,
  State,
  step,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Latch as Signal, sleep } from "../src/std/aio.ts";
import {
  lobbyDeps,
  noWait,
  personalApp,
  startServer,
  tmpDir,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const SPEC = {
  title: "Export",
  userStories: [],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PASS = { findings: [], unverified: [], summary: "fine", verified: [] };
const task = (id: string, role: Role, file: string, dependsOn: string[] = []) => ({
  id,
  role,
  instruction: `do ${id}`,
  dependsOn: dependsOn,
  files: [file],
});
const API = task("api", Role.SOFTWARE_ENGINEER, "api.txt");
const UI = task("ui", Role.UI_ENGINEER, "ui.txt");
const changed = (files: string[], ok: boolean | null = null) => ({
  status: "changed",
  summary: `wrote ${files.join(", ")}`,
  files,
  ...(ok !== null && { checks: [{ name: "test", ok, output: "out" }] }),
});

const F = "F";
const done = (role: Role, output: unknown, taskId: string | null = null, costUsd = 1): Event =>
  newEvent(F, EventKind.AGENT_FINISHED, { role, taskId, output, costUsd });
const failed = (role: Role, taskId: string | null = null, costUsd = 0): Event =>
  newEvent(F, EventKind.AGENT_FAILED, { role, taskId, reason: "boom", costUsd });
const approve = (gate: Gate, taskId: string | null = null): Event =>
  newEvent(F, EventKind.APPROVED, { gate, taskId });
const RETRY = newEvent(F, EventKind.RETRY);
const START = newEvent(F, EventKind.REQUESTED, { request: "export", bypass: true });

/** Steps every event -> the feature and the last event's actions, as `kind role/gate task`. */
function walk(
  events: Event[],
  limits = newLimits(),
): { f: Feature; last: Action[]; did: string[] } {
  const f = new Feature(F);
  let last: Action[] = [];
  for (const e of events) last = step(f, e, limits);
  return { f, last, did: names(last) };
}
const names = (actions: Action[]): string[] =>
  actions.map((a) => {
    if (a.kind === "run_agent") return `run ${a.role} ${a.taskId ?? "-"}`;
    return a.kind === "ask_human" ? `ask ${a.gate} ${a.taskId ?? "-"}` : a.kind;
  });
const run = (actions: Action[], taskId: string | null = null): RunAgent =>
  actions.find(
    (a) => a.kind === "run_agent" && (taskId === null || a.taskId === taskId),
  ) as RunAgent;

const PLANNED = [
  START,
  done(Role.BUSINESS_ANALYST, SPEC),
  done(Role.TECH_LEAD, { tasks: [API, UI] }),
];

test("test_a_retry_puts_a_halted_feature_back_where_it_was_with_what_finished_after_the_halt", () => {
  // one of two coders fails: the feature halts, nothing is in flight, and the failed run is kept for a retry
  const halted = [...PLANNED, failed(Role.SOFTWARE_ENGINEER, "api", 0.5)];
  const one = walk(halted);
  assert.equal(one.f.state, State.HALTED);
  assert.equal(one.f.halted, "software-engineer failed: boom");
  assert.equal(one.f.costUsd, 2.5); // a failed run is paid for
  assert.deepEqual(inFlight(one.f), []);

  // the other coder ends after the halt: its change is not lost, the retry puts it to the human and runs only the failed one
  const late = [...halted, done(Role.UI_ENGINEER, changed(["ui.txt"]), "ui")];
  assert.match((walk(late).last[0] as { text: string }).text, /kept for \/retry F/);
  const back = walk([...late, RETRY]);
  assert.equal(back.f.state, State.EXECUTING);
  assert.equal(back.f.halted, "");
  assert.deepEqual(back.did, ["ask change ui", "run software-engineer api"]);
  assert.equal(back.f.costUsd, 3.5); // counted once
  assert.equal(run(back.last).instruction, `do api${RETRIED}`);
  assert.deepEqual(names(inFlight(back.f)), ["run software-engineer api"]);

  // both are started again when neither ended, and a second failure and retry does not say it twice
  const both = walk([...halted, RETRY]);
  assert.deepEqual(both.did, ["run software-engineer api", "run ui-engineer ui"]);
  const twice = walk([...halted, RETRY, failed(Role.SOFTWARE_ENGINEER, "api"), RETRY]);
  assert.equal(run(twice.last).instruction, `do api${RETRIED}`);

  // a rework that failed runs again without the undo of the rejected change (it would undo its own writes)
  const reject = newEvent(F, EventKind.REJECTED, {
    gate: Gate.CHANGE,
    taskId: "api",
    reason: "no",
  });
  const rework = [...PLANNED, done(Role.SOFTWARE_ENGINEER, changed(["api.txt"]), "api"), reject];
  assert.equal(run(walk(rework).last).undo, true);
  const redo = run(walk([...rework, failed(Role.SOFTWARE_ENGINEER, "api"), RETRY]).last, "api");
  assert.equal(redo.undo, false);
  assert.ok(redo.instruction.startsWith("Rework. Lead feedback: no"));

  // a run with no task (the spec, the plan) is retried too
  assert.deepEqual(walk([START, failed(Role.BUSINESS_ANALYST), RETRY]).did, [
    "run business-analyst -",
  ]);

  // what the human says goes to every agent that starts, also one the kept work leads to; with none, it is not lost in silence
  const say = newEvent(F, EventKind.RETRY, { reason: "use the old API" });
  const told = "\n\nThe human says, before you go on: use the old API";
  assert.equal(run(walk([...halted, say]).last, "api").instruction, `do api${RETRIED}${told}`);
  assert.equal(run(walk([...halted, say]).last, "ui").instruction, `do ui${RETRIED}${told}`);
  const costly = [START, done(Role.BUSINESS_ANALYST, SPEC, null, 99), say];
  assert.ok(run(walk(costly).last).instruction.endsWith(told));
  const gated = newEvent(F, EventKind.REQUESTED, { request: "export" });
  const asked = walk([gated, done(Role.BUSINESS_ANALYST, SPEC, null, 99), say]);
  assert.deepEqual(asked.did, ["notify", "ask spec -", "notify"]);

  // a retry of a feature that did not halt changes nothing
  assert.deepEqual(walk([...PLANNED, RETRY]).did, ["notify"]);
  assert.equal(walk([...PLANNED, RETRY]).f.state, State.EXECUTING);

  // a log that cannot be replayed cannot go on
  const broken = Feature.replay(F, [
    START,
    done(Role.BUSINESS_ANALYST, SPEC),
    done(Role.TECH_LEAD, { tasks: 1 }),
  ]);
  assert.equal(broken.state, State.HALTED);
  assert.equal(broken.stopped, null);
  step(broken, RETRY);
  assert.equal(broken.state, State.HALTED);
});

test("test_a_retry_over_the_cost_limit_keeps_the_paid_work_and_allows_that_much_again", () => {
  const limits = newLimits({ maxCostUsd: 10 });
  // exactly at the limit goes on; a cent past it halts, and the output that was paid for is kept
  const at = walk([START, done(Role.BUSINESS_ANALYST, SPEC, null, 10)], limits);
  assert.equal(at.f.state, State.PLANNING);
  const over = [START, done(Role.BUSINESS_ANALYST, SPEC, null, 10.01)];
  assert.equal(walk(over, limits).f.halted, "cost 10.01 USD over limit 10.00");
  const back = walk([...over, RETRY], limits);
  assert.equal(back.f.state, State.PLANNING); // the spec is not written again
  assert.deepEqual(back.did, ["notify", "run tech-lead -"]);
  assert.equal(back.f.budget?.toFixed(2), "20.01");

  // the new limit holds, and another retry raises it again
  const again = [...over, RETRY, done(Role.TECH_LEAD, { tasks: [API] }, null, 10.5)];
  assert.equal(walk(again, limits).f.halted, "cost 20.51 USD over limit 20.01");
  assert.deepEqual(walk([...again, RETRY], limits).did, ["notify", "run software-engineer api"]);

  // a limit the settings named is the feature's own, whatever the default is when its log is read again
  const named = newEvent(F, EventKind.REQUESTED, { request: "export", bypass: true, budget: 2 });
  const small = [named, done(Role.BUSINESS_ANALYST, SPEC, null, 3)];
  assert.equal(walk(small, limits).f.halted, "cost 3.00 USD over limit 2.00");
  const more = newEvent(F, EventKind.RETRY, { budget: 4 });
  assert.equal(walk([...small, more], limits).f.budget, 7);

  // a retry below the limit does not raise it
  assert.equal(walk([START, failed(Role.BUSINESS_ANALYST, null, 1), RETRY], limits).f.budget, null);
});

test("test_a_no_at_the_done_gate_that_says_what_to_change_starts_a_fix_round_whose_tasks_are_new_ones", () => {
  const only = [START, done(Role.BUSINESS_ANALYST, SPEC), done(Role.TECH_LEAD, { tasks: [API] })];
  const red = done(Role.SOFTWARE_ENGINEER, changed(["api.txt"], false), "api");
  const reviewed = [
    newEvent(F, EventKind.STAGING_READY),
    done(Role.QUALITY_ASSURANCE, PASS),
    done(Role.DEVOPS_ENGINEER, PASS),
  ];
  const atDone = [
    ...only,
    red,
    red, // both check rounds used
    done(Role.SOFTWARE_ENGINEER, changed(["api.txt"]), "api"),
    approve(Gate.CHANGE, "api"),
    ...reviewed,
  ];
  assert.equal(walk(atDone).f.state, State.DONE_GATE);
  const no = (reason: string, redo?: boolean) =>
    newEvent(F, EventKind.REJECTED, { gate: Gate.DONE, reason, ...(redo && { redo }) });

  // no word of what to change, and a log written before `redo`: the feature ends
  for (const e of [no("not today"), no("", true)]) {
    const { f, did } = walk([...atDone, e]);
    assert.equal(f.state, State.DECLINED);
    assert.deepEqual(did, ["notify", "drop_undo", "drop_worktree"]);
  }

  // with it the tech lead plans the fix and the worktree stays
  const sent = walk([...atDone, no("make the button blue", true)]);
  assert.equal(sent.f.state, State.PLANNING);
  assert.equal(sent.f.fixRound, 1);
  assert.deepEqual(sent.did, ["run tech-lead -"]);
  assert.ok(run(sent.last).instruction.endsWith(":\nmake the button blue"));

  // the fix plan names its task as the first round did: its undo, files and check rounds start anew
  const fix = [
    ...atDone,
    no("make the button blue", true),
    done(Role.TECH_LEAD, { tasks: [{ ...API, files: ["b.txt"] }] }),
  ];
  assert.deepEqual(walk(fix).did, ["drop_undo", "run software-engineer api"]);
  const redB = done(Role.SOFTWARE_ENGINEER, changed(["b.txt"], false), "api");
  assert.deepEqual(walk([...fix, redB]).did, ["run software-engineer api"]);
  const fixed = [
    ...fix,
    done(Role.SOFTWARE_ENGINEER, changed(["b.txt"]), "api"),
    approve(Gate.CHANGE, "api"),
  ];
  const { f } = walk(fixed);
  assert.deepEqual(
    [...f.shipped].map(([id, c]) => [id, c.files]),
    [
      ["api", ["api.txt"]],
      ["api (fix 1)", ["b.txt"]],
    ],
  );

  // QA is told what the human asked and is not told these are security findings
  const qa = run(walk([...fixed, reviewed[0]]).last).instruction;
  assert.ok(qa.includes("make the button blue") && qa.includes("ac1") && qa.includes("b.txt"), qa);
  assert.ok(!qa.includes("security"), qa);
});

/** Coders that write `<task>.txt`; `fail` names the ones whose next run fails, `hold` the ones that wait to be let go. */
class Coders extends FakeBrain {
  readonly fail = new Set<string>();
  readonly hold = new Map<string, Signal>();
  readonly began: string[] = [];
  private readonly repo: string;
  private readonly answers: unknown[];

  constructor(repo: string, ...answers: unknown[]) {
    super();
    this.repo = repo;
    this.answers = answers;
  }

  override async run(
    r: BrainRequest,
    _t?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const id = /^do (\w+)/.exec(r.instruction)?.[1];
    if (id === undefined) {
      const structured = this.answers.shift();
      return newBrainResult({ sessionId: "s", text: "", structured, costUsd: 0.1 });
    }
    const file = path.join(this.repo, `${id}.txt`);
    r.beforeWrite?.(file);
    writeFileSync(file, `${id} by the coder\n`, "utf-8");
    this.began.push(id);
    await this.hold.get(id)?.wait(signal);
    const bad = this.fail.delete(id);
    return newBrainResult({
      sessionId: `s-${id}`,
      text: "",
      structured: changed([`${id}.txt`]),
      costUsd: 0.2,
      ...(bad && { isError: true, error: "out of turns" }),
    });
  }
}

const until = async (what: string, ok: () => boolean) => {
  for (let n = 0; n < 500 && !ok(); n++) await sleep(10);
  assert.ok(ok(), what);
};

/** `answers`: what the roles that do not code answer after the spec, in order. */
function service(...answers: unknown[]) {
  const repo = tmpDir();
  const brain = new Coders(repo, SPEC, ...answers);
  const human = new FakeHumans();
  const store = new EventStore(path.join(tmpDir(), "events.db"));
  const repos = Object.fromEntries(Object.values(Role).map((r) => [r, repo]));
  const deps = { ...lobbyDeps(), sleep: noWait, limits: newLimits({ retryBackoffS: [] }) };
  const orch = new Orchestrator(store, brain, new InMemorySessionStore(), human, repos, deps);
  const text = (name: string) => {
    const p = path.join(repo, `${name}.txt`);
    return existsSync(p) ? readFileSync(p, "utf-8") : null;
  };
  return { repo, brain, human, store, orch, text, settings: deps.settings };
}

test("test_a_retry_runs_only_what_is_not_running_and_a_cancel_stops_the_agents_and_puts_back_what_no_one_approved", async () => {
  const { repo, brain, human, orch, text, settings } = service({ tasks: [API, UI] });
  writeFileSync(path.join(repo, "ui.txt"), "ui before\n", "utf-8");
  brain.fail.add("api");
  const release = new Signal();
  brain.hold.set("ui", release);
  const fid = await orch.startFeature("export", { bypass: true });
  await until("api failed", () => orch.feature(fid).state === State.HALTED);
  assert.ok(orch.feature(fid).costUsd > 0.39); // spec, plan and the failed run

  // ui is still at work: the retry starts api alone
  await orch.retry(fid);
  await until("api at its gate", () => orch.feature(fid).changes.has("api"));
  assert.deepEqual(
    brain.began.filter((x) => x === "ui"),
    ["ui"],
  );
  assert.deepEqual(
    brain.began.filter((x) => x === "api"),
    ["api", "api"],
  );
  assert.equal(orch.feature(fid).state, State.EXECUTING);
  await assert.rejects(orch.retry(fid), {
    message: `feature ${fid} is executing: nothing of it failed`,
  });

  // api is approved, ui is cut off mid-run: the cancel keeps the one and puts the other back
  await orch.decide(fid, true, { at: [Gate.CHANGE, "api"] });
  assert.equal(text("ui"), "ui by the coder\n");
  await orch.cancel(fid, "changed my mind");
  assert.equal(orch.running(fid), false);
  const f = orch.feature(fid);
  assert.equal(f.state, State.DECLINED);
  assert.equal(f.halted, "cancelled: changed my mind");
  assert.equal(text("api"), "api by the coder\n");
  assert.equal(text("ui"), "ui before\n");
  assert.ok(human.notices.some(([, t]) => t === "undecided work: ui.txt put back as before"));

  // it is over: neither a retry nor another cancel, and a restart starts nothing
  await assert.rejects(orch.cancel(fid), { message: `feature ${fid} is declined already` });
  await assert.rejects(orch.retry(fid), {
    message: `feature ${fid} is declined: nothing of it failed`,
  });
  await assert.rejects(orch.retry("nope"), { message: "no feature nope" });
  await assert.rejects(orch.cancel("nope"), { message: "no feature nope" });
  assert.equal(await orch.resume(), 0);
  settings.setFlows(false);
  await assert.rejects(orch.cancel(fid), { message: FLOWS_OFF });
  await assert.rejects(orch.retry(fid), { message: FLOWS_OFF });
});

test("test_a_change_at_its_gate_is_put_back_by_a_cancel_unless_someone_edited_it_and_a_halted_feature_can_be_cancelled", async () => {
  {
    const { repo, brain, human, orch, text } = service({ tasks: [API, UI] });
    const fid = await orch.startFeature("export", { bypass: true });
    await orch.waitIdle();
    assert.equal(orch.feature(fid).changes.size, 2);
    writeFileSync(path.join(repo, "ui.txt"), "mine\n", "utf-8"); // the human edited it since
    await orch.cancel(fid);
    assert.equal(orch.feature(fid).halted, "cancelled by the human");
    assert.equal(text("api"), null); // it did not exist before
    assert.equal(text("ui"), "mine\n");
    const said =
      "undecided work: api.txt put back as before; ui.txt left as is (changed after the coder's run)";
    assert.ok(
      human.notices.some(([, t]) => t === said),
      JSON.stringify(human.notices),
    );
    assert.equal(brain.began.length, 2);
  }
  {
    const { brain, orch, text } = service({ tasks: [API] });
    brain.fail.add("api");
    const fid = await orch.startFeature("export", { bypass: true });
    await orch.waitIdle();
    assert.equal(orch.feature(fid).state, State.HALTED);
    await orch.cancel(fid);
    assert.equal(orch.feature(fid).state, State.DECLINED);
    assert.equal(text("api"), null);
  }
});

test("test_a_reject_in_a_fix_round_puts_back_that_round_and_not_the_work_approved_before_under_the_same_task", async () => {
  // both rounds have a task `api` that writes api.txt
  const { repo, orch, text } = service({ tasks: [API] }, PASS, PASS, { tasks: [API] });
  const fid = await orch.startFeature("export", { bypass: true });
  await orch.waitIdle();
  await orch.decide(fid, true);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DONE_GATE);
  writeFileSync(path.join(repo, "api.txt"), "approved\n", "utf-8"); // what round 1 left, told apart
  await orch.decide(fid, false, { reason: "shorter" });
  await orch.waitIdle();
  assert.equal(orch.feature(fid).fixRound, 1);
  assert.equal(text("api"), "api by the coder\n");
  await orch.cancel(fid);
  assert.equal(text("api"), "approved\n");
});

test("test_the_commands_and_the_web_routes_retry_and_cancel_a_feature_and_say_why_they_cannot", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "", structured: null }));
  const { app, project } = personalApp(dir, brain);
  const say = async (line: string): Promise<string> => {
    const out: string[] = [];
    await project.commands.run(line, { ...WEB_OWNER_CALL, say: async (t) => void out.push(t) });
    return out.join("\n");
  };
  const srv = await startServer(app);
  try {
    assert.equal(
      await say("/retry"),
      "usage: /retry [<feature> [<what to do differently>]]; stopped: none",
    );
    assert.equal(await say("/cancel"), "usage: /cancel <feature> [<why>]");
    assert.match(await say("/retry deadbeef"), /no feature deadbeef/);

    // the spec run fails: the only stopped feature of the chat needs no id
    const halt = async (): Promise<string> => {
      const fid = await project.orch.startFeature("export", { chat: "" });
      await until("halted", () => project.orch.feature(fid).state === State.HALTED);
      return fid;
    };
    const fid = await halt();
    brain.queue(newBrainResult({ sessionId: "s", text: "", structured: SPEC }));
    assert.equal(await say("/retry"), `feature ${fid} goes on`);
    await project.orch.waitIdle();
    assert.equal(project.orch.feature(fid).state, State.SPEC_GATE);

    const post = async (what: string, reason = "", on = false): Promise<[number, unknown]> => {
      const r = await fetch(`${srv.url}/api/features/${what}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, on }),
      });
      return [r.status, await r.json()];
    };
    assert.deepEqual(await post(`${fid}/retry`), [
      409,
      { error: `feature ${fid} is spec_gate: nothing of it failed` },
    ]);
    // urgent: from a command or the Work pane, kept in its log, and only for a feature that goes on
    for (const line of ["/urgent", `/urgent ${fid} now`]) {
      assert.equal(await say(line), "usage: /urgent <feature> [off]");
    }
    assert.equal(await say(`/urgent ${fid}`), `feature ${fid} is urgent`);
    assert.equal(project.orch.feature(fid).urgent, true);
    assert.deepEqual(await post(`${fid}/urgent`), [200, { ok: true }]);
    assert.equal(project.orch.feature(fid).urgent, false);
    assert.deepEqual(await post(`${fid}/urgent`, "", true), [200, { ok: true }]);
    assert.equal(await say(`/urgent ${fid} off`), `feature ${fid} is not urgent`);

    assert.deepEqual(await post(`${fid}/cancel`, "not needed"), [200, { ok: true }]);
    assert.match(await say(`/urgent ${fid}`), /is declined already/);
    assert.equal(project.orch.feature(fid).halted, "cancelled: not needed");
    assert.deepEqual(await post("nope/cancel"), [409, { error: "no feature nope" }]);

    // the settings' limits: a feature keeps the cost limit it started with
    await say("/settings cost 3");
    brain.queue(newBrainResult({ sessionId: "s", text: "", structured: null }));
    const twice = await halt();
    await say("/settings cost default");
    assert.equal(project.orch.feature(twice).budget, 3);
    brain.queue(newBrainResult({ sessionId: "s", text: "", structured: SPEC }));
    assert.equal(await say(`/retry ${twice} keep it small`), `feature ${twice} goes on`);
    await project.orch.waitIdle();
    assert.match(brain.requests.at(-1)?.instruction ?? "", /before you go on: keep it small/);

    // the reason may be several words on the command line too
    const other = await project.orch.startFeature("again", { chat: "" });
    assert.equal(await say(`/cancel ${other} no longer wanted`), `feature ${other} cancelled`);
    assert.equal(project.orch.feature(other).halted, "cancelled: no longer wanted");
  } finally {
    await srv.close();
  }
});

test("test_the_agents_of_every_project_share_one_count_of_those_at_work_an_urgent_feature_goes_first_and_a_stopped_wait_starts_nothing", async () => {
  const root = tmpDir();
  let gate = new Signal();
  let atWork = 0;
  let most = 0;
  class Holding extends FakeBrain {
    override async run(
      r: BrainRequest,
      _t?: TraceListener,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      this.requests.push(r);
      atWork += 1;
      most = Math.max(most, atWork);
      try {
        await gate.wait(signal);
      } finally {
        atWork -= 1;
      }
      return newBrainResult({ sessionId: "s", text: "", structured: SPEC });
    }
  }
  const brain = new Holding();
  const { app, projects, project } = personalApp(root, brain);
  const srv = await startServer(app);
  try {
    const elsewhere = path.join(root, "other");
    mkdirSync(elsewhere);
    const other = projects.for("", elsewhere);
    project.settings.setParallel(1);
    const one = await project.orch.startFeature("first");
    await until("the first agent is at work", () => brain.requests.length === 1);
    const two = await other.orch.startFeature("second");
    const late = await project.orch.startFeature("late");
    const three = await other.orch.startFeature("third");
    const said = (fid: string) =>
      other.log
        .load(fid)
        .some((m) => m.type === "notify" && /waits its turn: at most 1 of/.test(m.text));
    await until("both say that they wait", () => said(two) && said(three));
    await other.orch.urgent(three, true); // ahead of the one that came before it, in another project
    assert.equal(brain.requests.length, 1);

    // one that waits is stopped: it never starts, and the next in line does
    assert.equal(other.orch.stopRun(two, Role.BUSINESS_ANALYST), true);
    await until("stopped", () => other.orch.feature(two).state === State.HALTED);
    const first = gate;
    gate = new Signal();
    first.set();
    await until("the third is at work", () => brain.requests.length === 2);
    assert.match(brain.requests[1]?.instruction ?? "", /^third/);
    assert.equal(project.orch.feature(one).state, State.SPEC_GATE);
    gate.set();
    await Promise.all([other.orch.waitIdle(), project.orch.waitIdle()]);
    assert.equal(other.orch.feature(three).state, State.SPEC_GATE);
    assert.equal(project.orch.feature(late).state, State.SPEC_GATE);
    assert.deepEqual([brain.requests.length, most], [3, 1]);
  } finally {
    gate.set();
    await srv.close();
  }
});
