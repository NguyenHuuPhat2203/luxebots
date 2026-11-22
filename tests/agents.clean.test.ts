import assert from "node:assert/strict";
import { test } from "node:test";
import { agent, DepartmentAgent, DeskAgent, DeveloperAgent, TechLeadAgent } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult, newHarnessTool, newTask, Role, Toolkit } from "../src/domain.ts";
import { InMemorySessionStore } from "../src/sessions.ts";

const nop = async (): Promise<string> => "";
const fn = (name: string) => newHarnessTool({ name, description: "", schema: {}, handler: nop });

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
});

test("test_a_department_answers_in_free_text_with_the_read_tools_and_no_team", async () => {
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "hello", cost_usd: 0.3 }));
  const dept = new DepartmentAgent(brain, new InMemorySessionStore(), {
    name: "legal",
    prompt: "You are legal.",
  });
  const done = await dept.run(
    newTask({ feature_id: "department:legal", instruction: "hi", cwd: "." }),
  );
  assert.deepEqual([done.output, done.cost], ["hello", 0.3]);
  const [request] = brain.requests;
  assert.deepEqual(request.tools, ["Read", "Glob", "Grep", "Agent"]);
  assert.deepEqual(request.subagents, []);
  assert.deepEqual([request.max_turns, request.max_budget_usd], [40, 2.0]);
  assert.equal(request.output_schema, null);
  assert.ok(request.system_prompt.startsWith("You are legal."));
  assert.ok(!request.system_prompt.includes("Coder roles")); // the planner's facts are not its own
});

test("test_a_run_returns_its_usage_instead_of_keeping_it_on_the_agent", async () => {
  const usage = { input: 5, output: 7 };
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "ok", usage }));
  const dev = new DeveloperAgent(brain, new InMemorySessionStore(), { subagents: [] });
  const done = await dev.run(newTask({ feature_id: "web:1", instruction: "go", cwd: "." }));
  assert.deepEqual(done.usage, usage);
  assert.ok(!("usage" in dev));
});

test("test_an_agents_error_is_labelled_with_its_own_name_not_the_role_it_runs_under", async () => {
  const failing = () =>
    new FakeBrain(newBrainResult({ session_id: "s", text: "", is_error: true, error: "boom" }));
  const sessions = new InMemorySessionStore();
  const agents = [
    new DepartmentAgent(failing(), sessions, { name: "legal", prompt: "You are legal." }),
    new DeskAgent(failing(), sessions, { name: "inbox", prompt: "You read mail." }),
    new DeveloperAgent(failing(), sessions, { subagents: [] }),
    agent(Role.QUALITY_ASSURANCE, failing(), sessions),
  ];
  const said: string[] = [];
  for (const a of agents) {
    const task = newTask({ feature_id: "x", instruction: "go", cwd: "." });
    await a.run(task).catch((e: Error) => said.push(e.message));
  }
  assert.deepEqual(said, [
    "legal: boom",
    "inbox: boom",
    "developer: boom",
    "quality-assurance: boom",
  ]);
});
