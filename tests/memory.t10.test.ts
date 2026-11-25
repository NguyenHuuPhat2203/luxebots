import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skillWriter } from "../src/agents.ts";
import { Memory } from "../src/memory.ts";
import { tmpDir } from "./helpers.ts";

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo, null);
}

test("test_a_saved_skill_is_a_fact_linked_to_its_chat", async () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const got: [string, string][] = [];

  const saved = (name: string, about: string): void => {
    got.push([name, about]);
    g.harness.skillSaved(name, about, "web:1");
  };

  const save = skillWriter(tmp, saved).handler;
  const args = { name: "release-notes", description: "when releasing", body: "do it" };
  assert.equal(await save(args), "saved .claude/skills/release-notes/SKILL.md");
  assert.ok(statSync(path.join(tmp, ".claude/skills/release-notes/SKILL.md")).isFile());
  assert.deepEqual(got, [["release-notes", "when releasing"]]);
  const shown = g.human.show("skill:release-notes");
  assert.ok(shown.includes("skill release-notes: when releasing"));
  assert.ok(shown.includes("learned_from -> web:1"));
});
