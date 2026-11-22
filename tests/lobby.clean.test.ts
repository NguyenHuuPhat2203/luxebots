import assert from "node:assert/strict";
import { test } from "node:test";
import { newRoute } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult } from "../src/domain.ts";
import { DESK, Inbox } from "../src/inbox.ts";
import { classify, Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { IT, Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const route = (department: string, flow = "none") =>
  newRoute({ department, flow, model: "sonnet", effort: "low" });

test("test_classify_says_where_a_message_goes_without_a_brain", () => {
  assert.equal(classify(route(IT), null, false, false), "developer");
  assert.equal(classify(route(IT, "start"), null, false, false), "start");
  assert.equal(classify(route(IT, "decide"), null, false, false), "decide");
  assert.equal(classify(route("legal"), null, false, false), "department");
  const inbox = new Inbox(tmpDir(), new FakeBrain(), () => {}, null);
  assert.deepEqual(classify(route(DESK), inbox, false, false), { desk: inbox });
  assert.equal(classify(route(DESK), null, false, false), "department"); // no inbox chosen
  // a flow named by a custom department is ignored; only a decision survives it
  assert.equal(classify(route("legal", "start"), null, false, false), "department");
  assert.equal(classify(route("legal", "decide"), null, false, false), "decide");
});

test("test_classify_keeps_ask_mode_from_starting_or_deciding", () => {
  assert.equal(classify(route(IT, "start"), null, true, true), "ask_only");
  assert.equal(classify(route(IT, "decide"), null, true, false), "ask_only");
  assert.equal(classify(route(IT, "decide"), null, true, true), "decide"); // a company server's pinned feature
  assert.equal(classify(route(IT), null, true, false), "developer"); // a question is still answered
});

test("test_an_agent_that_cannot_be_built_ends_in_a_could_not_answer_notice", async () => {
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "r",
      text: "",
      structured: {
        department: "legal",
        model: "sonnet",
        effort: "low",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      },
    }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const broken = {
    name: "legal",
    get prompt(): string {
      throw new Error("persona unreadable");
    },
  };
  const roster = new Roster();
  roster.department = () => broken as never;
  roster.departments = () => new Map([["legal", "law"]]);
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    roster,
  });
  await lobby.say("hi", { chat: "web:1" }).promise; // resolves: the turn does not reject
  assert.deepEqual(human.notices, [["web:1", "legal could not answer: persona unreadable"]]);
});
