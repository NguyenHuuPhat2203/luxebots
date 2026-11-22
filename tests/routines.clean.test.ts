import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { which } from "../src/compat.ts";
import { newBrainResult } from "../src/domain.ts";
import { EventStore, FakeHumanChannel, Orchestrator } from "../src/orchestrator/index.ts";
import { kindOf, Routines } from "../src/routines.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

test("test_a_routine_with_news_and_memory_is_one_kind_in_status_and_in_run", async () => {
  const tmp = tmpDir();
  const file = path.join(tmp, "routines.json");
  writeFileSync(
    file,
    JSON.stringify([
      {
        id: "ab12",
        when: "daily 08:00",
        prompt: "x",
        last_run: "2026-11-16T07:00:00",
        news: true,
        memory: true,
      },
    ]),
    "utf-8",
  );
  const brain = new FakeBrain();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeHumanChannel(),
    {},
  );
  const notes: string[] = [];
  const routines = new Routines(file, tmp, brain, orch, (t) => notes.push(t));
  const r = routines.items[0];
  assert.equal(kindOf(r), "memory");
  assert.equal(routines.status()[0].kind, "memory");
  await routines.run(r); // the memory kind: it looks at the memory, not the web
  assert.equal(brain.requests.length, 0);
  assert.match(notes[0], /memory clean-up\nthere is no memory here/);
});

test("test_a_report_routine_is_told_why_git_gave_it_nothing", async () => {
  if (which("git") === null) return; // the text for a missing git is covered by the same code path
  const tmp = tmpDir(); // a folder outside any repository
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "s",
      text: "",
      structured: { new: false, report: "", requests: [] },
    }),
  );
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeHumanChannel(),
    {},
  );
  const routines = new Routines(path.join(tmp, "routines.json"), tmp, brain, orch, () => {});
  await routines.command("report daily 17:30 write it");
  await routines.run(routines.items[0]);
  const told = brain.requests[0].instruction;
  assert.match(told, /Commits since then \(git log\):\n\(git: fatal: not a git repository/);
  assert.match(told, /Uncommitted changes \(git status\):\n\(git: fatal: not a git repository/);
});
