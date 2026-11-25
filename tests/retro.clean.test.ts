import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { Changes } from "../src/changes.ts";
import { BugKind, type Finding, Role } from "../src/domain.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { Feature, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { evidence, Retro } from "../src/retro.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const finding = (title: string, priority: number): Finding => ({
  title,
  body: "",
  priority,
  confidence: 0.9,
  location: "a.ts:1",
  kind: BugKind.SERVICE,
  owner: Role.SOFTWARE_ENGINEER,
});

const review = (...findings: Finding[]) => ({
  findings,
  unverified: [],
  summary: "",
  verified: [],
});

test("test_evidence_names_a_review_finding_a_failed_check_and_a_halt", () => {
  const f = new Feature("f1", {
    reports: [
      [Role.TECH_LEAD, review(finding("No test for export", 1))],
      [Role.SOFTWARE_ENGINEER, review(finding("No test for export", 2))], // the same finding, said again
    ],
    check_failed: ["tests", "lint", "tests"],
    state: State.HALTED,
    halted: "out of budget",
  });
  assert.deepEqual(evidence([f]), [
    "f1 · software-engineer found (P2): No test for export",
    "f1 · check `tests` failed 2x on a coder's change",
    "f1 · check `lint` failed 1x on a coder's change",
    "f1 · halted: out of budget",
  ]);
});

test("test_a_report_with_too_little_to_compare_says_so_without_asking_the_model", async () => {
  const brain = new FakeBrain();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeHumans(),
    {},
    lobbyDeps(),
  );
  const tmp = tmpDir();
  const changes = new Changes(":memory:", tmp, tmp, new FakeHumans());
  const said = await new Retro(orch, brain, tmp, changes).report();
  assert.equal(
    said,
    "retro: nothing to compare yet (0 event in 0 features and 0 changes). It reads reject reasons," +
      " review findings, failed checks and halts.",
  );
  assert.equal(brain.requests.length, 0);
});
