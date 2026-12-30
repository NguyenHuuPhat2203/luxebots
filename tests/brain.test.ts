import assert from "node:assert/strict";
import { test } from "node:test";
import { googleRoute } from "../src/brains/antigravity.ts";
import {
  BrainError,
  ByModel,
  costLine,
  FakeBrain,
  resultEvent,
  runCost,
  Shaped,
  UnsupportedRequestError,
} from "../src/brains/brain.ts";
import { openaiRoute } from "../src/brains/codex.ts";
import {
  newBrainRequest,
  newBrainResult,
  type RunCost,
  type TraceEvent,
} from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";

test("test_a_fake_brain_answers_in_order_traces_each_result_records_requests_and_stops_for_an_abort_or_when_dry", async () => {
  {
    // a fake brain given an aborted signal rejects and records nothing
    const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "hi" }));
    const ask = newBrainRequest({ systemPrompt: "", instruction: "x", cwd: "." });
    await assert.rejects(brain.run(ask, undefined, AbortSignal.abort()), (e) => isAbort(e));
    assert.deepEqual(brain.requests, []);
    assert.equal((await brain.run(ask)).text, "hi"); // the scripted result was not spent
  }

  {
    // a fake brain answers in order traces each result and says when it ran dry
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "1", text: "first" }),
      newBrainResult({ sessionId: "2", text: "", structured: { a: 1 } }),
    );
    brain.queue(newBrainResult({ sessionId: "3", text: "late" }));
    const ask = newBrainRequest({ systemPrompt: "", instruction: "x", cwd: "." });
    const seen: TraceEvent[] = [];
    const got = [];
    for (let i = 0; i < 3; i++)
      got.push(await brain.run({ ...ask, instruction: `q${i}` }, (e) => seen.push(e)));
    assert.deepEqual(
      got.map((r) => r.sessionId),
      ["1", "2", "3"],
    );
    assert.deepEqual(
      seen.map((e) => [e.kind, e.text]),
      [
        ["result", "first"],
        ["result", "{'a': 1}"], // no text: the structure, as Python shows it
        ["result", "late"],
      ],
    );
    assert.deepEqual(
      brain.requests.map((r) => r.instruction),
      ["q0", "q1", "q2"],
    );
    await assert.rejects(
      brain.run(ask),
      (e) => e instanceof BrainError && /no scripted result/.test(e.message),
    );
    assert.equal(brain.requests.length, 4); // the one nobody answered is logged too
  }
});

test("test_a_run_cost_is_counted_rounded_and_worded_as_python_would", () => {
  {
    // cost line rounds like python where a tie goes to the even digit
    const line = (tokens: number, costUsd = 0.04) =>
      costLine({ costUsd, tokens, durationMs: 3999 });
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
  }

  {
    // the result event shows what a run has to say else its cost line
    const cost: RunCost = {
      costUsd: 0.5,
      tokens: 2000,
      durationMs: 7000,
      contextTokens: 10,
      outputTokens: 3,
      isError: false,
    };
    const plain = resultEvent(cost, null);
    assert.deepEqual([plain.kind, plain.text], ["result", "$0.500  2.0k tok  7s"]);
    assert.deepEqual(plain.input, cost);
    assert.equal(resultEvent(cost, "bad").text, "bad");
    assert.equal(resultEvent(cost, "").text, "");
  }

  {
    // the run cost counts every kind of token and keeps a window only when given
    const usage = {
      input: 1,
      cacheRead: 20,
      cacheWrite: 300,
      cacheWrite1h: 4000,
      output: 50000,
      context: 7,
    };
    assert.deepEqual(runCost(usage, 0.25, 900, true), {
      costUsd: 0.25,
      tokens: 50321, // the 1 h write is a part of cache_write: not counted twice
      durationMs: 900,
      contextTokens: 7,
      outputTokens: 50000,
      isError: true,
    });
    assert.equal(runCost(usage, 0, 0, false, 200_000).contextWindow, 200_000);
    assert.ok(!("contextWindow" in runCost(usage, 0, 0, false, 0)));
  }
});

