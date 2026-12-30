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
  type ReviewReport,
  Role,
  type Toolkit,
} from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import type { Memory } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Feature, Gate, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { evidence, Retro } from "../src/reports/retro.ts";
import { computeScorecard, renderScorecard } from "../src/reports/stats.ts";
import { Commands } from "../src/server/commands/index.ts";
import { retroCommands } from "../src/server/commands/retro.ts";
import { ASK_MODE_TOOLKIT } from "../src/server/editor/tools.ts";
import { lobbyDependencies, newLobby, temporaryFolder, WEB_OWNER_CALL } from "./support/helpers.ts";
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

const review = (...findings: Finding[]): ReviewReport => ({
  findings,
  unverified: [],
  summary: "",
  verified: [],
});

test("test_evidence_and_a_report_name_what_went_wrong_and_the_pick_goes_to_the_developer", async () => {
  const halted = new Feature("f1", {
    reports: [
      [Role.TECH_LEAD, review(finding("No test for export", 1))],
      [Role.SOFTWARE_ENGINEER, review(finding("No test for export", 2))],
    ],
    checkFailed: ["tests", "lint", "tests"],
    state: State.HALTED,
    stopReason: "out of budget",
  });
  assert.deepEqual(evidence([halted]), [
    "f1 · software-engineer found (P2): No test for export",
    "f1 · check `tests` failed 2x on a coder's change",
    "f1 · check `lint` failed 1x on a coder's change",
    "f1 · halted: out of budget",
  ]);
  const brain = new FakeBrain();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeChatHumans(),
    null,
    lobbyDependencies(),
  );
  const tmp = temporaryFolder();
  const changes = new Changes({
    databaseFile: ":memory:",
    stateDir: tmp,
    repoDir: tmp,
    host: new FakeChatHumans(),
    refusal: NEVER_REFUSED,
  });
  const said = await new Retro(orch, brain, tmp, changes).report();
  assert.equal(
    said,
    "retro: nothing to compare yet (0 event in 0 features and 0 changes). It reads reject reasons," +
      " review findings, failed checks and halts.",
  );
  assert.equal(brain.requests.length, 0);
  {
    const tmp = temporaryFolder();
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
    settings.setRoleModel("review", { model: "opus" });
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
    const orch = new Orchestrator(store, brain, sessions, human, null, {
      ...lobbyDependencies(),
      settings,
    });
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      settings,
      cwd: tmp,
    });
    const out: string[] = [];
    const say = async (_chat: string, text: string): Promise<void> => {
      out.push(text);
    };
    const develop = async (chat: string, text: string, kit: Toolkit | null): Promise<void> => {
      await lobby.develop(text, { chat, kit }).promise;
    };
    const changes = new Changes({
      databaseFile: ":memory:",
      stateDir: tmp,
      repoDir: tmp,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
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
    assert.ok(
      asked.instruction.includes("f1 · a human rejected") && asked.access.tools.length === 0,
    );
    assert.ok(out.some((t) => t.includes("1. [rule · seen 2x] Criteria cannot be tested")));
    assert.ok(
      applied.instruction.includes("Given/When/Then") && applied.instruction.includes("CLAUDE.md"),
    );
    assert.ok(
      learned.instruction.includes(".claude/skills/") &&
        learned.instruction.includes("how we run the tests"),
    );
    assert.equal(learned.session.sessionId, "s-dev");
    assert.equal(sessions.get("web:1", Role.SOFTWARE_ENGINEER), "s-dev");
    assert.deepEqual(Object.fromEntries(applied.access.subagents.map((s) => [s.name, s.model])), {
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
  const tmp = temporaryFolder();
  const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok" }));
  const sessions = new InMemorySessionStore();
  const dev = new DeveloperAgent(brain, sessions, { skillsIn: tmp });
  await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: tmp }));
  const [save] = brain.requests[0].access.functions;
  const skill = {
    name: "run-tests",
    description: "Use when: running tests",
    body: "1. make check",
  };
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
  const asked = new FakeBrain(
    newBrainResult({ sessionId: "s", text: "ok" }),
    newBrainResult({ sessionId: "s", text: "ok" }),
  );
  const orch = new Orchestrator(
    new EventStore(),
    asked,
    sessions,
    new FakeChatHumans(),
    null,
    lobbyDependencies(),
  );
  const lobby = newLobby(orch, asked, sessions, new FakeChatHumans(), {
    ...lobbyDependencies(),
    cwd: tmp,
  });

  await lobby.develop("hi").promise;
  await lobby.develop("hi", { kit: ASK_MODE_TOOLKIT }).promise;
  assert.deepEqual(
    asked.requests.map((r) => r.access.functions.map((f) => f.name)),
    [["save_skill", "read_pdf"], ["read_pdf"]],
  );
  {
    const sent = await twoChanges();
    const lines = evidence([], sent.changes.all());
    assert.deepEqual(lines, [
      "change #1 · a human sent it back: too big",
      "change #1 · check `tests` failed 1x on the developer's change",
      "change #2 · check `tests` failed 1x on the developer's change",
    ]);
    const pattern = { problem: "p", seen: 2, kind: "check", proposal: "run x" };
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const said = await new Retro(sent.orchestrator, brain, sent.repo, sent.changes).report();
    assert.ok(said.startsWith("retro: 3 events in 0 features and 2 changes"));
    assert.ok(brain.requests[0].instruction.includes("change #1 · a human sent it back: too big"));
  }
  {
    const sent = await twoChanges();
    assert.equal(computeScorecard([], new Map(), []), null);
    const card = computeScorecard([], new Map(), sent.changes.all());
    assert.equal(card?.features, 0);
    assert.deepEqual(
      { ...card?.changes, weeks: undefined },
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
    const text = renderScorecard(card);
    assert.ok(text.includes("Changes: 2: 0 approved by the checks, 1 by a human, 1 sent back"));
    assert.ok(text.includes("Approved the first time: 1/2 (50%)"));
    assert.ok(text.includes("Cost per approved change: $0.75"));
    assert.ok(text.includes("Checks that failed on a change: tests 2x"));
  }
});

