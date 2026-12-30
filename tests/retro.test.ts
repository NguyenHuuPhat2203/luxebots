import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DeveloperAgent } from "../src/agents/lobby_agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import {
  BugKind,
  type Finding,
  newAgentTask,
  newBrainResult,
  Role,
  type Toolkit,
} from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import type { Memory } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Feature, Gate, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { evidence, Retro } from "../src/reports/retro.ts";
import { compute, render } from "../src/reports/stats.ts";
import { Commands } from "../src/server/commands/index.ts";
import { retroCommands } from "../src/server/commands/retro.ts";
import { ASK } from "../src/server/editor/tools.ts";
import { lobbyDeps, newLobby, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";
import { CHAT, nodeCommandJson, writerLobby } from "./support/writer.ts";

const finding = (title: string, priority: number): Finding => ({
  title,
  body: "",
  priority,
  confidence: 0.9,
  location: "a.ts:1",
  kind: BugKind.SERVICE,
  owner: Role.SOFTWARE_ENGINEER,
});

const review = (...findings: Finding[]) => ({
  findings,
  unverified: [],
  summary: "",
  verified: [],
});

test("test_evidence_and_a_report_name_what_went_wrong_and_the_pick_goes_to_the_developer", async () => {
  // evidence names a review finding a failed check and a halt
  const f = new Feature("f1", {
    reports: [
      [Role.TECH_LEAD, review(finding("No test for export", 1))],
      [Role.SOFTWARE_ENGINEER, review(finding("No test for export", 2))], // the same finding, said again
    ],
    checkFailed: ["tests", "lint", "tests"],
    state: State.HALTED,
    halted: "out of budget",
  });
  assert.deepEqual(evidence([f]), [
    "f1 · software-engineer found (P2): No test for export",
    "f1 · check `tests` failed 2x on a coder's change",
    "f1 · check `lint` failed 1x on a coder's change",
    "f1 · halted: out of budget",
  ]);
  // a report with too little to compare says so without asking the model
  const brain = new FakeBrain();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeChatHumans(),
    {},
    lobbyDeps(),
  );
  const tmp = tmpDir();
  const changes = new Changes(":memory:", tmp, tmp, new FakeChatHumans());
  const said = await new Retro(orch, brain, tmp, changes).report();
  assert.equal(
    said,
    "retro: nothing to compare yet (0 event in 0 features and 0 changes). It reads reject reasons," +
      " review findings, failed checks and halts.",
  );
  assert.equal(brain.requests.length, 0);
  // retro groups what went wrong and the pick goes to the developer
  {
    const tmp = tmpDir();
    const pattern = {
      problem: "Criteria cannot be tested",
      seen: 2,
      kind: "rule",
      proposal: "Write every acceptance criterion as Given/When/Then.",
    };
    const brain = new FakeBrain(
      newBrainResult({
        sessionId: "s",
        text: "",
        structured: { patterns: [pattern] },
        costUsd: 0.002,
      }),
      newBrainResult({ sessionId: "s-dev", text: "draft" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    );
    const settings = new Settings(path.join(tmp, "settings.json"));
    settings.set("review", "opus");
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const store = new EventStore();
    for (const [fid, why] of [
      ["f1", "criteria are not testable"],
      ["f2", "cannot test these criteria"],
    ]) {
      store.append(newEvent(fid, EventKind.REQUESTED, { request: "r" }));
      const finished = { role: Role.BUSINESS_ANALYST, output: SPEC, costUsd: 0.0 };
      store.append(newEvent(fid, EventKind.AGENT_FINISHED, finished));
      store.append(newEvent(fid, EventKind.REJECTED, { gate: Gate.SPEC, reason: why }));
    }
    const orch = new Orchestrator(store, brain, sessions, human, {}, { ...lobbyDeps(), settings });
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDeps(),
      settings,
      cwd: tmp,
    });
    const out: string[] = [];
    const say = async (_chat: string, text: string): Promise<void> => {
      out.push(text);
    };
    const develop = async (chat: string, text: string, kit: Toolkit | null) => {
      await lobby.develop(text, { chat, kit }).promise;
    };
    const changes = new Changes(":memory:", tmp, tmp, new FakeChatHumans());
    const retro = new Retro(orch, brain, tmp, changes);
    const cmds = new Commands([retroCommands(orch, retro, changes, null, develop)], say);
    const web = { ...WEB_OWNER_CALL, chat: "web:1" };

    await cmds.run("/retro apply 1", web);
    assert.ok((out.at(-1) as string).includes("run /retro first"));
    await cmds.run("/retro", web);
    await cmds.run("/retro apply 1", web);
    await cmds.run("/learn how we run the tests", web);

    assert.deepEqual(evidence(orch.features()), [
      "f1 · a human rejected the spec gate: criteria are not testable",
      "f2 · a human rejected the spec gate: cannot test these criteria",
    ]);
    const [asked, applied, learned] = brain.requests;
    assert.ok(asked.instruction.includes("f1 · a human rejected") && asked.tools.length === 0);
    assert.ok(out.some((t) => t.includes("1. [rule · seen 2x] Criteria cannot be tested")));
    // The pick and /learn are turns of this chat's developer: no router, its own session.
    assert.ok(
      applied.instruction.includes("Given/When/Then") && applied.instruction.includes("CLAUDE.md"),
    );
    assert.ok(
      learned.instruction.includes(".claude/skills/") &&
        learned.instruction.includes("how we run the tests"),
    );
    assert.equal(learned.sessionId, "s-dev");
    assert.equal(sessions.get("web:1", Role.SOFTWARE_ENGINEER), "s-dev");
    // /settings review opus: the reviewer is not on the model that wrote the change.
    assert.deepEqual(Object.fromEntries(applied.subagents.map((s) => [s.name, s.model])), {
      review: "opus",
      test: null,
    });
  }
});

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

