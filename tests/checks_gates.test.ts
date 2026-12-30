import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Changes } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  planFromDict,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE, HoldRules } from "../src/core/flow.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import {
  type AskHuman,
  BringUpStaging,
  type DropUndo,
  EventKind,
  Feature,
  Gate,
  type Notify,
  newEvent,
  RunAgent,
  State,
  step,
  waitingGates,
} from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { Retro } from "../src/reports/retro.ts";
import { featureCommands } from "../src/server/commands/features.ts";
import { Commands } from "../src/server/commands/index.ts";
import { retroCommands } from "../src/server/commands/retro.ts";
import {
  answeringOf,
  contextFor,
  lobbyDeps,
  newLobby,
  tmpDir,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

const SPEC = {
  title: "Export",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  dependsOn: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct" };
const PASS_VERIFIED = { findings: [], unverified: [], summary: "correct", verified: [] };
const RED = [{ name: "tests", ok: false, output: "1 failed" }];
const GREEN = [{ name: "tests", ok: true, output: "2 passed" }];
const FLOW = '[flows.docs]\nabout = "docs only"\nsteps = ["code", "plan"]\ngates = ["done"]\n';

const result = (sessionId: string, structured: unknown): BrainResult =>
  newBrainResult({ sessionId, text: "", structured });

/**
 * A coder writes its files the way Claude Code's file tools do: the PreToolUse hook
 * (`before_write`) first, then the write, seen as a tool call.
 */
class Writing extends FakeBrain {
  private readonly repo: string;
  private readonly writes: Record<string, string>[];

  constructor(repo: string, writes: Record<string, string>[], ...results: BrainResult[]) {
    super(...results);
    this.repo = repo;
    this.writes = writes;
  }

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    if (request.beforeWrite) {
      const files = this.writes.shift() ?? {};
      for (const [i, [name, text]] of Object.entries(files).entries()) {
        const file = path.join(this.repo, name);
        request.beforeWrite(file);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text, "utf-8");
        trace?.(
          newTraceEvent({
            kind: "tool_use",
            text: "",
            tool: "Write",
            call: `w${i}`,
            input: { file_path: file },
          }),
        );
      }
    }
    return super.run(request, trace);
  }
}

const everyRole = (dir: string) => Object.fromEntries(Object.values(Role).map((r) => [r, dir]));

function changed(
  results: unknown[],
  files: string[] = [],
  auto = false,
  change: Record<string, unknown> = {},
) {
  const out = { ...CHANGE, ...change, files: [...files], checks: results };
  const payload = { role: Role.SOFTWARE_ENGINEER, taskId: "api", output: out, costUsd: 0.0 };
  return newEvent("F", EventKind.AGENT_FINISHED, { ...payload, auto });
}

function executing(): Feature {
  const plan = planFromDict({ tasks: [TASK] });
  return new Feature("F", { state: State.EXECUTING, plan, dispatched: new Set(["api"]) });
}

