import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promptFor } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import { tmpDir } from "./helpers.ts";

function agentDir(root: string, name: string, meta: string | null): void {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SOUL.md"), `You are ${name}.`, "utf-8");
  if (meta !== null) writeFileSync(path.join(dir, "agent.json"), meta, "utf-8");
}

test("test_a_broken_agent_json_skips_its_folder_and_describe_says_why", () => {
  const root = tmpDir();
  agentDir(root, "good", '{"department": "billing"}');
  agentDir(root, "comma", '{"department": "x",}'); // a trailing comma
  agentDir(root, "stranger", '{"role": "wizard"}'); // no such role
  agentDir(root, "list", "[1, 2]"); // JSON, but not an object
  const roster = new Roster(root);

  // nothing throws: a turn of any agent, and the router, read the roster
  assert.deepEqual(
    roster.load().map((a) => a.name),
    ["good"],
  );
  assert.equal(roster.persona(Role.SOFTWARE_ENGINEER)[0], Role.SOFTWARE_ENGINEER);
  assert.ok(roster.team().length > 0);
  assert.deepEqual([...roster.departments().keys()], ["it-department", "good"]);
  assert.equal(roster.department("comma"), null);

  const said = roster.describe();
  assert.match(said, /good: department/);
  for (const name of ["comma", "stranger", "list"]) {
    assert.match(said, new RegExp(`${name}: skipped, agent\\.json`));
  }
  assert.match(said, /wizard/); // the reason names the bad role
});

/** The request the router makes for one message typed in a lobby that works from `roster`. */
async function routerRequest(roster: Roster) {
  const route = {
    department: "it-department",
    model: "sonnet",
    effort: "low",
    flow: "none",
    feature_id: "",
    approved: false,
    reason: "",
  };
  const brain = new FakeBrain(
    newBrainResult({ session_id: "r", text: "", structured: route }),
    newBrainResult({ session_id: "d", text: "ok" }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const settings = new Settings(path.join(tmpDir(), "settings.json"));
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, { roster, settings });
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    roster,
    settings,
    memory: null,
  });
  await lobby.say("hi", { chat: "web:1" }).promise;
  return brain.requests[0];
}

test("test_a_copied_router_persona_is_the_prompt_the_router_runs_with", async () => {
  const roster = new Roster(path.join(tmpDir(), "agents"));
  const copy = roster.copyTemplate(Role.ROUTER);
  writeFileSync(path.join(copy, "SOUL.md"), "You are the custom front desk.", "utf-8");
  const mine = await routerRequest(roster);
  assert.ok(mine.system_prompt.startsWith("You are the custom front desk."), mine.system_prompt);

  // the schema and the routing rules are the harness's, whatever the persona says
  const plain = await routerRequest(new Roster(path.join(tmpDir(), "agents")));
  assert.deepEqual(mine.output_schema, plain.output_schema);
  const rules = (system: string) => system.slice(system.indexOf(" Departments:"));
  assert.equal(rules(mine.system_prompt), rules(plain.system_prompt));
  assert.ok(mine.system_prompt.includes(" Departments: it-department:"));
});

test("test_a_router_without_a_copy_runs_on_the_built_in_persona", async () => {
  const request = await routerRequest(new Roster(path.join(tmpDir(), "agents")));
  assert.ok(request.system_prompt.startsWith(promptFor(Role.ROUTER)));
  assert.equal(request.claude_code, false);
  assert.deepEqual(request.tools, []);
});
