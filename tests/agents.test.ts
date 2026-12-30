import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import {
  AgentError,
  agentFor,
  CoderAgent,
  ReviewAgent,
  TechLeadAgent,
} from "../src/agents/agents.ts";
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
  type TraceListener,
} from "../src/core/domain.ts";
import { tmpDir } from "./support/helpers.ts";

const nop = async (): Promise<string> => "";
const fn = (name: string) => newHarnessTool({ name, description: "", schema: {}, handler: nop });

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

/** Writes a.py (twice, two tool shapes), fails to write b.py, reads c.py, patches d.py. */
class Writer extends FakeBrain {
  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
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
          input: failed ? { isError: true } : null,
          call,
        }),
      );
    }
    return super.run(request, trace);
  }
}

test("test_the_qa_and_plan_agents_parse_their_answers_resume_their_session_and_refuse_a_bad_plan", async () => {
  {
    // qa agent parses and resumes its own session
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s1", text: "", structured: QA_OUTPUT, costUsd: 0.5 }),
      newBrainResult({
        sessionId: "s1",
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
    assert.equal(brain.requests[0].sessionId, null);
    assert.equal(brain.requests[1].sessionId, "s1");
    assert.deepEqual(brain.requests[0].tools, ["Read", "Glob", "Grep"]);
    assert.ok(brain.requests[0].sandbox.deniedCommands.includes("Bash(git push*)"));
  }

  {
    // a change lists the files its coder was seen writing
    // Not the coder's own list: every successful write call, repo-relative, once.
    const brain = new Writer(
      newBrainResult({
        sessionId: "s",
        text: "",
        structured: { status: "changed", summary: "s" },
      }),
    );
    const coder = new CoderAgent(brain, new InMemorySessionStore(), Role.SOFTWARE_ENGINEER);
    const { output: change } = await coder.run(
      newAgentTask({ channel: "F", instruction: "x", cwd: tmpDir() }),
    );
    assert.deepEqual(change.files, ["a.py", "sub/d.py"]);
  }

  {
    // plan agent turns invalid plan into agent error
    const bad = {
      tasks: [{ id: "a", role: "software-engineer", instruction: "", dependsOn: ["a"] }],
    };
    const agent = new TechLeadAgent(
      new FakeBrain(newBrainResult({ sessionId: "s", text: "", structured: bad })),
      new InMemorySessionStore(),
    );
    await assert.rejects(
      agent.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." })),
      (e) => e instanceof AgentError && /invalid plan/.test(e.message),
    );
  }

  {
    // a plan with a missing key is an invalid plan agent error
    const agent = new TechLeadAgent(
      new FakeBrain(
        newBrainResult({ sessionId: "s", text: "", structured: { tasks: [{ id: "a" }] } }),
      ),
      new InMemorySessionStore(),
    );
    await assert.rejects(
      agent.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." })),
      (e) => e instanceof AgentError && /invalid plan: missing role/.test(e.message),
    );
  }
});

test("test_a_planner_a_department_and_a_lent_kit_are_built_with_the_prompt_the_tools_and_the_functions_their_role_names", async () => {
  {
    // the planners prompt names the coder roles in plain words
    const brain = new FakeBrain(
      newBrainResult({
        sessionId: "s",
        text: "",
        structured: { tasks: [{ id: "a", role: "ui-engineer", instruction: "x" }] },
      }),
    );
    const lead = new TechLeadAgent(brain, new InMemorySessionStore());
    await lead.run(newAgentTask({ channel: "F", instruction: "plan", cwd: "." }));
    assert.match(
      brain.requests[0].systemPrompt,
      / Coder roles: ai-engineer, software-engineer, ui-engineer\. Tools per role: /,
    );
    assert.ok(!brain.requests[0].systemPrompt.includes("<Role."));
  }

  {
    // a lent kit keeps the functions the agent was built with
    const kit = new Toolkit([fn("read_file")], {
      Read: ["read_file"],
      Glob: [],
      Grep: [],
      Edit: [],
      Write: [],
    });
    const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok" }));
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
  }

  {
    // a department answers in free text with the read tools and no team
    const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "hello", costUsd: 0.3 }));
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
    assert.deepEqual([request.maxCalls, request.maxBudgetUsd], [40, 2.0]);
    assert.equal(request.outputSchema, null);
    assert.ok(request.systemPrompt.startsWith("You are legal."));
    assert.ok(!request.systemPrompt.includes("Coder roles")); // the planner's facts are not its own
  }

  {
    // each agent asks for mcp servers as its own role and only a reader says read only
    const asked = async (
      make: (brain: FakeBrain) => { run: (t: ReturnType<typeof newAgentTask>) => Promise<unknown> },
    ) => {
      const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "t", structured: {} }));
      // the dummy output may not parse as the agent's own: the request is what is read
      await make(brain)
        .run(newAgentTask({ channel: "c", instruction: "go", cwd: "." }))
        .catch(() => undefined);
      return brain.requests[0].mcp;
    };
    const sessions = new InMemorySessionStore();
    assert.deepEqual(await asked((b) => new CoderAgent(b, sessions, Role.UI_ENGINEER)), {
      role: "ui-engineer",
      readOnly: false,
    });
    assert.deepEqual(await asked((b) => new ReviewAgent(b, sessions, Role.QUALITY_ASSURANCE)), {
      role: "quality-assurance",
      readOnly: true,
    });
    assert.deepEqual(await asked((b) => new TechLeadAgent(b, sessions)), {
      role: "tech-lead",
      readOnly: true, // it may spawn a consultant, which changes nothing
    });
    assert.deepEqual(
      await asked((b) => new DepartmentAgent(b, sessions, { name: "legal", prompt: "p" })),
      {
        role: "legal", // a custom agent is asked for by its own name
        readOnly: true,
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
      (await asked((b) => new CoderAgent(b, sessions, Role.UI_ENGINEER, { kit })))?.readOnly,
      false, // an editor's file tool writes as Edit does
    );
  }
});

