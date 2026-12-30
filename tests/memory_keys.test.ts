import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Caller, Memory, NOTHING_RECALLED } from "../src/memory/index.ts";
import { tmpDir } from "./support/helpers.ts";

const DEV = new Caller("developer", { chat: "web:1" });

function graph(): Memory {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  for (const f of ["ship.ts", "webCall.ts"]) {
    writeFileSync(path.join(repo, "src", f), "export {};\n", "utf-8");
  }
  return new Memory(path.join(tmp, "memory.db"), repo);
}

test("test_recall_finds_an_identifier_or_a_file_by_the_words_it_is_made_of", () => {
  // recall finds an identifier by the words it is made of
  const g = graph();
  const text = "`dropWorktree` must run after the push, never before";
  g.agents.remember(DEV, { text, kind: "project", about: ["src/ship.ts"], source: "read" });
  const found = g.agents.recall(DEV, "drop worktree");
  assert.ok(found.includes(text), found); // the fact's own text is as it was written
  assert.equal(g.agents.recall(DEV, "shipment worker"), NOTHING_RECALLED);
  assert.ok(g.agents.recall(DEV, "dropWorktree").includes(text)); // and the whole word still works
  // recall finds a fact by the words of its files name
  {
    const g = graph();
    g.agents.remember(DEV, {
      text: "retries stop after three",
      kind: "project",
      about: ["src/webCall.ts"],
      source: "read",
    });
    assert.ok(g.agents.recall(DEV, "web call").includes("retries stop after three"));
  }
});
