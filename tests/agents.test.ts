import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { AgentError, agent, CoderAgent, ReviewAgent, TechLeadAgent } from "../src/agents/agents.ts";
import { DepartmentAgent, DeskAgent, DeveloperAgent } from "../src/agents/lobby_agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainRequest,
  type BrainResult,
  BugKind,
  newAgentTask,
  newBrainResult,
  newHarnessTool,
  newTraceEvent,
  Role,
  Toolkit,
  type Trace,
} from "../src/core/domain.ts";
import { tmpDir } from "./support/helpers.ts";

const nop = async (): Promise<string> => "";
const fn = (name: string) => newHarnessTool({ name, description: "", schema: {}, handler: nop });

test("test_the_planners_prompt_names_the_coder_roles_in_plain_words", async () => {
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s", text: "", structured: { tasks: [] } }),
  );
  const lead = new TechLeadAgent(brain, new InMemorySessionStore());
  await lead.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." }));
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
  assert.ok(!dev.tools.includes("Read")); // the editor's stand-in replaced it
  await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: "." }));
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
    newAgentTask({ channel: "department:legal", instruction: "hi", cwd: "." }),
  );
  assert.deepEqual([done.output, done.cost], ["hello", 0.3]);
  const [request] = brain.requests;
  assert.deepEqual(request.tools, ["Read", "Glob", "Grep", "Agent"]);
  assert.deepEqual(request.subagents, []);
  assert.deepEqual([request.max_calls, request.max_budget_usd], [40, 2.0]);
  assert.equal(request.output_schema, null);
  assert.ok(request.system_prompt.startsWith("You are legal."));
  assert.ok(!request.system_prompt.includes("Coder roles")); // the planner's facts are not its own
});

test("test_a_run_returns_its_usage_instead_of_keeping_it_on_the_agent", async () => {
  const usage = { input: 5, output: 7 };
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "ok", usage }));
  const dev = new DeveloperAgent(brain, new InMemorySessionStore(), { subagents: [] });
  const done = await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: "." }));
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
    const task = newAgentTask({ channel: "x", instruction: "go", cwd: "." });
    await a.run(task).catch((e: Error) => said.push(e.message));
  }
  assert.deepEqual(said, [
    "legal: boom",
    "inbox: boom",
    "developer: boom",
    "quality-assurance: boom",
  ]);
});

const QA_OUTPUT = {
  findings: [
    {
      title: "AI returns XML, SE expects JSON",
      body: "contract mismatch",
      priority: 1,
      confidence: 0.9,
      location: "contracts/api.md:3",
      kind: "integration",
      owner: "software-engineer",
    },
  ],
  unverified: [],
  summary: "broken contract",
  verified: [],
};

test("test_qa_agent_parses_and_resumes_its_own_session", async () => {
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s1", text: "", structured: QA_OUTPUT, cost_usd: 0.5 }),
    newBrainResult({
      session_id: "s1",
      text: "",
      structured: { ...QA_OUTPUT, findings: [] },
    }),
  );
  const qa = new ReviewAgent(brain, new InMemorySessionStore(), Role.QUALITY_ASSURANCE);
  const task = newAgentTask({ channel: "FEAT-1", instruction: "run acceptance tests", cwd: "." });

  const { output: first, cost } = await qa.run(task);
  const { output: second } = await qa.run(task);

  const found = first.findings[0];
  assert.ok(found.kind === BugKind.INTEGRATION && found.owner === Role.SOFTWARE_ENGINEER);
  assert.ok(cost === 0.5 && second.findings.length === 0);
  assert.equal(brain.requests[0].session_id, null);
  assert.equal(brain.requests[1].session_id, "s1");
  assert.deepEqual(brain.requests[0].tools, ["Read", "Glob", "Grep"]);
  assert.ok(brain.requests[0].sandbox.denied_commands.includes("Bash(git push*)"));
});

/** Writes a.py (twice, two tool shapes), fails to write b.py, reads c.py, patches d.py. */
class Writer extends FakeBrain {
  override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
    const patch = "*** Begin Patch\n*** Update File: sub/d.py\n@@\n*** End Patch";
    const calls: [string, string, Record<string, unknown>, boolean][] = [
      ["1", "Edit", { file_path: path.join(request.cwd, "a.py") }, false],
      ["2", "replace_string_in_file", { filePath: "a.py" }, false],
      ["3", "Write", { file_path: path.join(request.cwd, "b.py") }, true],
      ["4", "Read", { file_path: "c.py" }, false],
      ["5", "apply_patch", { input: patch }, false],
    ];
    for (const [call, tool, args, failed] of calls) {
      trace?.(newTraceEvent({ kind: "tool_use", text: "", tool, input: args, call }));
      trace?.(
        newTraceEvent({
          kind: "tool_result",
          text: "",
          input: failed ? { is_error: true } : null,
          call,
        }),
      );
    }
    return super.run(request, trace);
  }
}

