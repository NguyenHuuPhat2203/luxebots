import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BrainError } from "../src/brains/brain.ts";
import { CodexBrain, isOpenAI } from "../src/brains/codex.ts";
import {
  asEffort,
  type BrainRequestFields,
  type BrainResult,
  newBrainRequest,
  type TraceEvent,
} from "../src/core/domain.ts";
import { temporaryFolder, tmpSecrets, withEnv } from "./support/helpers.ts";

const inputOf = (event: TraceEvent | undefined): Record<string, unknown> =>
  (event?.input ?? {}) as Record<string, unknown>;

const FAKE = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), stdin }));
for (const line of fs.readFileSync(process.env.FAKE_EVENTS, "utf8").split("\\n")) console.log(line.trim());
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

type CodexLine = Record<string, unknown>;
const item = (kind: string, done: boolean, fields: CodexLine = {}): CodexLine => ({
  type: done ? "item.completed" : "item.started",
  item: { id: "i1", type: kind, ...fields },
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

async function play(
  events: CodexLine[],
  overrides: Partial<BrainRequestFields> = {},
  exit: number = 0,
): Promise<Played> {
  const dir = temporaryFolder();
  const script = path.join(dir, "fake_codex.js");
  writeFileSync(script, FAKE, "utf8");
  writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));
  const request = newBrainRequest({
    systemPrompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "openai",
    tools: ["Read"],
    claudeCode: false,
    ...overrides,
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

const results = (seen: TraceEvent[]): TraceEvent[] => seen.filter((e) => e.kind === "tool_result");
const uses = (seen: TraceEvent[]): TraceEvent[] => seen.filter((e) => e.kind === "tool_use");

test("test_is_openai", () => {
  for (const [model, want] of [
    ["openai", true],
    ["openai/gpt-5", true],
    ["openai/", true],
    ["opus", false],
    ["codex", false],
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
    item("reasoning", true, { text: "  " }),
    item("command_execution", false, { command: "ls" }),
    item("command_execution", true, { command: "ls", aggregated_output: "boom", exit_code: 2 }),
    item("web_search", false, { query: "q" }),
    item("agent_message", true, { text: "  " }),
    item("agent_message", true, { text: "answer" }),
    item("unknown_kind", true, {}),
    DONE,
  ]);
  assert.deepEqual(
    [result.sessionId, result.text, result.isError, result.costUsd],
    ["openai:T1", "answer", false, 0.0],
  );
  assert.deepEqual(result.usage, {
    input: 40,
    cacheRead: 60,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: 7,
    context: 0,
  });
  assert.deepEqual(
    seen.slice(0, -1).map((e) => [e.kind, e.tool, e.text]),
    [
      ["text", null, "hmm"],
      ["tool_use", "Bash", "ls"],
      ["tool_result", "Bash", "boom"],
      ["tool_use", "WebSearch", "q"],
      ["text", null, "answer"],
    ],
  );
  assert.deepEqual(seen[0].input, { thinking: true });
  assert.equal(inputOf(seen[2]).isError, true);
  assert.equal(inputOf(seen[2]).exitCode, 2);
  assert.equal(typeof inputOf(seen[2]).durationMs, "number");
  assert.ok(seen[1].call === seen[2].call && seen[2].call === "i1");
  const last = seen[seen.length - 1];
  assert.equal(last.kind, "result");
  assert.equal(last.input?.tokens, 107);
  assert.equal(last.input?.isError, false);

  const zeros = {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: 0,
    context: 0,
  };
  for (const [usage, want] of [
    [undefined, zeros],
    [{}, zeros],
    [{ output_tokens: 5 }, { ...zeros, output: 5 }],
    [
      { input_tokens: 10, cached_input_tokens: 4 },
      { ...zeros, input: 6, cacheRead: 4 },
    ],
  ] as const) {
    const turn = await play([THREAD, { type: "turn.completed", usage }]);
    assert.deepEqual(turn.result.usage, want, JSON.stringify(usage));
    assert.equal(turn.result.isError, false);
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
    item("command_execution", true, { command: "true" }),
    DONE,
  ]);
  const [long, tests, listing, bare] = results(seen);
  const kept = (long?.text ?? "").split("\n");
  assert.equal(kept.length, 40);
  assert.equal(kept[0], "row 61");
  assert.equal(kept.at(-1), "row 100");
  assert.equal(inputOf(long).exitCode, 0);
  assert.equal(inputOf(long).totalLines, 100);
  assert.equal(inputOf(long).clip, "tail");
  assert.ok(!("isError" in (long?.input ?? {})));
  assert.deepEqual((inputOf(tests).view as { meter?: unknown }).meter, {
    label: "tests passed",
    done: 60,
    total: 60,
  });
  assert.ok(!("view" in inputOf(listing)));
  assert.equal(bare?.text, "");
  assert.ok(!("exitCode" in inputOf(bare)) && !("isError" in inputOf(bare)));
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
    item("mcp_tool_call", true, { ...call, result: null }),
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
  assert.equal(typeof inputOf(ok).durationMs, "number");
  assert.deepEqual([failed?.text, inputOf(failed).isError], ["denied", true]);
  assert.equal(joined?.text, "a\nb");
  assert.deepEqual([empty?.text, inputOf(empty).isError], ["", undefined]);
  assert.deepEqual(
    uses(seen).map((e) => [e.tool, e.text, e.input]),
    [
      ["mem.recall", "[object Object]", { q: "x" }],
      ["Bash", "ls -la", { command: "ls -la" }],
      ["WebSearch", "node 24", { query: "node 24" }],
      ["FileChange", "a.ts, b.ts, ", { path: "a.ts, b.ts, " }],
      ["s.t", '{"query":"q"}', { query: "q" }],
      ["s.t", "not json", null],
      ["s.t", "[1]", null],
      ["s.t", "", null],
    ],
  );
  const [web, file] = results(seen).slice(-2);
  assert.deepEqual([web?.tool, file?.tool], ["WebSearch", "FileChange"]);
  assert.ok([web, file].every((e) => typeof inputOf(e).durationMs === "number" && e?.text === ""));
  assert.deepEqual([web?.call, file?.call], [uses(seen)[2].call, uses(seen)[3].call]);
});

test("test_the_command_line_of_a_new_run_a_resumed_one_and_one_with_images", async () => {
  const lookup = {
    name: "lookup",
    description: "d",
    schema: {},
    handler: async (): Promise<string> => "",
    readOnly: false,
    writes: null,
    shell: null,
    keeps: false,
  };
  const ok = [THREAD, item("agent_message", true, { text: "ok" }), DONE];
  const fresh = await play(ok, {
    model: "openai/gpt-x",
    effort: "high",
    sessionId: "claude-abc",
    functions: [lookup],
  });
  const argv = fresh.argv;
  assert.ok(argv[0] === "exec" && !argv.includes("resume"));
  assert.equal(argv[argv.indexOf("-s") + 1], "read-only");
  assert.ok(argv.includes("--skip-git-repo-check") && argv.includes("--json"));
  assert.ok(argv.includes("--ignore-user-config"));
  assert.equal(argv[argv.indexOf("-m") + 1], "gpt-x");
  assert.equal(argv[argv.indexOf("-C") + 1], fresh.dir);
  assert.ok(argv.includes('model_reasoning_effort="high"'));
  assert.equal(argv.at(-1), "-");
  assert.ok(fresh.stdin.startsWith("SYS\n\nINS") && fresh.stdin.includes("lookup"));

  const plain = await play(ok, {});
  assert.ok(!plain.argv.includes("-m"));
  assert.ok(plain.argv.includes('model_reasoning_effort="medium"'));

  const resumed = await play(ok, { sessionId: "openai:T9", effort: "low" });
  assert.deepEqual(resumed.argv.slice(0, 2), ["exec", "resume"]);
  assert.ok(resumed.argv.includes("T9") && !resumed.argv.includes("-m"));
  assert.ok(!resumed.argv.includes("-s") && !resumed.argv.includes("-C"));
  assert.ok(resumed.argv.includes('sandbox_mode="read-only"'));
  assert.ok(resumed.argv.includes('model_reasoning_effort="low"'));
  assert.deepEqual(resumed.argv.slice(-2), ["T9", "-"]);
  assert.equal(resumed.stdin, "INS");
  assert.equal(resumed.result.sessionId, "openai:T1");

  const pics = await play(ok, {
    images: [
      { mediaType: "image/jpeg", data: Buffer.from("one").toString("base64") },
      { mediaType: "application/pdf", data: "AA==", name: "a.pdf" },
      { mediaType: "image/png", data: Buffer.from("two").toString("base64") },
    ],
  });
  const files = pics.argv.flatMap((x, i) => (pics.argv[i - 1] === "-i" ? [x] : []));
  assert.deepEqual(
    files.map((f) => path.basename(f)),
    ["image0.jpeg", "image1.png"],
  );
  assert.equal(pics.argv.filter((x) => x === "-i").length, 2);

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
  assert.ok(failed.result.isError && failed.result.error === "rate limited");
  assert.equal(failed.result.sessionId, "openai:T1");
  assert.equal(
    (await play([THREAD, reconnect, { type: "turn.failed" }])).result.error,
    "Reconnecting... 1/5",
  );
  assert.equal((await play([THREAD, { type: "turn.failed", error: {} }])).result.error, "failed");
  assert.equal((await play([THREAD, reconnect])).result.error, "Reconnecting... 1/5");
  const silent = await play([THREAD], {}, 5);
  assert.equal(silent.result.error, "codex exited with code 5 without a result");
  assert.equal(silent.result.usage && Object.keys(silent.result.usage).length, 0);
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
