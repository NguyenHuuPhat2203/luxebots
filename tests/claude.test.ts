import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type {
  CanUseTool,
  HookCallback,
  HookInput,
  Options,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { BrainError } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/brains/claude.ts";
import {
  type BrainRequest,
  newBrainRequest,
  newSubagent,
  type ShellWatch,
} from "../src/core/domain.ts";
import { ValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

const ask = () => newBrainRequest({ system_prompt: "", instruction: "x", cwd: tmpDir() });

test("test_a_claude_code_crash_is_a_brain_error_the_caller_can_retry", async () => {
  const crash = new Error("Claude Code process exited with code 1");
  const query: QueryFn = () =>
    // biome-ignore lint/correctness/useYield: a stream that fails before any message
    (async function* (): AsyncGenerator<SDKMessage> {
      throw crash;
    })();
  await assert.rejects(new ClaudeBrain({ query }).run(ask()), (e) => {
    assert.ok(e instanceof BrainError);
    assert.equal(e.message, "Claude Code process exited with code 1");
    assert.equal(e.cause, crash);
    return true;
  });
});

test("test_a_brain_error_from_inside_the_stream_is_not_wrapped_twice", async () => {
  const failed = new BrainError("auth failed");
  const query: QueryFn = () =>
    // biome-ignore lint/correctness/useYield: a stream that fails before any message
    (async function* (): AsyncGenerator<SDKMessage> {
      throw failed;
    })();
  await assert.rejects(new ClaudeBrain({ query }).run(ask()), (e) => e === failed);
});

test("test_no_effort_is_left_to_the_default", async () => {
  const asked: Options[] = [];
  const query: QueryFn = ({ options }) => {
    asked.push(options);
    return (async function* (): AsyncGenerator<SDKMessage> {})();
  };
  const brain = new ClaudeBrain({ query });
  const subagents = [
    newSubagent({ name: "a", description: "d", prompt: "p", effort: "high" }),
    newSubagent({ name: "b", description: "d", prompt: "p", effort: null }),
  ];
  for (const effort of ["high", "low"] as const) {
    await brain.run({ ...ask(), effort, subagents }).catch(() => undefined); // no result: a BrainError
  }
  assert.deepEqual(
    asked.map((o) => o.effort),
    ["high", "low"],
  );
  assert.equal(asked[0]?.agents?.a?.effort, "high");
  assert.equal(asked[0]?.agents?.b?.effort, undefined);
});

/** A stream of one finished run, as the SDK sends it. */
const finished: QueryFn = () =>
  (async function* (): AsyncGenerator<SDKMessage> {
    yield {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "done",
      session_id: "s1",
      total_cost_usd: 0.5,
      usage: {
        input_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
        output_tokens: 0,
      },
      duration_ms: 1,
    } as unknown as SDKMessage;
  })();

test("test_a_ledger_write_that_fails_after_a_result_is_not_a_retryable_brain_error", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "taken");
  writeFileSync(file, "");
  // the ledger's folder is a file: the write after the result fails
  const brain = new ClaudeBrain({ query: finished, ledger: path.join(file, "ledger.json") });
  await assert.rejects(brain.run(ask()), (e) => !(e instanceof BrainError));
});

test("test_a_trace_callback_that_throws_is_not_a_retryable_brain_error", async () => {
  const boom = new Error("the trace sink broke");
  const brain = new ClaudeBrain({ query: finished });
  await assert.rejects(
    brain.run(ask(), () => {
      throw boom;
    }),
    (e) => e === boom,
  );
});

test("test_a_result_without_the_cache_split_still_yields_its_run", async () => {
  const query: QueryFn = () =>
    (async function* (): AsyncGenerator<SDKMessage> {
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "done",
        session_id: "s1",
        total_cost_usd: 0.5,
        duration_ms: 1,
        usage: {
          input_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          output_tokens: 2,
        },
      } as unknown as SDKMessage;
    })();
  const result = await new ClaudeBrain({ query }).run(ask());
  assert.equal(result.text, "done");
  assert.equal(result.cost_usd, 0.5);
  assert.equal(result.usage.cache_write_1h, 0);
});

test("test_a_broken_ledger_file_is_an_error_that_names_the_file", () => {
  const file = path.join(tmpDir(), "costs.json");
  writeFileSync(file, "{not json");
  assert.throws(
    () => new ClaudeBrain({ query: finished, ledger: file }),
    (e) => e instanceof ValueError && e.message.startsWith(file),
  );
});

const signal = new AbortController().signal;
const base = { session_id: "s", transcript_path: "", cwd: "" };

/** The hooks of one run, as the SDK gets them. */
async function hooksOf(request: Partial<BrainRequest>): Promise<NonNullable<Options["hooks"]>> {
  let hooks: Options["hooks"];
  const query: QueryFn = (params) => {
    hooks = params.options.hooks;
    return finished(params);
  };
  await new ClaudeBrain({ query }).run({ ...ask(), tools: ["Read"], ...request });
  assert.ok(hooks);
  return hooks;
}

