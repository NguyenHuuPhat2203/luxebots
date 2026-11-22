import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

test("test_custom_persona_and_consultant_from_files", async () => {
  const tmp = tmpDir();
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    writeFileSync(path.join(tmp, rel), text, "utf-8");
  };
  write("ba-vn/SOUL.md", "Bạn là BA nói tiếng Việt.");
  write("ba-vn/BEHAVIOR.md", "Luôn hỏi lại khi mơ hồ.");
  write("ba-vn/agent.json", '{"role": "business-analyst"}');
  write("writer/SOUL.md", "You write release notes.");
  write("writer/agent.json", '{"description": "release notes", "tools": ["Read"]}');
  mkdirSync(path.join(tmp, "empty")); // no .md → ignored
  const roster = new Roster(tmp);

  // persona: SOUL first, then the rest by name; replaces the built-in BA prompt
  const [name, prompt] = roster.persona(Role.BUSINESS_ANALYST);
  assert.ok(name === "ba-vn" && prompt === "Bạn là BA nói tiếng Việt.\n\nLuôn hỏi lại khi mơ hồ.");
  assert.equal(roster.persona(Role.SOFTWARE_ENGINEER)[0], "software-engineer");
  const team = new Map(roster.team().map((s) => [s.name, s]));
  assert.ok(!team.has("business-analyst") && team.get("ba-vn")?.prompt === prompt);
  assert.deepEqual(team.get("writer")?.tools, ["Read"]);
  assert.equal(team.get("writer")?.description, "release notes");
  assert.ok(roster.describe().includes("ba-vn") && roster.describe().includes("consultant"));

  // the flow uses the persona
  const brain = new FakeBrain(newBrainResult({ session_id: "s-ba", text: "", structured: SPEC }));
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    new FakeHumanChannel(),
    {},
    { ...lobbyDeps(), roster },
  );

  await orch.startFeature("r");
  await orch.waitIdle();
  assert.equal(brain.requests.length, 1);
  const ba = brain.requests[0];
  const [fid] = orch.featureIds();
  assert.ok(ba.system_prompt.startsWith(prompt) && sessions.get(fid, Role.BUSINESS_ANALYST));
});