async function twoChanges(): Promise<ReturnType<typeof writerLobby>> {
  const written = writerLobby(`[checks.tests]\nrun = ${nodeCommandJson("process.exit(1)")}\n`);
  await written.turn({ "a.txt": "one\n" }, 0.5);
  const [first] = written.changes.all();
  written.changes.answer(CHAT, changeKey(first.id), false, "too big");
  await written.turn({ "b.txt": "two\n" }, 0.25);
  const second = written.changes.all()[1];
  written.changes.answer(CHAT, changeKey(second.id), true, "fine");
  return written;
}

test("test_applying_a_check_retires_the_decisions_it_cited_by_their_keys", async () => {
  const tmp = temporaryFolder();
  const patterns = [
    { problem: "p1", seen: 2, kind: "check", proposal: "run the tests", evidence: [1, 2, 9] },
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
  const orch = new Orchestrator(store, brain, sessions, human, null, lobbyDependencies());
  const lobby = newLobby(orch, brain, sessions, human, { ...lobbyDependencies(), cwd: tmp });
  const develop = async (chat: string, text: string, kit: Toolkit | null): Promise<void> => {
    await lobby.develop(text, { chat, kit }).promise;
  };
  const enforced: unknown[][] = [];
  const memory = {
    harness: {
      recordRetroChoice: () => 7,
      enforced: (...args: unknown[]) => void enforced.push(args),
    },
  } as unknown as Memory;
  const changes = new Changes({
    databaseFile: ":memory:",
    stateDir: tmp,
    repoDir: tmp,
    host: new FakeChatHumans(),
    refusal: NEVER_REFUSED,
  });
  const retro = new Retro(orch, brain, tmp, changes);
  const cmds = new Commands([retroCommands(orch, retro, changes, memory, develop)], async () => {});
  const web = { ...WEB_OWNER_CALL, chat: "web:1" };
  await cmds.run("/retro", web);
  assert.match(brain.requests[0].instruction, /1\. f1 · a human rejected the spec gate/);
  assert.deepEqual(retro.decisions(1), ["decision:f1:0", "decision:f2:0"]);
  await cmds.run("/retro apply 2", web);
  assert.deepEqual(enforced, []);
  await cmds.run("/retro apply 1", web);
  assert.deepEqual(enforced, [
    [["decision:f1:0", "decision:f2:0"], "enforced by check: run the tests", 7],
  ]);
  {
    const sent = await twoChanges();
    const pattern = { problem: "p", seen: 2, kind: "check", proposal: "run x", evidence: [1, 2] };
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const retro = new Retro(sent.orchestrator, brain, sent.repo, sent.changes);
    await retro.report();
    assert.deepEqual(retro.decisions(1), ["chat-decision:1"]);
  }
});