test("test_checks_gate_a_change_by_their_result_the_repos_opt_in_what_it_touches_and_the_flow", () => {
  {
    const f = executing();
    const [again] = step(f, changed(RED, ["api.py"])) as RunAgent[];
    assert.deepEqual(again, new RunAgent(Role.SOFTWARE_ENGINEER, again.instruction, "api"));
    assert.ok(again.instruction.includes("1 failed") && waitingGates(f).length === 0);
    step(f, changed(RED, ["test_api.py"]));
    let [ask] = step(f, changed(RED)) as AskHuman[]; // sent back twice already: now the human decides
    assert.ok(ask.gate === Gate.CHANGE && ask.text.includes("- tests: FAILED\n  1 failed"));
    // The slip names what every run of the task wrote, not only the last one.
    assert.deepEqual(f.changes.get("api")?.files, ["api.py", "test_api.py"]);
    assert.deepEqual(f.checkFailed, ["tests", "tests", "tests"]);

    // Sent back by the human: nothing waits (an approve now would pass the old change).
    const rejected = { gate: Gate.CHANGE, taskId: "api", reason: "no" };
    step(f, newEvent("F", EventKind.REJECTED, rejected));
    assert.deepEqual(waitingGates(f), []);
    [ask] = step(f, changed(GREEN)) as AskHuman[]; // green, but the repo did not opt in: the gate stays
    assert.ok(ask.gate === Gate.CHANGE && ask.text.endsWith("Checks:\n- tests: passed"));
  }
  {
    const f = executing();
    const [note, staging] = step(f, changed(GREEN, [], true)) as [Notify, BringUpStaging];
    assert.ok(note.text.includes("passed on its own"));
    assert.deepEqual(staging, new BringUpStaging());
    assert.deepEqual(f.decisions, [
      {
        gate: "change",
        taskId: "api",
        approved: true,
        reason: "checks passed: tests",
        by: "checks",
        role: Role.SOFTWARE_ENGINEER,
      },
    ]);
    // Nothing changed, or a check that could not run: a person looks.
    for (const event of [
      changed(GREEN, [], true, { status: "no_change" }),
      changed([{ name: "tests", ok: null, output: "could not run" }], [], true),
    ]) {
      const [ask] = step(executing(), event) as AskHuman[];
      assert.equal(ask.gate, Gate.CHANGE);
    }
  }
  {
    const rules = new HoldRules(["auth/", ".env*", "**/migrations/**"], 3);
    assert.deepEqual(
      rules.held(["auth/login.py", "web/.env.local", "migrations/001.sql", "api.py"]),
      [
        "touches auth/login.py (auth/)",
        "touches web/.env.local (.env*)", // a bare name: in any folder
        "touches migrations/001.sql (**/migrations/**)", // a leading **/: also at the root
        "changes 4 files (more than 3)",
      ],
    );
    assert.deepEqual(rules.held(["src/auth.py", "api.py"]), []); // auth/ is a folder from the root
    const dir = tmpDir();
    mkdirSync(path.join(dir, ".luxebots"));
    writeFileSync(path.join(dir, CHECKS_FILE), '[change_gate]\npaths = "auth/"\n', "utf-8");
    assert.throws(() => checks.load(dir), /change_gate\.paths/); // not each letter of a string

    // Green, and the repo lets green changes through: held all the same, with why.
    let f = executing();
    const marks = {
      held: ["touches auth/login.py (auth/)"],
      hints: ["adds tests: t/test_a.py (+3)"],
    };
    let [ask] = step(f, changed(GREEN, [], true, marks)) as AskHuman[];
    assert.ok(ask.gate === Gate.CHANGE && f.decisions.length === 0);
    assert.ok(
      ask.text.endsWith(
        "Look at these first (it would have passed on its own: checks passed: tests):\n" +
          "- touches auth/login.py (auth/)\n\nAlso:\n- adds tests: t/test_a.py (+3)",
      ),
    );
    // A flow that keeps no change gate: held too.
    f = executing();
    f.flow = "docs";
    f.gates = new Set([Gate.DONE]);
    [ask] = step(
      f,
      changed([], [], false, { held: ["changes 12 files (more than 10)"] }),
    ) as AskHuman[];
    assert.ok(
      ask.text.includes("it would have passed on its own: the docs flow keeps no change gate"),
    );
  }
  {
    const f = new Feature("F");
    const flow = { name: "hotfix", steps: ["plan", "code", "qa"], gates: ["plan", "done"] };
    const [plan] = step(
      f,
      newEvent("F", EventKind.REQUESTED, { request: "fix the 500", flow }),
    ) as RunAgent[];
    assert.ok(plan.role === Role.TECH_LEAD && plan.instruction.includes("fix the 500")); // no spec step
    const planned = { role: Role.TECH_LEAD, output: { tasks: [TASK] }, costUsd: 0.0 };
    const [ask0] = step(f, newEvent("F", EventKind.AGENT_FINISHED, planned)) as AskHuman[];
    assert.equal(ask0.gate, Gate.PLAN);
    step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.PLAN }));
    const [note, staging] = step(f, changed([])) as [Notify, BringUpStaging]; // no change gate
    assert.ok(note.text.includes("keeps no change gate"));
    assert.deepEqual(staging, new BringUpStaging());
    const [qa] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
    assert.equal(qa.role, Role.QUALITY_ASSURANCE);
    const bug = {
      title: "500",
      body: "x",
      priority: 1,
      confidence: 0.9,
      location: "api.py:3",
      kind: "service",
      owner: "software-engineer",
    };
    const found = { findings: [bug], unverified: [], summary: "broken" };
    const review = { role: Role.QUALITY_ASSURANCE, costUsd: 0.0 };
    // No bugs gate either: the fix round starts by itself.
    const [note2, , fix] = step(
      f,
      newEvent("F", EventKind.AGENT_FINISHED, { ...review, output: found }),
    ) as [Notify, DropUndo, RunAgent];
    assert.ok(note2.text.includes("keeps no bugs gate") && fix.taskId === "fix1-software-engineer");
    const fixed = {
      role: Role.SOFTWARE_ENGINEER,
      taskId: fix.taskId,
      costUsd: 0.0,
      output: { ...CHANGE, files: [] },
    };
    const after = step(f, newEvent("F", EventKind.AGENT_FINISHED, fixed));
    assert.deepEqual(after.at(-1), new BringUpStaging());
    step(f, newEvent("F", EventKind.STAGING_READY));
    const [done] = step(
      f,
      newEvent("F", EventKind.AGENT_FINISHED, { ...review, output: PASS }),
    ) as AskHuman[];
    assert.ok(done.gate === Gate.DONE && done.text.startsWith("QA passed.")); // no security step
    assert.deepEqual(
      f.decisions.map((d) => [d.gate, d.by]),
      [
        ["plan", "human"],
        ["change", "flow"],
        ["bugs", "flow"],
        ["change", "flow"],
      ],
    );

    // A check that could not run keeps the change gate, whatever the flow says.
    const g = executing();
    g.gates = new Set([Gate.DONE]);
    const [ask] = step(
      g,
      changed([{ name: "checks", ok: null, output: "edits the checks" }]),
    ) as AskHuman[];
    assert.equal(ask.gate, Gate.CHANGE);
    // A flow with no reviewer goes from the last approved change to the done gate.
    const h = executing();
    h.flow = "docs";
    h.steps = new Set(["plan", "code"]);
    step(h, changed([]));
    const [done2] = step(
      h,
      newEvent("F", EventKind.APPROVED, { gate: Gate.CHANGE, taskId: "api" }),
    ) as AskHuman[];
    assert.ok(done2.gate === Gate.DONE && done2.text.includes("The docs flow has no review"));
  }
});

