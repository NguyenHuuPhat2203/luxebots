import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DeveloperAgent } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { Changes } from "../src/changes.ts";
import { newBrainResult, newTask, Role, type Toolkit } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { evidence, Retro } from "../src/retro.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import { Commands } from "../src/ui/commands/index.ts";
import { retroCommands } from "../src/ui/commands/retro.ts";
import { ASK } from "../src/ui/editor_tools.ts";
import { lobbyDeps, tmpDir, WEB } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

test("test_retro_groups_what_went_wrong_and_the_pick_goes_to_the_developer", async () => {
  const tmp = tmpDir();
  const pattern = {
    problem: "Criteria cannot be tested",
    seen: 2,
    kind: "rule",
    proposal: "Write every acceptance criterion as Given/When/Then.",
  };
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "s",
      text: "",
      structured: { patterns: [pattern] },
      cost_usd: 0.002,
    }),
    newBrainResult({ session_id: "s-dev", text: "draft" }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  );
  const settings = new Settings(path.join(tmp, "settings.json"));
  settings.set("review", "opus");
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const store = new EventStore();
  for (const [fid, why] of [
    ["f1", "criteria are not testable"],
    ["f2", "cannot test these criteria"],
  ]) {
    store.append(newEvent(fid, EventKind.REQUESTED, { request: "r" }));
    const finished = { role: Role.BUSINESS_ANALYST, output: SPEC, cost_usd: 0.0 };
    store.append(newEvent(fid, EventKind.AGENT_FINISHED, finished));
    store.append(newEvent(fid, EventKind.REJECTED, { gate: Gate.SPEC, reason: why }));
  }
  const orch = new Orchestrator(store, brain, sessions, human, {}, { ...lobbyDeps(), settings });
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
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
  const changes = new Changes(":memory:", tmp, tmp, new FakeHumanChannel());
  const retro = new Retro(orch, brain, tmp, changes);
  const cmds = new Commands([retroCommands(orch, retro, changes, null, develop)], say);
  const web = { ...WEB, chat: "web:1" };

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
  assert.equal(learned.session_id, "s-dev");
  assert.equal(sessions.get("web:1", Role.SOFTWARE_ENGINEER), "s-dev");
  // /settings review opus: the reviewer is not on the model that wrote the change.
  assert.deepEqual(Object.fromEntries(applied.subagents.map((s) => [s.name, s.model])), {
    review: "claude-opus-5-5",
    test: null,
  });
});

test("test_a_skill_is_saved_only_inside_the_repos_skills_folder", async () => {
  // `.claude/` is where Claude Code refuses an unattended write, so the developer saves
  // a skill through the harness; the name cannot point anywhere else.
  const tmp = tmpDir();
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "ok" }));
  const sessions = new InMemorySessionStore();
  const dev = new DeveloperAgent(brain, sessions, { skillsIn: tmp });
  await dev.run(newTask({ feature_id: "web:1", instruction: "go", cwd: tmp }));
  const [save] = brain.requests[0].functions;
  const skill = {
    name: "run-tests",
    description: "Use when: running tests",
    body: "1. make check",
  };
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
    newBrainResult({ session_id: "s", text: "ok" }),
    newBrainResult({ session_id: "s", text: "ok" }),
  );
  const orch = new Orchestrator(
    new EventStore(),
    asked,
    sessions,
    new FakeHumanChannel(),
    {},
    lobbyDeps(),
  );
  const lobby = new Lobby(orch, asked, sessions, new FakeHumanChannel(), orch.background, {
    ...lobbyDeps(),
    cwd: tmp,
  });

  await lobby.develop("hi").promise;
  await lobby.develop("hi", { kit: ASK }).promise;
  assert.deepEqual(
    asked.requests.map((r) => r.functions.map((f) => f.name)),
    [["save_skill"], []],
  );
});
