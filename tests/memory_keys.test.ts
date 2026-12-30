import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Caller, Memory, NOTHING_RECALLED } from "../src/memory/index.ts";
import { temporaryFolder } from "./support/helpers.ts";

const DEVELOPER = new Caller("developer", { chat: "web:1" });

function graph(): Memory {
  const tmp = temporaryFolder();
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  for (const file of ["ship.ts", "webCall.ts"]) {
    writeFileSync(path.join(repo, "src", file), "export {};\n", "utf-8");
  }
  return new Memory(path.join(tmp, "memory.db"), repo);
}

test("test_recall_finds_an_identifier_or_a_file_by_the_words_it_is_made_of", () => {
  const memory = graph();
  const text = "`dropWorktree` must run after the push, never before";
  memory.agents.remember(DEVELOPER, {
    text,
    kind: "project",
    about: ["src/ship.ts"],
    source: "read",
  });
  const found = memory.agents.recall(DEVELOPER, { query: "drop worktree" });
  assert.ok(found.includes(text), `the fact's own text is as it was written: ${found}`);
  assert.equal(memory.agents.recall(DEVELOPER, { query: "shipment worker" }), NOTHING_RECALLED);
  assert.ok(
    memory.agents.recall(DEVELOPER, { query: "dropWorktree" }).includes(text),
    "and the whole word still works",
  );
  const recallFindsAFactByTheWordsOfItsFilesName = (): void => {
    const memory = graph();
    memory.agents.remember(DEVELOPER, {
      text: "retries stop after three",
      kind: "project",
      about: ["src/webCall.ts"],
      source: "read",
    });
    assert.ok(
      memory.agents.recall(DEVELOPER, { query: "web call" }).includes("retries stop after three"),
    );
  };
  recallFindsAFactByTheWordsOfItsFilesName();
});
