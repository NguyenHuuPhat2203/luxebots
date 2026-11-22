import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Role } from "../src/domain.ts";
import { Roster } from "../src/roster.ts";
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