test("test_a_skill_is_saved_inside_the_repos_skills_folder_and_a_chats_changes_are_read_and_counted", async () => {
  // a skill is saved only inside the repos skills folder
  // `.claude/` is where Claude Code refuses an unattended write, so the developer saves
  // a skill through the harness; the name cannot point anywhere else.
  const tmp = tmpDir();
  const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok" }));
  const sessions = new InMemorySessionStore();
  const dev = new DeveloperAgent(brain, sessions, { skillsIn: tmp });
  await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: tmp }));
  const [save] = brain.requests[0].functions;
  const skill = {
    name: "run-tests",
    description: "Use when: running tests",
    body: "1. make check",
  };
  // a write like a file tool's, of something every later session reads: the brain puts it to
  // the chat's change and to the human before it runs
  assert.equal(save.writes?.(skill), path.join(tmp, ".claude", "skills", "run-tests", "SKILL.md"));
  assert.equal(save.writes?.({ ...skill, name: "../../evil" }), null);
  assert.equal(save.keeps, true);
  assert.equal(await save.handler(skill), "saved .claude/skills/run-tests/SKILL.md");
  const text = readFileSync(path.join(tmp, ".claude", "skills", "run-tests", "SKILL.md"), "utf-8");
  assert.equal(
    text,
    '---\nname: run-tests\ndescription: "Use when: running tests"\n---\n\n1. make check\n',
  );
  for (const name of ["../../evil", "Run Tests", ""]) {
    assert.ok((await save.handler({ ...skill, name })).startsWith("error"));
  }
  assert.deepEqual(readdirSync(tmp), [".claude"]);
  // A chat that lends no writes (Ask mode) gets no such tool.
  const asked = new FakeBrain(
    newBrainResult({ sessionId: "s", text: "ok" }),
    newBrainResult({ sessionId: "s", text: "ok" }),
  );
  const orch = new Orchestrator(
    new EventStore(),
    asked,
    sessions,
    new FakeChatHumans(),
    {},
    lobbyDeps(),
  );
  const lobby = newLobby(orch, asked, sessions, new FakeChatHumans(), {
    ...lobbyDeps(),
    cwd: tmp,
  });

  await lobby.develop("hi").promise;
  await lobby.develop("hi", { kit: ASK }).promise;
  assert.deepEqual(
    asked.requests.map((r) => r.functions.map((f) => f.name)),
    [["save_skill", "read_pdf"], ["read_pdf"]],
  );
  // retro reads a chats reject reason and failed check
  {
    const e = await twoChanges();
    const lines = evidence([], e.changes.all());
    assert.deepEqual(lines, [
      "change #1 · a human sent it back: too big",
      "change #1 · check `tests` failed 1x on the developer's change",
      "change #2 · check `tests` failed 1x on the developer's change",
    ]);
    const pattern = { problem: "p", seen: 2, kind: "check", proposal: "run x" };
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const said = await new Retro(e.orch, brain, e.repo, e.changes).report();
    assert.ok(said.startsWith("retro: 3 events in 0 features and 2 changes"));
    assert.ok(brain.requests[0].instruction.includes("change #1 · a human sent it back: too big"));
  }
  // stats counts a chats changes even with no feature
  {
    const e = await twoChanges();
    assert.equal(compute([], new Map(), []), null);
    const c = compute([], new Map(), e.changes.all());
    assert.equal(c?.features, 0);
    assert.deepEqual(
      { ...c?.changes, weeks: undefined },
      {
        total: 2,
        open: 0,
        byChecks: 0,
        byHuman: 1,
        sentBack: 1,
        costUsd: 0.75,
        costPerApproved: 0.75,
        failedChecks: [{ name: "tests", count: 2 }],
        weeks: undefined,
      },
    );
    const text = render(c);
    assert.ok(text.includes("Changes: 2: 0 approved by the checks, 1 by a human, 1 sent back"));
    assert.ok(text.includes("Approved the first time: 1/2 (50%)"));
    assert.ok(text.includes("Cost per approved change: $0.75"));
    assert.ok(text.includes("Checks that failed on a change: tests 2x"));
  }
});