const run = (hook: HookCallback | undefined, input: HookInput) => {
  assert.ok(hook);
  return hook(input, undefined, { signal });
};

const preTool = (tool_name: string, tool_input: unknown, tool_use_id = "u"): HookInput => ({
  ...base,
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input,
  tool_use_id,
});

const postTool = (tool_name: string, tool_input: unknown): HookInput => ({
  ...base,
  hook_event_name: "PostToolUse",
  tool_name,
  tool_input,
  tool_response: null,
  tool_use_id: "u",
});

const stopping: HookInput = { ...base, hook_event_name: "Stop", stop_hook_active: false };

test("test_the_file_a_claude_code_tool_is_about_to_write_goes_to_before_write", async () => {
  const kept: string[] = [];
  const hooks = await hooksOf({
    before_write: (p) => {
      kept.push(p);
      return null;
    },
  });
  const matcher = hooks.PreToolUse?.[0];
  assert.equal(matcher?.matcher, "Edit|Write|MultiEdit|NotebookEdit");
  const keep = matcher?.hooks[0];
  await run(keep, preTool("Write", { file_path: "a.ts" }));
  await run(keep, preTool("NotebookEdit", { notebook_path: "n.ipynb" }));
  await run(keep, preTool("Read", { file_path: "b.ts" })); // reads nothing to keep
  await run(keep, preTool("Edit", {})); // no path
  await run(keep, postTool("Write", { file_path: "c.ts" })); // another event
  assert.deepEqual(kept, ["a.ts", "n.ipynb"]);
});

test("test_a_write_that_before_write_refuses_is_denied_with_its_text_for_the_model", async () => {
  const hooks = await hooksOf({
    before_write: (p) => (p === "held.ts" ? "held.ts is held by chat web:2" : null),
  });
  const keep = hooks.PreToolUse?.[0]?.hooks[0];
  assert.deepEqual(await run(keep, preTool("Edit", { file_path: "held.ts" })), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "held.ts is held by chat web:2",
    },
  });
  assert.deepEqual(await run(keep, preTool("Write", { file_path: "free.ts" })), {});
});

test("test_without_before_write_no_file_is_kept", async () => {
  assert.equal((await hooksOf({})).PreToolUse, undefined);
});

test("test_a_turn_that_reads_only_its_repo_is_denied_every_read_outside_it", async () => {
  const repo = tmpDir();
  mkdirSync(path.join(repo, "src"));
  symlinkSync(tmpDir(), path.join(repo, "link"), "junction"); // a folder inside that leads out
  const hooks = await hooksOf({ cwd: repo, read_root: repo });
  const reads = hooks.PreToolUse?.find((m) => m.matcher === "Read|Grep|Glob")?.hooks[0];
  const denied = async (tool: string, input: Record<string, unknown>) =>
    "hookSpecificOutput" in (await run(reads, preTool(tool, input)));
  const up = path.dirname(repo);
  for (const [tool, input] of [
    ["Read", { file_path: path.join(repo, "src", "a.ts") }],
    ["Read", { file_path: "src/a.ts" }],
    ["Grep", { pattern: "x" }],
    ["Grep", { pattern: "x", path: "src" }],
    ["Glob", { pattern: "src/**/*.ts" }],
    ["Glob", { pattern: "**/*.md", path: path.join(repo, "src") }],
  ] as const) {
    assert.equal(await denied(tool, input), false, `${tool} ${JSON.stringify(input)}`);
  }
  for (const [tool, input] of [
    ["Read", { file_path: path.join(repo, "..", "secret.json") }],
    ["Read", { file_path: "~/.ssh/id_rsa" }],
    ["Read", { file_path: path.join(repo, "link", "a.txt") }],
    ["Grep", { pattern: "x", path: up }],
    ["Glob", { pattern: "../**/*.json" }],
    ["Glob", { pattern: "{src,..}/*.json" }],
    ["Glob", { pattern: "**/*.json", path: up }],
    ["Glob", { pattern: `${up.replaceAll("\\", "/")}/**/*.json` }],
  ] as const) {
    assert.equal(await denied(tool, input), true, `${tool} ${JSON.stringify(input)}`);
  }
  assert.deepEqual(await run(reads, preTool("Read", { file_path: "~/x" })), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        "~/x is outside the repo: in this chat only the repo's own files are read.",
    },
  });
});

test("test_before_stop_sends_the_agent_back_to_work_with_its_text", async () => {
  const asked: boolean[] = [];
  const says = ["checks failed", null];
  const hooks = await hooksOf({
    before_stop: async (wroteFile) => {
      asked.push(wroteFile);
      return says.shift() ?? null;
    },
  });
  const stop = hooks.Stop?.[0]?.hooks[0];
  assert.deepEqual(await run(stop, stopping), { decision: "block", reason: "checks failed" });
  await run(hooks.PostToolUse?.[0]?.hooks[1], postTool("Write", { file_path: "a.ts" }));
  assert.deepEqual(await run(stop, stopping), {}); // it said nothing: the agent may stop
  assert.deepEqual(asked, [false, true]);
});

