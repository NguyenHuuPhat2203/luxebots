import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { type BrainResult, newBrainResult, Role } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const routed = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s-r", text: "", structured });

test("test_router_picks_department_and_model_silently", async () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, "hr"));
  writeFileSync(path.join(dir, "hr", "SOUL.md"), "You are HR.", "utf-8");
  writeFileSync(
    path.join(dir, "hr", "agent.json"),
    '{"department": "HR: leave, payroll, policies"}',
    "utf-8",
  );
  const roster = new Roster(dir);
  assert.deepEqual([...roster.departments().keys()], ["it-department", "hr"]);
  const brain = new FakeBrain(
    routed({ ...ROUTE, model: "opus", effort: "high" }),
    newBrainResult({ session_id: "s-dev", text: "ok" }),
    routed(ROUTE),
    newBrainResult({ session_id: "s-dev", text: "ok" }),
    routed({ ...ROUTE, department: "hr" }),
    newBrainResult({ session_id: "s-hr", text: "3 days left" }),
    routed({ ...ROUTE, department: "nope" }),
    newBrainResult({ session_id: "s-dev", text: "ok" }),
  );
  const sessions = new InMemorySessionStore();
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    {},
    { ...lobbyDeps(), roster },
  );
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    roster,
  });

  for (const [text, model] of [
    ["design it", undefined],
    ["x", "claude-haiku-5-5"],
    ["leave?", undefined],
    ["?", undefined],
  ] as const) {
    lobby.say(text, { model });
    await orch.waitIdle();
  }

  const r = brain.requests;
  assert.equal(r.length, 8);
  const router = r[0];
  assert.deepEqual([router.model, router.effort, router.tools], ["claude-haiku-5-5", "low", []]);
  assert.ok(router.system_prompt.includes("hr: HR: leave"));
  assert.equal(router.session_id, null);
  assert.deepEqual([r[1].model, r[1].effort], ["claude-opus-5-5", "high"]);
  assert.deepEqual([r[3].model, r[3].effort], ["claude-haiku-5-5", "medium"]); // human pick, router effort
  assert.ok(r[5].system_prompt.startsWith("You are HR."));
  assert.deepEqual(r[5].subagents, []);
  assert.ok(r[7].tools.includes("Edit")); // unknown department: IT
  assert.equal(sessions.get("", Role.ROUTER), null);
  assert.equal(sessions.get("department:hr", Role.TECH_LEAD), "s-hr");
  assert.deepEqual(human.notices, []); // the router says nothing
});
