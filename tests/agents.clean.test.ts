import assert from "node:assert/strict";
import { test } from "node:test";
import { DeveloperAgent, TechLeadAgent } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, newFunction, newTask, Role, Toolkit } from "../src/domain.ts";
import { InMemorySessionStore } from "../src/sessions.ts";

const nop = async (): Promise<string> => "";
const fn = (name: string) => newFunction({ name, description: "", schema: {}, handler: nop });

test("test_the_planners_prompt_names_the_coder_roles_in_plain_words", async () => {
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s", text: "", structured: { tasks: [] } }),
  );
  const lead = new TechLeadAgent(brain, new InMemorySessionStore());
  await lead.run(newTask({ feature_id: "F", instruction: "plan", cwd: "." }));
  assert.match(
    brain.requests[0].system_prompt,
    / Coder roles: ai-engineer, software-engineer, ui-engineer\. Tools per role: /,
  );
  assert.ok(!brain.requests[0].system_prompt.includes("<Role."));
});

test("test_a_lent_kit_keeps_the_functions_the_agent_was_built_with", async () => {
  const kit = new Toolkit([fn("read_file")], {
    Read: ["read_file"],
    Glob: [],
    Grep: [],
    Edit: [],
    Write: [],
  });
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "ok" }));
  const dev = new DeveloperAgent(brain, new InMemorySessionStore(), {
    kit,
    functions: [fn("remember")],
    subagents: [],
  });
  assert.deepEqual(
    dev.functions.map((f) => f.name),
    ["read_file", "remember"],
  );
  assert.ok(!dev.tools.includes("Read")); // the editor's stand-in replaced it
  await dev.run(newTask({ feature_id: "web:1", instruction: "go", cwd: "." }));
  assert.deepEqual(
    brain.requests[0].functions.map((f) => f.name),
    ["read_file", "remember"],
  );
  assert.equal(Role.SOFTWARE_ENGINEER, dev.role);
});