test("test_the_crew_is_asked_for_before_before_stop_is", async () => {
  let asked = 0;
  const hooks = await hooksOf({
    after_edits: ["review"],
    before_stop: async () => {
      asked++;
      return null;
    },
  });
  await run(hooks.PostToolUse?.[0]?.hooks[1], postTool("Write", { file_path: "a.ts" }));
  const back = await run(hooks.Stop?.[0]?.hooks[0], stopping);
  assert.ok("decision" in back && back.decision === "block");
  assert.equal(asked, 0);
});

test("test_a_stop_without_before_stop_lets_the_agent_stop", async () => {
  const hooks = await hooksOf({});
  assert.deepEqual(await run(hooks.Stop?.[0]?.hooks[0], stopping), {});
});

/** A shell watch that writes down each call as `before <id> <background>` or `after <id>`. */
function watching(): { calls: string[]; watch: ShellWatch } {
  const calls: string[] = [];
  return {
    calls,
    watch: {
      before: async (id, background) => void calls.push(`before ${id} ${background}`),
      after: async (id, over) => void calls.push(over ? `after ${id} over` : `after ${id}`),
    },
  };
}

test("test_a_bash_call_is_watched_from_its_pre_hook_to_its_result_failure_or_denial", async () => {
  const { calls, watch } = watching();
  const hooks = await hooksOf({ before_write: () => null, watch_shell: watch });
  const [, shell] = hooks.PreToolUse ?? [];
  assert.equal(hooks.PreToolUse?.[0]?.matcher, "Edit|Write|MultiEdit|NotebookEdit"); // the file tools' hook stays first
  assert.equal(shell?.matcher, "Bash");
  const start = shell?.hooks[0];
  await run(start, preTool("Bash", { command: "ls" }, "u1"));
  await run(start, preTool("Bash", { command: "npm start", run_in_background: true }, "u2"));
  const bash = (event: string) => ({
    ...base,
    hook_event_name: event,
    tool_name: "Bash",
    tool_input: {},
  });
  const done = hooks.PostToolUse?.[1];
  assert.equal(done?.matcher, "Bash");
  assert.equal(hooks.PostToolUse?.[0]?.matcher, undefined); // the budget and crew hooks stay first
  await run(done?.hooks[0], {
    ...bash("PostToolUse"),
    tool_response: null,
    tool_use_id: "u1",
  } as HookInput);
  assert.equal(hooks.PostToolUseFailure?.[0]?.matcher, "Bash");
  await run(hooks.PostToolUseFailure?.[0]?.hooks[0], {
    ...bash("PostToolUseFailure"),
    error: "exit 1",
    tool_use_id: "u2",
  } as HookInput);
  assert.equal(hooks.PermissionDenied?.[0]?.matcher, "Bash");
  await run(hooks.PermissionDenied?.[0]?.hooks[0], {
    ...bash("PermissionDenied"),
    reason: "no",
    tool_use_id: "u3",
  } as HookInput);
  await run(start, postTool("Bash", {})); // `start` takes only its own event
  assert.deepEqual(calls, [
    "before u1 false",
    "before u2 true",
    "after u1", // a result: a command run in the background would stay watched
    "after u2 over", // a failure: nothing is running
    "after u3 over", // a denial: it will not run
  ]);
});

test("test_without_watch_shell_no_command_is_watched", async () => {
  const hooks = await hooksOf({ before_write: () => null });
  assert.equal(hooks.PreToolUse?.length, 1);
  assert.equal(hooks.PostToolUse?.length, 1);
  assert.equal(hooks.PostToolUseFailure, undefined);
  assert.equal(hooks.PermissionDenied, undefined);
});

test("test_a_denied_bash_command_ends_its_watch_and_an_allowed_one_does_not", async () => {
  const { calls, watch } = watching();
  let verdict: string | null = "no";
  let options: Options | undefined;
  const query: QueryFn = (params) => {
    options = params.options;
    return finished(params);
  };
  await new ClaudeBrain({ query }).run({
    ...ask(),
    tools: ["Read", "Bash"],
    approval: "exec",
    can_use_tool: async () => verdict,
    watch_shell: watch,
  });
  const can = options?.canUseTool as CanUseTool;
  const extra = (toolUseID: string) => ({ signal, toolUseID, requestId: "r" });
  assert.equal((await can("Bash", { command: "rm x" }, extra("t1")))?.behavior, "deny");
  assert.equal((await can("Edit", {}, extra("t2")))?.behavior, "deny"); // not a command
  verdict = null;
  assert.equal((await can("Bash", { command: "ls" }, extra("t3")))?.behavior, "allow");
  assert.deepEqual(calls, ["after t1 over"]); // t3 ends with its result, not here
});
