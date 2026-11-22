import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { type Feature, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "Bell",
  user_stories: ["s"],
  acceptance_criteria: [
    { text: "the code has a Bell component", verify: "read" },
    { text: "clicking the bell lists three tabs", verify: "run" },
    { text: "the bell looks like a bell", verify: "human" },
  ],
  questions: [],
};
const PASS = { findings: [], unverified: [], summary: "ok", verified: [] };

test("test_qa_is_believed_only_for_screenshots_the_harness_saw_it_take", async () => {
  /**
   * Without an app declared no browser is lent, so nothing QA lists as verified counts;
   * an app that does not start is said, and the review goes on by reading.
   */
  const tmp = tmpDir();
  const claim = { ...PASS, verified: [{ criterion: 2, shot: "tabs.png" }] };

  async function flow(repo: string): Promise<[Feature, FakeBrain, FakeHumanChannel]> {
    const task = { id: "ui", role: "ui-engineer", instruction: "i", depends_on: [], files: [] };
    const res = (structured: unknown) => newBrainResult({ session_id: "s", text: "", structured });
    const brain = new FakeBrain(
      res(SPEC),
      res({ tasks: [task] }),
      res({ status: "changed", summary: "d", branch: "b" }),
      res(claim),
      res(PASS),
    );
    const human = new FakeHumanChannel();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
      { ...lobbyDeps(), shots: path.join(repo, "shots") },
    );

    const fid = await orch.startFeature("bell", { bypass: true });
    await orch.waitIdle();
    await orch.decide(fid, true);
    await orch.waitIdle();

    const [only] = orch.featureIds();
    assert.equal(only, fid);
    return [orch.feature(fid), brain, human];
  }

  const first = await flow(tmp);
  assert.ok(first[0].state === State.DONE_REVIEW && first[0].reports[0][1].verified.length === 0);
  assert.equal(first[1].requests[3].functions.length, 0);
  assert.ok(!first[1].requests[3].instruction.includes("browser_"));

  mkdirSync(path.join(tmp, ".luxebots"));
  writeFileSync(
    path.join(tmp, FILE),
    '[staging]\nrun = "no-such-program-xyz"\nurl = "http://127.0.0.1:9"\n',
    "utf-8",
  );
  const [f, brain, human] = await flow(tmp);
  assert.ok(f.state === State.DONE_REVIEW && f.reports[0][1].verified.length === 0);
  assert.equal(brain.requests[3].functions.length, 0);
  assert.ok(
    human.notices.some(([, n]) => n.includes("QA reads only, the app was not started: not found")),
  );
});