test("test_a_run_returns_its_usage_labels_its_errors_with_its_own_name_and_keeps_its_session_when_the_brain_fails", async () => {
  {
    // a run returns its usage instead of keeping it on the agent
    const usage = { input: 5, output: 7 };
    const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok", usage }));
    const dev = new DeveloperAgent(brain, new InMemorySessionStore(), { subagents: [] });
    const done = await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: "." }));
    assert.deepEqual(done.usage, usage);
    assert.ok(!("usage" in dev));
  }

  {
    // an agents error is labelled with its own name not the role it runs under
    const failing = () =>
      new FakeBrain(newBrainResult({ sessionId: "s", text: "", isError: true, error: "boom" }));
    const sessions = new InMemorySessionStore();
    const agents = [
      new DepartmentAgent(failing(), sessions, { name: "legal", prompt: "You are legal." }),
      new DeskAgent(failing(), sessions, { name: "inbox", prompt: "You read mail." }),
      new DeveloperAgent(failing(), sessions, { subagents: [] }),
      agentFor(Role.QUALITY_ASSURANCE, failing(), sessions),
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
  }

  {
    // brain error becomes agent error but session is kept
    const sessions = new InMemorySessionStore();
    const qa = new ReviewAgent(
      new FakeBrain(
        newBrainResult({ sessionId: "s9", text: "", isError: true, error: "max turns" }),
      ),
      sessions,
      Role.QUALITY_ASSURANCE,
    );

    await assert.rejects(
      qa.run(newAgentTask({ channel: "FEAT-2", instruction: "x", cwd: "." })),
      (e) => e instanceof AgentError && /quality-assurance: max turns/.test(e.message),
    );
    assert.equal(sessions.get("FEAT-2", Role.QUALITY_ASSURANCE), "s9");
  }

  {
    // the idle limit is read against the clock the agent is given
    class Hanging extends FakeBrain {
      override async run(
        _r: BrainRequest,
        _t?: TraceListener,
        signal?: AbortSignal,
      ): Promise<BrainResult> {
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
  }
});
