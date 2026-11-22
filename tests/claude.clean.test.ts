import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { BrainError } from "../src/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/claude.ts";
import { newBrainRequest, newSubagent } from "../src/domain.ts";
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

test("test_an_effort_the_providers_do_not_take_is_left_to_the_default", async () => {
  const asked: Options[] = [];
  const query: QueryFn = ({ options }) => {
    asked.push(options);
    return (async function* (): AsyncGenerator<SDKMessage> {})();
  };
  const brain = new ClaudeBrain({ query });
  const subagents = [
    newSubagent({ name: "a", description: "d", prompt: "p", effort: "high" }),
    newSubagent({ name: "b", description: "d", prompt: "p", effort: "turbo" }),
  ];
  for (const effort of ["high", "turbo"]) {
    await brain.run({ ...ask(), effort, subagents }).catch(() => undefined); // no result: a BrainError
  }
  assert.deepEqual(
    asked.map((o) => o.effort),
    ["high", undefined],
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
