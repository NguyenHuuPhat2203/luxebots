import assert from "node:assert/strict";
import { test } from "node:test";
import { costLine, FakeBrain, resultEvent } from "../src/brains/brain.ts";
import { newBrainRequest, newBrainResult, type RunCost } from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";

test("test_a_fake_brain_given_an_aborted_signal_rejects_and_records_nothing", async () => {
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "hi" }));
  const ask = newBrainRequest({ system_prompt: "", instruction: "x", cwd: "." });
  await assert.rejects(brain.run(ask, undefined, AbortSignal.abort()), (e) => isAbort(e));
  assert.deepEqual(brain.requests, []);
  assert.equal((await brain.run(ask)).text, "hi"); // the scripted result was not spent
});

test("test_cost_line_rounds_like_python_where_a_tie_goes_to_the_even_digit", () => {
  const line = (tokens: number, cost_usd = 0.04) =>
    costLine({ cost_usd, tokens, duration_ms: 3999 });
  assert.equal(line(1200), "$0.040  1.2k tok  3s");
  // exact binary ties: Python's round() takes the even digit, toFixed the upper one
  assert.equal(line(1250), "$0.040  1.2k tok  3s");
  assert.equal(line(2250), "$0.040  2.2k tok  3s");
  assert.equal(line(750), "$0.040  0.8k tok  3s");
  assert.equal(line(1750), "$0.040  1.8k tok  3s");
  assert.equal(line(0, 0.0625), "$0.062  0.0k tok  3s");
  // not ties in binary: the digit after is what the double really holds
  assert.equal(line(1150), "$0.040  1.1k tok  3s");
  assert.equal(line(1350), "$0.040  1.4k tok  3s");
  assert.equal(line(0, 0.0025), "$0.003  0.0k tok  3s");
  assert.equal(line(0, 0.1234), "$0.123  0.0k tok  3s");
  assert.equal(line(0, 2), "$2.000  0.0k tok  3s");
});

test("test_the_result_event_shows_what_a_run_has_to_say_else_its_cost_line", () => {
  const cost: RunCost = {
    cost_usd: 0.5,
    tokens: 2000,
    duration_ms: 7000,
    context_tokens: 10,
    output_tokens: 3,
    is_error: false,
  };
  const plain = resultEvent(cost, null);
  assert.deepEqual([plain.kind, plain.text], ["result", "$0.500  2.0k tok  7s"]);
  assert.deepEqual(plain.input, cost);
  assert.equal(resultEvent(cost, "bad").text, "bad");
  assert.equal(resultEvent(cost, "").text, "");
});