test("test_a_change_lists_the_files_its_coder_was_seen_writing", async () => {
  // Not the coder's own list: every successful write call, repo-relative, once.
  const brain = new Writer(
    newBrainResult({
      session_id: "s",
      text: "",
      structured: { status: "changed", summary: "s", branch: "b" },
    }),
  );
  const coder = new CoderAgent(brain, new InMemorySessionStore(), Role.SOFTWARE_ENGINEER);
  const { output: change } = await coder.run(
    newAgentTask({ channel: "F", instruction: "x", cwd: tmpDir() }),
  );
  assert.deepEqual(change.files, ["a.py", "sub/d.py"]);
});

test("test_brain_error_becomes_agent_error_but_session_is_kept", async () => {
  const sessions = new InMemorySessionStore();
  const qa = new ReviewAgent(
    new FakeBrain(
      newBrainResult({ session_id: "s9", text: "", is_error: true, error: "max turns" }),
    ),
    sessions,
    Role.QUALITY_ASSURANCE,
  );

  await assert.rejects(
    qa.run(newAgentTask({ channel: "FEAT-2", instruction: "x", cwd: "." })),
    (e) => e instanceof AgentError && /quality-assurance: max turns/.test(e.message),
  );
  assert.equal(sessions.get("FEAT-2", Role.QUALITY_ASSURANCE), "s9");
});

test("test_plan_agent_turns_invalid_plan_into_agent_error", async () => {
  const bad = {
    tasks: [{ id: "a", role: "software-engineer", instruction: "", depends_on: ["a"] }],
  };
  const agent = new TechLeadAgent(
    new FakeBrain(newBrainResult({ session_id: "s", text: "", structured: bad })),
    new InMemorySessionStore(),
  );
  await assert.rejects(
    agent.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." })),
    (e) => e instanceof AgentError && /invalid plan/.test(e.message),
  );
});

test("test_a_plan_with_a_missing_key_is_an_invalid_plan_agent_error", async () => {
  const agent = new TechLeadAgent(
    new FakeBrain(
      newBrainResult({ session_id: "s", text: "", structured: { tasks: [{ id: "a" }] } }),
    ),
    new InMemorySessionStore(),
  );
  await assert.rejects(
    agent.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." })),
    (e) => e instanceof AgentError && /invalid plan: missing role/.test(e.message),
  );
});

test("test_each_agent_asks_for_mcp_servers_as_its_own_role_and_only_a_reader_says_read_only", async () => {
  const asked = async (
    make: (brain: FakeBrain) => { run: (t: ReturnType<typeof newAgentTask>) => Promise<unknown> },
  ) => {
    const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "t", structured: {} }));
    // the dummy output may not parse as the agent's own: the request is what is read
    await make(brain)
      .run(newAgentTask({ channel: "c", instruction: "go", cwd: "." }))
      .catch(() => undefined);
    return brain.requests[0].mcp;
  };
  const sessions = new InMemorySessionStore();
  assert.deepEqual(await asked((b) => new CoderAgent(b, sessions, Role.UI_ENGINEER)), {
    role: "ui-engineer",
    read_only: false,
  });
  assert.deepEqual(await asked((b) => new ReviewAgent(b, sessions, Role.QUALITY_ASSURANCE)), {
    role: "quality-assurance",
    read_only: true,
  });
  assert.deepEqual(await asked((b) => new TechLeadAgent(b, sessions)), {
    role: "tech-lead",
    read_only: true, // it may spawn a consultant, which changes nothing
  });
  assert.deepEqual(
    await asked((b) => new DepartmentAgent(b, sessions, { name: "legal", prompt: "p" })),
    {
      role: "legal", // a custom agent is asked for by its own name
      read_only: true,
    },
  );
  assert.equal(
    await asked((b) => new DeveloperAgent(b, sessions, { seat: "guest", subagents: [] })),
    null,
  );
  assert.equal(
    await asked((b) => new DeskAgent(b, sessions, { name: "inbox", prompt: "p" })),
    null,
  ); // the inbox keeps its own MCP fallback
  const kit = new Toolkit(
    [
      newHarnessTool({
        name: "vscode_edit",
        description: "",
        schema: {},
        handler: nop,
        writes: () => "a",
      }),
    ],
    { Edit: ["vscode_edit"] },
  );
  assert.equal(
    (await asked((b) => new CoderAgent(b, sessions, Role.UI_ENGINEER, { kit })))?.read_only,
    false, // an editor's file tool writes as Edit does
  );
});

test("test_the_idle_limit_is_read_against_the_clock_the_agent_is_given", async () => {
  class Hanging extends FakeBrain {
    override async run(_r: BrainRequest, _t?: Trace, signal?: AbortSignal): Promise<BrainResult> {
      await new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );
      throw new Error("unreachable");
    }
  }
  let t = 0;
  const lead = new TechLeadAgent(new Hanging(), new InMemorySessionStore(), {
    idleS: 0.2, // a poll every 0.1 s of real time
    now: () => (t += 3600), // an hour of the agent's time passes at every reading
  });
  await assert.rejects(
    lead.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." })),
    (e) => e instanceof AgentError && /no sign of work for 0\.2 s: stopped/.test(e.message),
  );
});
