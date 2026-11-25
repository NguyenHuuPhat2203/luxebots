import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { AgentError, CoderAgent, ReviewAgent, TechLeadAgent } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import type { BrainRequest, BrainResult, Trace } from "../src/domain.ts";
import { BugKind, newAgentTask, newBrainResult, newTraceEvent, Role } from "../src/domain.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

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