function toml(repo: string, code: string, auto = false): void {
  mkdirSync(path.join(repo, ".luxebots"));
  const argv = JSON.stringify([NODE, "-e", code]);
  const text = `auto_approve_change = ${auto}\n[checks.tests]\nrun = ${argv}\n`;
  writeFileSync(path.join(repo, CHECKS_FILE), text, "utf-8");
}

test("test_a_feature_runs_the_repos_checks_leaves_its_record_starts_on_a_declared_flow_and_holds_a_change_to_a_held_path", async () => {
  {
    /**
     * Bypass feature in a repo that opted in: the coder's change passes its checks, so
     * the only gate left is done; deployed, the feature's record is a file in the repo.
     */
    const tmp = tmpDir();
    toml(tmp, "console.log('2 passed')", true);
    const res = (sessionId: string, structured: unknown) =>
      newBrainResult({ sessionId, text: "", structured, costUsd: 0.1 });
    const brain = new FakeBrain(
      res("s-ba", SPEC),
      res("s-plan", { tasks: [TASK] }),
      res("s-se", CHANGE),
      res("s-qa", PASS_VERIFIED),
      res("s-sec", PASS_VERIFIED),
    );
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      Object.fromEntries(Object.values(Role).map((r) => [r, tmp])),
      lobbyDeps(),
    );

    await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "export", bypass: true }));
    await orch.waitIdle();
    assert.deepEqual(human.asked, [["F7", Gate.DONE, null]]);
    assert.ok(brain.requests[3].instruction.includes("2 passed")); // QA reads what the checks said
    assert.equal(await orch.decide("F7", true), "done approved");
    await orch.waitIdle();
    assert.equal(orch.feature("F7").state, State.DEPLOYED);
    const text = readFileSync(path.join(tmp, "docs", "features", "F7.md"), "utf-8");
    assert.ok(text.startsWith("# Export\n") && text.includes("## Request\nexport"));
    assert.ok(text.includes("- `api` · software-engineer · api.py: api"));
    assert.ok(text.includes("- change (task api): approved by checks: checks passed: tests"));
    assert.ok(text.includes("- done: approved\n") && text.includes("checks: tests passed"));
  }
  {
    const tmp = tmpDir();
    mkdirSync(path.join(tmp, ".luxebots"));
    writeFileSync(path.join(tmp, CHECKS_FILE), FLOW, "utf-8");
    const brain = new FakeBrain(
      newBrainResult({
        sessionId: "s-plan",
        text: "",
        structured: { tasks: [TASK] },
        costUsd: 0.1,
      }),
      newBrainResult({ sessionId: "s-se", text: "", structured: CHANGE, costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const repos = Object.fromEntries(Object.values(Role).map((r) => [r, tmp]));
    const links = new Links();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      repos,
      {
        ...lobbyDeps(),
        links,
      },
    );
    const out: string[] = [];
    const say = async (_chat: string, text: string): Promise<void> => {
      out.push(text);
    };
    const reset = () => {};
    const develop = async (): Promise<void> => {};
    const sessions = new InMemorySessionStore();
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    const cmds = new Commands(
      [
        featureCommands(answeringOf(orch, lobby, human), contextFor(brain, human, orch), reset),
        retroCommands(
          orch,
          new Retro(orch, brain, tmp, new Changes(":memory:", tmp, tmp, new FakeChatHumans())),
          new Changes(":memory:", tmp, tmp, new FakeChatHumans()),
          null,
          develop,
        ),
      ],
      say,
    );
    const web = { ...WEB_OWNER_CALL, chat: "web:1" };

    await cmds.run("/flow", web);
    await cmds.run("/flow nope fix the README", web);
    await cmds.run("/flow docs fix the README", web);
    await orch.waitIdle();
    await cmds.run("/stats", web);

    assert.equal(out.length, 4);
    const [listed, refused, started] = out;
    assert.ok(listed.includes("- default (built in): spec → plan → code → qa → security"));
    assert.ok(listed.includes("- docs: plan → code; a human signs at done (docs only)"));
    assert.ok(refused.includes("no flow 'nope'") && refused.includes("docs"));
    const [f, ...rest] = orch.features();
    assert.equal(rest.length, 0);
    assert.ok(started.includes(f.id) && links.chat(f.id) === "web:1");
    assert.deepEqual(human.asked, [[f.id, Gate.DONE, null]]); // no spec, no review, one signature
  }
  {
    const tmp = tmpDir();
    mkdirSync(path.join(tmp, ".luxebots"));
    const argv = JSON.stringify([
      process.execPath.replaceAll("\\", "/"),
      "-e",
      "console.log('2 passed')",
    ]);
    const declared =
      `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n` +
      '[change_gate]\npaths = ["auth/"]\n';
    writeFileSync(path.join(tmp, CHECKS_FILE), declared, "utf-8");
    const brain = new Writing(
      tmp,
      [{ "auth/login.py": "token = 1  # noqa: S105\n" }],
      result("s-ba", SPEC),
      result("s-plan", { tasks: [{ ...TASK, files: ["auth/login.py"] }] }),
      result("s-se", CHANGE),
    );
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      everyRole(tmp),
      lobbyDeps(),
    );

    await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();

    assert.deepEqual(human.asked, [["F", Gate.CHANGE, "api"]]); // green and opted in, yet held
    const change = orch.feature("F").changes.get("api");
    assert.equal(change?.checks?.[0].ok, true);
    assert.deepEqual(change?.held, [
      "touches auth/login.py (auth/)",
      "silences a check: auth/login.py: token = 1  # noqa: S105",
    ]);
  }
});
