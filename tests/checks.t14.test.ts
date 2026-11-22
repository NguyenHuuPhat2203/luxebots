import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, Gate, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

const SPEC = {
  title: "Export",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const PASS = { findings: [], unverified: [], summary: "correct" };

function toml(repo: string, code: string, auto = false): void {
  mkdirSync(path.join(repo, ".luxebots"));
  const argv = JSON.stringify([NODE, "-e", code]);
  const text = `auto_approve_change = ${auto}\n[checks.tests]\nrun = ${argv}\n`;
  writeFileSync(path.join(repo, FILE), text, "utf-8");
}

test("test_a_feature_runs_the_repos_checks_and_leaves_its_record_in_the_repo", async () => {
  /**
   * Bypass feature in a repo that opted in: the coder's change passes its checks, so
   * the only gate left is done; deployed, the feature's record is a file in the repo.
   */
  const tmp = tmpDir();
  toml(tmp, "console.log('2 passed')", true);
  const res = (session_id: string, structured: unknown) =>
    newBrainResult({ session_id, text: "", structured, cost_usd: 0.1 });
  const brain = new FakeBrain(
    res("s-ba", SPEC),
    res("s-plan", { tasks: [TASK] }),
    res("s-se", CHANGE),
    res("s-qa", PASS),
    res("s-sec", PASS),
  );
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    Object.fromEntries(Object.values(Role).map((r) => [r, tmp])),
  );

  await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "export", bypass: true }));
  await orch.waitIdle();
  assert.deepEqual(human.asked, [["F7", Gate.DONE, null]]);
  assert.ok(brain.requests[3].instruction.includes("2 passed")); // QA reads what the checks said
  assert.equal(await orch.decide("F7", true), "done approved");
  await orch.waitIdle();
  // A change that rewrites the checks themselves gets none run, and keeps its gate.
  const run = (orch as unknown as Internals).checks.bind(orch);
  const [[skipped], auto] = await run("F7", tmp, [".luxebots\\checks.toml"]);
  assert.ok(skipped.ok === null && auto === false);
  // The same for the file hrstcrew's repos have, which `checks.load` reads when there is no other.
  const [[old]] = await run("F7", tmp, [".hrstcrew/checks.toml"]);
  assert.equal(old.ok, null);
  assert.equal(orch.feature("F7").state, State.DEPLOYED);
  const text = readFileSync(path.join(tmp, "docs", "features", "F7.md"), "utf-8");
  assert.ok(text.startsWith("# Export\n") && text.includes("## Request\nexport"));
  assert.ok(text.includes("- `api` · software-engineer · api.py: api"));
  assert.ok(text.includes("- change (task api): approved by checks: checks passed: tests"));
  assert.ok(text.includes("- done: approved\n") && text.includes("checks: tests passed"));
});

/** What the test reaches into (Python calls `orch._checks`). */
interface Internals {
  checks(
    feature_id: string,
    repo: string,
    files: string[],
  ): Promise<[{ name: string; ok: boolean | null; output: string }[], boolean]>;
}