test("test_by_model_sends_a_request_to_the_provider_its_model_names_and_never_across_sessions", async () => {
  const dir = ".";
  const ask = (model: string, sessionId: string | null) =>
    newBrainRequest({ systemPrompt: "", instruction: "x", cwd: dir, model, sessionId });
  const ok = newBrainResult({ sessionId: "s", text: "" });
  const main = new FakeBrain(ok, ok, ok, ok);
  const cx = new FakeBrain(ok, ok);
  const gm = new FakeBrain(ok, ok);
  const brain = new ByModel(main, [openaiRoute(cx), googleRoute(gm)]);
  for (const [model, session] of [
    ["opus", "openai:T1"], // another provider's thread: dropped
    ["opus", "claude-1"], // its own: kept
    ["opus", ""], // none: stays none
    ["openai", "claude-1"],
    ["openai/m", "openai:T1"],
    ["google", "openai:T1"],
    ["google/gemini-4-neon", "google:G1"],
    ["haiku", "google:G1"],
  ] as const) {
    await brain.run(ask(model, session === "" ? null : session));
  }
  assert.deepEqual(
    main.requests.map((r) => r.sessionId),
    [null, "claude-1", null, null],
  );
  assert.deepEqual(
    cx.requests.map((r) => r.sessionId),
    [null, "openai:T1"],
  );
  assert.deepEqual(
    gm.requests.map((r) => r.sessionId),
    [null, "google:G1"],
  );
  assert.deepEqual(
    cx.requests.map((r) => r.model),
    ["openai", "openai/m"],
  );

  // a provider that is not on this server: a refusal no retry can change
  for (const [route, name] of [
    [openaiRoute(null), "OpenAI"],
    [googleRoute(null), "Google"],
  ] as const) {
    const model = name === "OpenAI" ? "openai" : "google";
    await assert.rejects(
      new ByModel(main, [route]).run(ask(model, null)),
      (e) =>
        e instanceof UnsupportedRequestError &&
        !(e instanceof BrainError) &&
        e.reason === "not_served" &&
        e.message === `${name} is not available on this server`,
    );
  }
  // a trace and an abort go through to the provider
  const seen: TraceEvent[] = [];
  gm.queue(ok);
  await brain.run(ask("google", null), (e) => seen.push(e));
  assert.deepEqual(
    seen.map((e) => e.kind),
    ["result"],
  );
  await assert.rejects(brain.run(ask("openai", null), undefined, AbortSignal.abort()), (e) =>
    isAbort(e),
  );
});

test("test_a_shaped_brain_reshapes_every_request_and_words_the_refusals_it_gets", async () => {
  const ok = newBrainResult({ sessionId: "s", text: "" });
  const inner = new FakeBrain(ok);
  const shaped = new Shaped(
    inner,
    (r) => ({ ...r, trusted: false }),
    (u) => new UnsupportedRequestError(u.reason, `project: ${u.message}`),
  );
  await shaped.run(newBrainRequest({ systemPrompt: "", instruction: "x", cwd: "." }));
  assert.equal(inner.requests[0].trusted, false);
  const refusing = new Shaped(
    new ByModel(new FakeBrain(), [openaiRoute(null)]),
    (r) => r,
    (u) => new UnsupportedRequestError(u.reason, `project: ${u.message}`),
  );
  await assert.rejects(
    refusing.run(
      newBrainRequest({ systemPrompt: "", instruction: "x", cwd: ".", model: "openai" }),
    ),
    (e) =>
      e instanceof UnsupportedRequestError &&
      e.reason === "not_served" &&
      e.message === "project: OpenAI is not available on this server",
  );
  // any other failure passes through as it is
  const boom = new Shaped(
    new FakeBrain(),
    (r) => r,
    (u) => u,
  ); // nothing scripted: a BrainError
  await assert.rejects(
    boom.run(newBrainRequest({ systemPrompt: "", instruction: "x", cwd: "." })),
    (e) => e instanceof BrainError && !(e instanceof UnsupportedRequestError),
  );
});
