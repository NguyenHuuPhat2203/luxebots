import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { Graph, Who } from "../src/memory.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

test("test_the_lobby_developer_can_remember_and_is_told_what_is_known", async () => {
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-r", text: "", structured: ROUTE }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const g = new Graph(path.join(tmpDir(), "memory.db"), null);
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    {},
    { ...lobbyDeps(), memory: g },
  );
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    memory: g,
  });
  g.agents.remember(new Who("developer", { chat: "web:0" }), {
    text: "PDF export uses wkhtmltopdf",
    kind: "project",
    about: ["PDF export"],
    source: "inferred",
  });

  lobby.say("why does the PDF export look wrong", { chat: "web:1" });
  await orch.waitIdle();

  const dev = brain.requests[1];
  const names = new Set(dev.functions.map((f) => f.name));
  for (const n of ["recall", "remember", "forget"]) assert.ok(names.has(n), n);
  assert.ok(dev.instruction.includes("PDF export uses wkhtmltopdf"));
});
