import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BrainError } from "../src/brains/brain.ts";
import { CodexBrain, isOpenAI } from "../src/brains/codex.ts";
import {
  asEffort,
  type BrainRequest,
  type BrainResult,
  newBrainRequest,
  type TraceEvent,
} from "../src/core/domain.ts";
import { tmpDir, tmpSecrets, withEnv } from "./support/helpers.ts";

// What every CLI engine does the same (refusals, notes, key, abort, results) is in cli.test.ts.

const inp = (e: TraceEvent | undefined) => (e?.input ?? {}) as Record<string, unknown>;

/** A fake `codex` that logs argv and the prompt, then prints the events its file holds. */
const FAKE = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), stdin }));
for (const line of fs.readFileSync(process.env.FAKE_EVENTS, "utf8").split("\\n")) console.log(line.trim());
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

type Ev = Record<string, unknown>;
const item = (kind: string, done: boolean, kw: Ev = {}): Ev => ({
  type: done ? "item.completed" : "item.started",
  item: { id: "i1", type: kind, ...kw },
});

const THREAD = { type: "thread.started", thread_id: "T1" };
const DONE = {
  type: "turn.completed",
  usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 },
};

interface Played {
  result: BrainResult;
  seen: TraceEvent[];
  argv: string[];
  stdin: string;
  dir: string;
}

/** One run of a CodexBrain whose program prints `events`; `kw` shapes a plain read-only request. */
async function play(events: Ev[], kw: Partial<BrainRequest> = {}, exit = 0): Promise<Played> {
  const dir = tmpDir();
  const script = path.join(dir, "fake_codex.js");
  writeFileSync(script, FAKE, "utf8");
  writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));
  const request = newBrainRequest({
    system_prompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "openai",
    tools: ["Read"],
    claude_code: false,
    ...kw,
  });
  const seen: TraceEvent[] = [];
  const logFile = path.join(dir, "log.json");
  const result = await withEnv(
    { FAKE_LOG: logFile, FAKE_EVENTS: path.join(dir, "events.jsonl"), FAKE_EXIT: String(exit) },
    () =>
      new CodexBrain(tmpSecrets(), [process.execPath, script]).run(request, (e) => seen.push(e)),
  );
  const { argv, stdin } = JSON.parse(readFileSync(logFile, "utf8"));
  return { result, seen, argv, stdin, dir };
}

const results = (seen: TraceEvent[]) => seen.filter((e) => e.kind === "tool_result");
const uses = (seen: TraceEvent[]) => seen.filter((e) => e.kind === "tool_use");

test("test_is_openai", () => {
  for (const [model, want] of [
    ["openai", true],
    ["openai/gpt-5", true],
    ["openai/", true],
    ["opus", false],
    ["codex", false], // old names and a session id are no model
    ["openai:T1", false],
    ["openaiish", false],
    ["", false],
  ] as const) {
    assert.equal(isOpenAI(model), want, model);
  }
});

test("test_events_become_trace_usage_and_a_result", async () => {
  const { result, seen } = await play([
    THREAD,
    { type: "turn.started" },
    item("reasoning", true, { text: "hmm" }),
    item("reasoning", true, { text: "  " }), // blank thinking shows nothing
    item("command_execution", false, { command: "ls" }),
    item("command_execution", true, { command: "ls", aggregated_output: "boom", exit_code: 2 }),
    item("web_search", false, { query: "q" }),
    item("agent_message", true, { text: "  " }), // a blank answer is not shown
    item("agent_message", true, { text: "answer" }),
    item("unknown_kind", true, {}),
    DONE,
  ]);
  assert.deepEqual(
    [result.session_id, result.text, result.is_error, result.cost_usd],
    ["openai:T1", "answer", false, 0.0],
  );
  assert.deepEqual(result.usage, {
    input: 40,
    cache_read: 60,
    cache_write: 0,
    cache_write_1h: 0,
    output: 7,
    context: 0,
  });
  assert.deepEqual(
    seen.slice(0, -1).map((e) => [e.kind, e.tool, e.text]),
    [
      ["text", null, "hmm"], // its reasoning, as the thinking it is
      ["tool_use", "Bash", "ls"],
      ["tool_result", "Bash", "boom"],
      ["tool_use", "WebSearch", "q"],
      ["text", null, "answer"],
    ],
  );
  assert.deepEqual(seen[0].input, { thinking: true });
  assert.equal(inp(seen[2]).is_error, true);
  assert.equal(inp(seen[2]).exit_code, 2);
  assert.equal(typeof inp(seen[2]).duration_ms, "number");
  assert.ok(seen[1].call === seen[2].call && seen[2].call === "i1");
  const last = seen[seen.length - 1];
  assert.equal(last.kind, "result");
  assert.equal(last.input?.tokens, 107);
  assert.equal(last.input?.is_error, false);

  // a turn that reports no usage, or an empty one, or only some of it: zeros for the rest
  const zeros = {
    input: 0,
    cache_read: 0,
    cache_write: 0,
    cache_write_1h: 0,
    output: 0,
    context: 0,
  };
  for (const [usage, want] of [
    [undefined, zeros],
    [{}, zeros],
    [{ output_tokens: 5 }, { ...zeros, output: 5 }],
    [
      { input_tokens: 10, cached_input_tokens: 4 },
      { ...zeros, input: 6, cache_read: 4 },
    ],
  ] as const) {
    const turn = await play([THREAD, { type: "turn.completed", usage }]);
    assert.deepEqual(turn.result.usage, want, JSON.stringify(usage));
    assert.equal(turn.result.is_error, false);
  }
});