/** A chat whose first change failed a check and was sent back, and whose second was approved anyway. */
async function twoChanges() {
  const e = writerLobby(`[checks.tests]\nrun = ${nodeCommandJson("process.exit(1)")}\n`);
  await e.turn({ "a.txt": "one\n" }, 0.5);
  const [first] = e.changes.all();
  e.changes.answer(CHAT, changeKey(first.id), false, "too big");
  await e.turn({ "b.txt": "two\n" }, 0.25);
  const second = e.changes.all()[1];
  e.changes.answer(CHAT, changeKey(second.id), true, "fine");
  return e;
}

test("test_applying_a_check_retires_the_decisions_it_cited_by_their_keys", async () => {
  // applying a check retires the decisions its proposal cited and a rule retires none
  const tmp = tmpDir();
  const patterns = [
    { problem: "p1", seen: 2, kind: "check", proposal: "run the tests", evidence: [1, 2, 9] }, // 9: no such line
    { problem: "p2", seen: 2, kind: "rule", proposal: "say why", evidence: [1] },
  ];
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s", text: "", structured: { patterns } }),
    newBrainResult({ sessionId: "s-dev", text: "done" }),
    newBrainResult({ sessionId: "s-dev", text: "done" }),
  );
  const store = new EventStore();
  for (const [fid, why] of [
    ["f1", "criteria are not testable"],
    ["f2", "cannot test these criteria"],
  ]) {
    store.append(newEvent(fid, EventKind.REQUESTED, { request: "r" }));
    const finished = { role: Role.BUSINESS_ANALYST, output: SPEC, costUsd: 0.0 };
    store.append(newEvent(fid, EventKind.AGENT_FINISHED, finished));
    store.append(newEvent(fid, EventKind.REJECTED, { gate: Gate.SPEC, reason: why }));
  }
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(store, brain, sessions, human, {}, lobbyDeps());
  const lobby = newLobby(orch, brain, sessions, human, { ...lobbyDeps(), cwd: tmp });
  const develop = async (chat: string, text: string, kit: Toolkit | null) => {
    await lobby.develop(text, { chat, kit }).promise;
  };
  const enforced: unknown[][] = [];
  const memory = {
    harness: {
      steered: () => 7,
      enforced: (...args: unknown[]) => void enforced.push(args),
    },
  } as unknown as Memory;
  const changes = new Changes(":memory:", tmp, tmp, new FakeChatHumans());
  const retro = new Retro(orch, brain, tmp, changes);
  const cmds = new Commands([retroCommands(orch, retro, changes, memory, develop)], async () => {});
  const web = { ...WEB_OWNER_CALL, chat: "web:1" };
  await cmds.run("/retro", web);
  assert.match(brain.requests[0].instruction, /1\. f1 · a human rejected the spec gate/);
  assert.deepEqual(retro.decisions("1"), ["decision:f1:0", "decision:f2:0"]);
  await cmds.run("/retro apply 2", web);
  assert.deepEqual(enforced, []);
  await cmds.run("/retro apply 1", web);
  assert.deepEqual(enforced, [
    [["decision:f1:0", "decision:f2:0"], "enforced by check: run the tests", 7],
  ]);
  // a rejected chat change is cited by the key its decision fact has
  {
    const e = await twoChanges();
    const pattern = { problem: "p", seen: 2, kind: "check", proposal: "run x", evidence: [1, 2] };
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const retro = new Retro(e.orch, brain, e.repo, e.changes);
    await retro.report();
    // line 1 is change #1's reject reason, line 2 a failed check (no decision behind it)
    assert.deepEqual(retro.decisions("1"), ["chat-decision:1"]);
  }
});
