import assert from "node:assert/strict";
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
