import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { HookCallback, HookInput, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { BrainError } from "../src/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/claude.ts";
import { ValueError } from "../src/compat.ts";
import { type BrainRequest, newBrainRequest, newSubagent } from "../src/domain.ts";
import { tmpDir } from "./helpers.ts";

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

const preTool = (tool_name: string, tool_input: unknown): HookInput => ({
  ...base,
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input,
  tool_use_id: "u",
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
  const hooks = await hooksOf({ before_write: (p) => kept.push(p) });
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

test("test_without_before_write_no_file_is_kept", async () => {
  assert.equal((await hooksOf({})).PreToolUse, undefined);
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
