import assert from "node:assert/strict";
import { test } from "node:test";
import { promptFor } from "../src/agents/agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import type { BrainResult } from "../src/core/domain.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Feature, type Gate, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import type { Json } from "../src/std/values.ts";
import {
  FakeAuth,
  lobbyDependencies,
  noWait,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { result, SPEC } from "./support/scripts.ts";

const PLAN = {
  tasks: [
    {
      id: "exp",
      role: "software-engineer",
      instruction: "measure",
      dependsOn: [],
      files: ["research/loss/exp.py"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "ran" };
const objection = (title: string, priority: number): Record<string, unknown> => ({
  title,
  body: "ran review/leak.py: 312 rows",
  priority,
  confidence: 1,
  location: "research/loss/exp.py:3",
  kind: "service",
  owner: "software-engineer",
});
const REVIEW = {
  findings: [objection("one seed only", 3), objection("test rows leak", 0)],
  unverified: [],
  summary: 'The claim: "the loss lifts accuracy".\n\nAlso checked, nothing found: labels.',
  verified: [],
};
const PASS = { findings: [], unverified: [], summary: "holds", verified: [] };

const answer = (structured: unknown): BrainResult => result("s", "", structured);

class Recording extends FakeChatHumans {
  readonly data: (Json | null)[] = [];

  override async ask(
    featureId: string,
    gate: Gate,
    text: string,
    taskId: string | null,
    data: Json | null = null,
  ): Promise<void> {
    this.data.push(data);
    await super.ask(featureId, gate, text, taskId, data);
  }
}

interface Squad {
  orch: Orchestrator;
  human: Recording;
  brain: FakeBrain;
  featureId: string;
}

async function reviewed(): Promise<Squad> {
  const brain = new FakeBrain(
    answer(SPEC),
    answer(PLAN),
    answer(CHANGE),
    answer(REVIEW),
    answer(CHANGE),
    answer(PASS),
  );
  const human = new Recording();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    temporaryFolder(),
    { ...lobbyDependencies(), sleep: noWait },
  );
  const featureId = await orch.startFeature("does the new loss help?", { squad: "research" });
  for (let gates = 0; gates < 3; gates++) {
    await orch.waitIdle();
    await orch.decide(featureId, true);
  }
  await orch.waitIdle();
  return { orch, human, brain, featureId };
}

test("test_a_research_feature_walks_its_steps_with_its_words_and_cast_and_a_blocking_objection_is_fixed", async () => {
  const { orch, human, brain, featureId } = await reviewed();
  assert.equal(orch.feature(featureId).state, State.BUGS_GATE);
  const slip = human.texts.at(-1) ?? "";
  assert.ok(slip.startsWith('Method review: 2 objections\n\nThe claim: "the loss'), slip);
  assert.ok(slip.indexOf("- Blocks the claim. test rows leak") < slip.indexOf("- Weakens it."));
  assert.ok(slip.endsWith("Also checked, nothing found: labels."), slip);
  assert.deepEqual(human.data[0], { ...SPEC, squad: "research" });
  assert.match(human.texts[0], /What would count as an answer:/);

  const [question, plan, experiment, review] = brain.requests;
  assert.ok(question.systemPrompt.startsWith(promptFor("research/business-analyst")));
  assert.ok(plan.systemPrompt.startsWith(promptFor("research/tech-lead")));
  assert.ok(experiment.systemPrompt.startsWith(promptFor("research/software-engineer")));
  assert.ok(review.systemPrompt.startsWith(promptFor("method-review")));
  assert.ok(review.systemPrompt.includes(promptFor("research/quality-assurance")));
  assert.deepEqual(
    [question, plan, experiment, review].map((request) => request.access.tools.includes("Bash")),
    [false, false, true, true],
  );
  const fence = review.hooks.beforeWrite;
  assert.ok(fence);
  assert.equal(fence("research/loss/review/leak.py"), null);
  assert.match(fence("research/loss/exp.py") ?? "", /review folder/);
  assert.match(fence("review/x.py") ?? "", /review folder/);

  await orch.decide(featureId, true);
  await orch.waitIdle();
  assert.match(brain.requests[4].instruction, /objections of the method review/);
  assert.match(brain.requests[4].instruction, /one seed only/);
  await orch.decide(featureId, true);
  await orch.waitIdle();
  assert.equal(orch.feature(featureId).state, State.DONE_GATE);
  const report = human.texts.at(-1) ?? "";
  assert.ok(report.startsWith("Method review passed. Approve the report to finish?"), report);
  assert.ok(!report.includes("security"), report);
});

test("test_a_method_review_can_be_accepted_as_it_is_or_end_the_work", async () => {
  const accepted = await reviewed();
  await accepted.orch.decide(accepted.featureId, true, { output: { answer: "accept" } });
  await accepted.orch.waitIdle();
  assert.equal(accepted.orch.feature(accepted.featureId).state, State.DONE_GATE);
  assert.match(accepted.human.texts.at(-1) ?? "", /^Objections below were not fixed\./);
  assert.equal(accepted.brain.requests.length, 4);

  const dropped = await reviewed();
  await dropped.orch.decide(dropped.featureId, false, {
    reason: "not worth it",
    output: { answer: "drop" },
  });
  await dropped.orch.waitIdle();
  const feature = dropped.orch.feature(dropped.featureId);
  assert.deepEqual([feature.state, feature.stopReason], [State.DECLINED, "not worth it"]);
});

test("test_a_log_without_a_kind_is_a_software_feature_with_all_its_steps", () => {
  const old = Feature.replay("F", [newEvent("F", EventKind.REQUESTED, { request: "r" })]);
  assert.equal(old.squad, "software");
  assert.ok(old.steps.has("security"));
  const asked = newEvent("F", EventKind.REQUESTED, { request: "r", squad: "research" });
  const research = Feature.replay("F", [asked]);
  assert.deepEqual([...research.steps], ["spec", "plan", "code", "qa"]);
});

test("test_an_unknown_squad_is_refused_and_research_needs_a_trusted_folder", async () => {
  const { app, project } = personalApp(temporaryFolder(), new FakeBrain(answer(SPEC)), {
    auth: new FakeAuth(),
  });
  const server = await startServer(app);
  try {
    const refused = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "why?", chat: "web:1", mode: "team", squad: "marketing" }),
    });
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: 'squad must be "software" or "research"' });
    project.trust.revoke();
    await assert.rejects(project.orch.startFeature("why?", { squad: "research" }), /\/trust on/);
    project.trust.grant();
    const sent = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "why?", chat: "web:1", mode: "team", squad: "research" }),
    });
    assert.equal(sent.status, 200);
    await project.orch.waitIdle();
    const [featureId] = project.orch.featureIds();
    assert.equal(project.orch.feature(featureId).squad, "research");
  } finally {
    await server.close();
  }
});