test("test_a_command_keeps_the_end_of_its_output_its_exit_code_and_what_a_known_cli_says", async () => {
  const output = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`).join("\n");
  const rows = Array.from({ length: 60 }, (_, i) => `✔ case ${i} (1.2ms)`).join("\n");
  const { seen } = await play([
    THREAD,
    item("command_execution", false, { command: "ls" }),
    item("command_execution", true, { command: "ls", aggregated_output: output, exit_code: 0 }),
    item("command_execution", false, { command: "npm test" }),
    item("command_execution", true, {
      command: "npm test",
      aggregated_output: `${rows}\nℹ tests 60\nℹ pass 60\nℹ fail 0`,
      exit_code: 0,
    }),
    item("command_execution", false, { command: "ls" }),
    item("command_execution", true, { command: "ls", aggregated_output: "a", exit_code: 0 }),
    item("command_execution", false, { command: "true" }),
    item("command_execution", true, { command: "true" }), // no output, no exit code: nothing to show
    DONE,
  ]);
  const [long, tests, ls, bare] = results(seen);
  const kept = (long?.text ?? "").split("\n");
  assert.equal(kept.length, 40);
  assert.equal(kept[0], "row 61");
  assert.equal(kept.at(-1), "row 100");
  assert.equal(inp(long).exit_code, 0);
  assert.equal(inp(long).total_lines, 100);
  assert.equal(inp(long).clip, "tail");
  assert.ok(!("is_error" in (long?.input ?? {})));
  assert.deepEqual((inp(tests).view as { meter?: unknown }).meter, {
    label: "tests passed",
    done: 60,
    total: 60,
  });
  assert.ok(!("view" in inp(ls)));
  assert.equal(bare?.text, "");
  assert.ok(!("exit_code" in inp(bare)) && !("is_error" in inp(bare)));
});

test("test_an_mcp_call_a_web_search_and_a_file_change_carry_their_input_and_end_in_a_result", async () => {
  const call = { server: "mem", tool: "recall", arguments: { q: "x" } };
  const { seen } = await play([
    THREAD,
    item("mcp_tool_call", false, call),
    item("mcp_tool_call", true, { ...call, result: { content: [{ text: "found 2" }] } }),
    item("mcp_tool_call", true, { ...call, result: null, error: { message: "denied" } }),
    item("mcp_tool_call", true, {
      ...call,
      result: { content: [{ text: "a" }, {}, { text: "b" }] },
    }),
    item("mcp_tool_call", true, { ...call, result: null }), // neither a result nor an error
    item("command_execution", false, { id: "c", command: "ls -la" }),
    item("web_search", false, { id: "w", query: "node 24" }),
    item("web_search", true, { id: "w", query: "node 24" }),
    item("file_change", false, { id: "f", changes: [{ path: "a.ts" }, { path: "b.ts" }, {}] }),
    item("file_change", true, { id: "f" }),
    item("mcp_tool_call", false, { id: "m", server: "s", tool: "t", arguments: '{"query":"q"}' }),
    item("mcp_tool_call", false, { id: "m2", server: "s", tool: "t", arguments: "not json" }),
    item("mcp_tool_call", false, { id: "m3", server: "s", tool: "t", arguments: "[1]" }),
    item("mcp_tool_call", false, { id: "m4", server: "s", tool: "t" }),
    DONE,
  ]);
  const [ok, failed, joined, empty] = results(seen);
  assert.deepEqual([ok?.text, ok?.call, ok?.tool], ["found 2", "i1", "mem.recall"]);
  assert.equal(typeof inp(ok).duration_ms, "number");
  assert.deepEqual([failed?.text, inp(failed).is_error], ["denied", true]);
  assert.equal(joined?.text, "a\nb");
  assert.deepEqual([empty?.text, inp(empty).is_error], ["", undefined]);
  assert.deepEqual(
    uses(seen).map((e) => [e.tool, e.text, e.input]),
    [
      ["mem.recall", "[object Object]", { q: "x" }],
      ["Bash", "ls -la", { command: "ls -la" }],
      ["WebSearch", "node 24", { query: "node 24" }],
      ["FileChange", "a.ts, b.ts, ", { path: "a.ts, b.ts, " }],
      ["s.t", '{"query":"q"}', { query: "q" }],
      ["s.t", "not json", null], // arguments that are no object: no input
      ["s.t", "[1]", null],
      ["s.t", "", null],
    ],
  );
  // web_search and file_change end in a result with nothing but their time
  const [web, file] = results(seen).slice(-2);
  assert.deepEqual([web?.tool, file?.tool], ["WebSearch", "FileChange"]);
  assert.ok([web, file].every((e) => typeof inp(e).duration_ms === "number" && e?.text === ""));
  assert.deepEqual([web?.call, file?.call], [uses(seen)[2].call, uses(seen)[3].call]);
});

test("test_the_command_line_of_a_new_run_a_resumed_one_and_one_with_images", async () => {
  const fn = {
    name: "lookup",
    description: "d",
    schema: {},
    handler: async () => "",
    read_only: false,
    writes: null,
    shell: null,
    keeps: false,
  };
  const ok = [THREAD, item("agent_message", true, { text: "ok" }), DONE];
  const fresh = await play(ok, {
    model: "openai/gpt-x",
    effort: "high",
    session_id: "claude-abc",
    functions: [fn],
  });
  const a = fresh.argv;
  assert.ok(a[0] === "exec" && !a.includes("resume"));
  assert.equal(a[a.indexOf("-s") + 1], "read-only");
  assert.ok(a.includes("--skip-git-repo-check") && a.includes("--json"));
  assert.ok(a.includes("--ignore-user-config"));
  assert.equal(a[a.indexOf("-m") + 1], "gpt-x");
  assert.equal(a[a.indexOf("-C") + 1], fresh.dir);
  assert.ok(a.includes('model_reasoning_effort="high"'));
  assert.equal(a.at(-1), "-"); // the prompt comes on stdin
  assert.ok(fresh.stdin.startsWith("SYS\n\nINS") && fresh.stdin.includes("lookup"));

  const plain = await play(ok, {}); // the default model: none named
  assert.ok(!plain.argv.includes("-m"));
  assert.ok(plain.argv.includes('model_reasoning_effort="medium"'));

  const resumed = await play(ok, { session_id: "openai:T9", effort: "low" });
  assert.deepEqual(resumed.argv.slice(0, 2), ["exec", "resume"]);
  assert.ok(resumed.argv.includes("T9") && !resumed.argv.includes("-m"));
  assert.ok(!resumed.argv.includes("-s") && !resumed.argv.includes("-C")); // by -c and by cwd
  assert.ok(resumed.argv.includes('sandbox_mode="read-only"'));
  assert.ok(resumed.argv.includes('model_reasoning_effort="low"'));
  assert.deepEqual(resumed.argv.slice(-2), ["T9", "-"]);
  assert.equal(resumed.stdin, "INS"); // the thread already holds the system prompt
  assert.equal(resumed.result.session_id, "openai:T1");

  // images are written beside the run and passed with -i, by their type's extension
  const pics = await play(ok, {
    images: [
      { media_type: "image/jpeg", data: Buffer.from("one").toString("base64") },
      { media_type: "application/pdf", data: "AA==", name: "a.pdf" }, // no image: codex would refuse the run
      { media_type: "image/png", data: Buffer.from("two").toString("base64") },
    ],
  });
  const files = pics.argv.flatMap((x, i) => (pics.argv[i - 1] === "-i" ? [x] : []));
  assert.deepEqual(
    files.map((f) => path.basename(f)),
    ["image0.jpeg", "image1.png"],
  );
  assert.equal(pics.argv.filter((x) => x === "-i").length, 2);

  // only a real effort reaches the config, never text that could set another option
  assert.equal(asEffort('x"\nsandbox_mode="danger-full-access'), null);
  assert.equal(asEffort("high"), "high");
  assert.equal(asEffort(""), null);
});

test("test_a_failed_turn_an_unfinished_one_and_a_program_that_never_started_say_what_codex_said", async () => {
  const reconnect = { type: "error", message: "Reconnecting... 1/5" };
  const failed = await play([
    THREAD,
    reconnect,
    { type: "turn.failed", error: { message: "rate limited" } },
  ]);
  assert.ok(failed.result.is_error && failed.result.error === "rate limited");
  assert.equal(failed.result.session_id, "openai:T1");
  // a failure with no words of its own: the last error line, else "failed"
  assert.equal(
    (await play([THREAD, reconnect, { type: "turn.failed" }])).result.error,
    "Reconnecting... 1/5",
  );
  assert.equal((await play([THREAD, { type: "turn.failed", error: {} }])).result.error, "failed");
  // no turn ever completed: the last error line, else the stderr tail, else the exit code
  assert.equal((await play([THREAD, reconnect])).result.error, "Reconnecting... 1/5");
  const silent = await play([THREAD], {}, 5);
  assert.equal(silent.result.error, "codex exited with code 5 without a result");
  assert.equal(silent.result.usage && Object.keys(silent.result.usage).length, 0); // no turn: no usage
  // nothing started: a brain error that names the last error line
  await assert.rejects(
    play([reconnect], {}, 2),
    (e) =>
      e instanceof BrainError &&
      e.message === "codex failed to start (exit 2): Reconnecting... 1/5",
  );
  await assert.rejects(
    play([], {}, 2),
    (e) => e instanceof BrainError && /^codex failed to start \(exit 2\)/.test(e.message),
  );
});
