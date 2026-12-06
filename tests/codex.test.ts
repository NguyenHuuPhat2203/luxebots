import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { googleRoute } from "../src/brains/antigravity.ts";
import { BrainError, ByModel, FakeBrain, Unsupported } from "../src/brains/brain.ts";
import { CodexBrain, isOpenAI, openaiRoute } from "../src/brains/codex.ts";
import {
  asEffort,
  type BrainRequest,
  newBrainRequest,
  newBrainResult,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
  type TraceEvent,
} from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";
import { tmpDir, tmpSecrets, withEnv } from "./support/helpers.ts";

const inp = (e: TraceEvent | undefined) => (e?.input ?? {}) as Record<string, unknown>;

/** CodexBrain against a fake `codex` script printing JSONL: no network, no real model. */
const FAKE = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd(), key: process.env.CODEX_API_KEY ?? null }));
for (const line of fs.readFileSync(process.env.FAKE_EVENTS, "utf8").split("\\n")) console.log(line.trim());
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

type Ev = Record<string, unknown>;
const ev = (...events: Ev[]) => events.map((e) => JSON.stringify(e)).join("\n");
const item = (kind: string, done: boolean, kw: Ev = {}): Ev => ({
  type: done ? "item.completed" : "item.started",
  item: { id: "i1", type: kind, ...kw },
});

const THREAD = { type: "thread.started", thread_id: "T1" };
const DONE = {
  type: "turn.completed",
  usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 },
};

/** The `codex` fixture: `play(events)` is a CodexBrain whose script prints them. */
function fixture(
  fn: (play: (...events: Ev[]) => CodexBrain, log: () => Ev, dir: string) => Promise<void>,
) {
  return async () => {
    const dir = tmpDir();
    const script = path.join(dir, "fake_codex.js");
    writeFileSync(script, FAKE, "utf8");
    await withEnv(
      { FAKE_LOG: path.join(dir, "log.json"), FAKE_EVENTS: path.join(dir, "events.jsonl") },
      () =>
        fn(
          (...events) => {
            writeFileSync(path.join(dir, "events.jsonl"), ev(...events), "utf8");
            return new CodexBrain(tmpSecrets(), [process.execPath, script]);
          },
          () => JSON.parse(readFileSync(path.join(dir, "log.json"), "utf8")),
          dir,
        ),
    );
  };
}

function req(dir: string, kw: Partial<BrainRequest> = {}): BrainRequest {
  return newBrainRequest({
    system_prompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "openai",
    tools: ["Read"],
    ...kw,
  });
}

test("test_is_openai", () => {
  assert.ok(isOpenAI("openai") && isOpenAI("openai/gpt-5") && !isOpenAI("opus"));
  assert.ok(!isOpenAI("codex") && !isOpenAI("openai:T1")); // old names and a session id are no model
});

test(
  "test_events_become_trace_and_usage",
  fixture(async (play, _log, dir) => {
    const brain = play(
      THREAD,
      { type: "turn.started" },
      item("reasoning", true, { text: "hmm" }),
      item("command_execution", false, { command: "ls" }),
      item("command_execution", true, { command: "ls", aggregated_output: "boom", exit_code: 2 }),
      item("web_search", false, { query: "q" }),
      item("agent_message", true, { text: "answer" }),
      DONE,
    );
    const seen: TraceEvent[] = [];
    const r = await brain.run(req(dir), (e) => seen.push(e));
    assert.deepEqual(
      [r.session_id, r.text, r.is_error, r.cost_usd],
      ["openai:T1", "answer", false, 0.0],
    );
    assert.deepEqual(r.usage, {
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
  }),
);

test(
  "test_a_command_keeps_the_end_of_its_output_and_its_exit_code",
  fixture(async (play, _log, dir) => {
    const output = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`).join("\n");
    const brain = play(
      THREAD,
      item("command_execution", false, { command: "ls" }),
      item("command_execution", true, { command: "ls", aggregated_output: output, exit_code: 0 }),
      DONE,
    );
    const seen: TraceEvent[] = [];
    await brain.run(req(dir), (e) => seen.push(e));
    const done = seen.find((e) => e.kind === "tool_result");
    const kept = (done?.text ?? "").split("\n");
    assert.equal(kept.length, 40);
    assert.equal(kept[0], "row 61");
    assert.equal(kept.at(-1), "row 100");
    assert.equal(inp(done).exit_code, 0);
    assert.equal(inp(done).total_lines, 100);
    assert.equal(inp(done).clip, "tail");
    assert.ok(!("is_error" in (done?.input ?? {})));
  }),
);
test(
  "test_a_command_of_a_known_cli_carries_what_its_whole_output_says",
  fixture(async (play, _log, dir) => {
    const rows = Array.from({ length: 60 }, (_, i) => `✔ case ${i} (1.2ms)`).join("\n");
    const output = `${rows}\nℹ tests 60\nℹ pass 60\nℹ fail 0`;
    const brain = play(
      THREAD,
      item("command_execution", false, { command: "npm test" }),
      item("command_execution", true, {
        command: "npm test",
        aggregated_output: output,
        exit_code: 0,
      }),
      item("command_execution", false, { command: "ls" }),
      item("command_execution", true, { command: "ls", aggregated_output: "a", exit_code: 0 }),
      DONE,
    );
    const seen: TraceEvent[] = [];
    await brain.run(req(dir), (e) => seen.push(e));
    const [tests, ls] = seen.filter((e) => e.kind === "tool_result");
    assert.deepEqual((inp(tests).view as { meter?: unknown }).meter, {
      label: "tests passed",
      done: 60,
      total: 60,
    });
    assert.ok(!("view" in inp(ls)));
  }),
);

test(
  "test_an_mcp_call_has_a_result_when_it_ends",
  fixture(async (play, _log, dir) => {
    const call = { server: "mem", tool: "recall", arguments: { q: "x" } };
    const brain = play(
      THREAD,
      item("mcp_tool_call", false, call),
      item("mcp_tool_call", true, { ...call, result: { content: [{ text: "found 2" }] } }),
      item("mcp_tool_call", true, { ...call, result: null, error: { message: "denied" } }),
      DONE,
    );
    const seen: TraceEvent[] = [];
    await brain.run(req(dir), (e) => seen.push(e));
    const [ok, failed] = seen.filter((e) => e.kind === "tool_result");
    assert.deepEqual([ok?.text, ok?.call], ["found 2", "i1"]);
    assert.equal(typeof inp(ok).duration_ms, "number");
    assert.deepEqual([failed?.text, inp(failed).is_error], ["denied", true]);
  }),
);

test(
  "test_new_run_argv_and_prompt",
  fixture(async (play, log, dir) => {
    const brain = play(THREAD, item("agent_message", true, { text: "ok" }), DONE);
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
    await brain.run(
      req(dir, {
        model: "openai/gpt-x",
        effort: "high",
        session_id: "claude-abc",
        functions: [fn],
      }),
    );
    const l = log() as { argv: string[]; stdin: string };
    const a = l.argv;
    assert.ok(a[0] === "exec" && !a.includes("resume"));
    assert.equal(a[a.indexOf("-s") + 1], "read-only");
    assert.ok(a.includes("--skip-git-repo-check") && a.includes("--json"));
    assert.equal(a[a.indexOf("-m") + 1], "gpt-x");
    assert.equal(a[a.indexOf("-C") + 1], dir);
    assert.ok(a.includes('model_reasoning_effort="high"'));
    assert.ok(l.stdin.startsWith("SYS\n\nINS") && l.stdin.includes("lookup"));
  }),
);

test(
  "test_resume_argv",
  fixture(async (play, log, dir) => {
    const brain = play(THREAD, item("agent_message", true, { text: "ok" }), DONE);
    const r = await brain.run(req(dir, { session_id: "openai:T9" }));
    const l = log() as { argv: string[]; stdin: string };
    assert.deepEqual(l.argv.slice(0, 2), ["exec", "resume"]);
    assert.ok(l.argv.includes("T9") && !l.argv.includes("-m"));
    assert.ok(l.argv.includes('sandbox_mode="read-only"'));
    assert.equal(l.stdin, "INS"); // the thread already holds the system prompt
    assert.equal(r.session_id, "openai:T1");
  }),
);

test(
  "test_structured_output",
  fixture(async (play, log, dir) => {
    const out = { verdict: "ok", notes: ["a"] };
    const brain = play(THREAD, item("agent_message", true, { text: JSON.stringify(out) }), DONE);
    const seen: TraceEvent[] = [];
    const r = await brain.run(req(dir, { output_schema: { type: "object" } }), (e) => seen.push(e));
    assert.deepEqual(r.structured, out);
    assert.ok((log().argv as string[]).includes("--output-schema"));
    assert.deepEqual(
      seen.map((e) => e.kind),
      ["result"],
    );
    assert.ok(seen[0].text.includes("verdict: ok"));
  }),
);

test(
  "test_failed_turn_is_an_error_result",
  fixture(async (play, _log, dir) => {
    const brain = play(
      THREAD,
      { type: "error", message: "Reconnecting... 1/5" },
      { type: "turn.failed", error: { message: "rate limited" } },
    );
    const r = await brain.run(req(dir));
    assert.ok(r.is_error && r.error === "rate limited" && r.session_id === "openai:T1");
  }),
);

test(
  "test_nothing_started_raises",
  fixture(async (play, _log, dir) => {
    const brain = play();
    await withEnv({ FAKE_EXIT: "2" }, () =>
      assert.rejects(
        () => brain.run(req(dir)),
        (e) => e instanceof BrainError && /failed to start/.test(e.message),
      ),
    );
  }),
);

for (const tool of ["Edit", "Write", "Bash", "PowerShell"]) {
  test(`test_refuses_writer_tools[${tool}]`, async () => {
    await assert.rejects(
      () =>
        new CodexBrain(tmpSecrets(), [process.execPath]).run(
          req(tmpDir(), { tools: ["Read", tool] }),
        ),
      (e) => e instanceof Unsupported && /read-only/.test(e.message),
    );
  });
}

test("test_refuses_a_run_whose_reads_must_stay_in_its_repo", async () => {
  const dir = tmpDir();
  await assert.rejects(
    () => new CodexBrain(tmpSecrets(), [process.execPath]).run(req(dir, { read_root: dir })),
    (e) => e instanceof Unsupported && /inside the repo/.test(e.message),
  );
});

test("test_missing_binary", async () => {
  await assert.rejects(
    () => new CodexBrain(tmpSecrets(), [""]).run(req(tmpDir())),
    (e) => e instanceof Unsupported && /not installed/.test(e.message),
  );
});

test("test_by_model_routes_each_provider_and_keeps_its_sessions_apart", async () => {
  const dir = tmpDir();
  const ok = newBrainResult({ session_id: "s", text: "" });
  const main = new FakeBrain(ok, ok, ok);
  const cx = new FakeBrain(ok, ok);
  const gm = new FakeBrain(ok, ok);
  const brain = new ByModel(main, [openaiRoute(cx), googleRoute(gm)]);
  await brain.run(req(dir, { model: "opus", session_id: "openai:T1" }));
  await brain.run(req(dir, { model: "opus", session_id: "claude-1" }));
  await brain.run(req(dir, { model: "openai", session_id: "claude-1" }));
  await brain.run(req(dir, { model: "openai/m", session_id: "openai:T1" }));
  await brain.run(req(dir, { model: "google", session_id: "openai:T1" }));
  await brain.run(req(dir, { model: "google/gemini-4-neon", session_id: "google:G1" }));
  assert.deepEqual(
    main.requests.slice(0, 2).map((r) => r.session_id),
    [null, "claude-1"],
  );
  assert.deepEqual(
    cx.requests.map((r) => r.session_id),
    [null, "openai:T1"],
  );
  assert.deepEqual(
    gm.requests.map((r) => r.session_id),
    [null, "google:G1"],
  );
  await assert.rejects(
    () => new ByModel(main, [openaiRoute(null)]).run(req(dir, { model: "openai" })),
    (e) => e instanceof Unsupported && e.message === "OpenAI is not available on this server",
  );
});

test(
  "test_a_kept_openai_key_reaches_codex_as_its_env_key_and_none_leaks_without_one",
  fixture(async (play, log, dir) => {
    const done = [THREAD, item("agent_message", true, { text: "ok" }), DONE];
    await withEnv({ CODEX_API_KEY: "sk-ambient" }, async () => {
      play(...done); // writes the events; the brains below run the same script
      const script = path.join(dir, "fake_codex.js");
      await new CodexBrain(tmpSecrets(), [process.execPath, script]).run(req(dir));
      assert.equal(log().key, null); // the subscription: never a key from the environment
      const kept = tmpSecrets({ "openai.api_key": "sk-kept" });
      await new CodexBrain(kept, [process.execPath, script]).run(req(dir));
      assert.equal(log().key, "sk-kept");
    });
  }),
);

test(
  "test_a_failed_turn_never_shows_the_kept_openai_key",
  fixture(async (play, _log, dir) => {
    play(THREAD, { type: "turn.failed", error: { message: "bad key sk-kept-secret" } });
    const script = path.join(dir, "fake_codex.js");
    const kept = tmpSecrets({ "openai.api_key": "sk-kept-secret" });
    const r = await new CodexBrain(kept, [process.execPath, script]).run(req(dir));
    assert.ok(r.is_error);
    assert.equal(r.error, "bad key [key]");
  }),
);

test("test_an_abort_signal_kills_the_codex_process_and_the_run_rejects_with_an_abort_error", async () => {
  const dir = tmpDir();
  const script = path.join(dir, "slow.js");
  writeFileSync(
    script,
    `console.log(JSON.stringify({type:"thread.started",thread_id:"T"}));setInterval(()=>{},1000);`,
    "utf8",
  );
  const ac = new AbortController();
  const run = new CodexBrain(tmpSecrets(), [process.execPath, script]).run(
    req(dir),
    undefined,
    ac.signal,
  );
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(run, (e) => isAbort(e));
});

test(
  "test_codex_tool_calls_carry_their_input_and_every_call_gets_a_result",
  fixture(async (play, _log, dir) => {
    const brain = play(
      THREAD,
      item("command_execution", false, { id: "c", command: "ls -la" }),
      item("web_search", false, { id: "w", query: "node 24" }),
      item("web_search", true, { id: "w", query: "node 24" }),
      item("file_change", false, { id: "f", changes: [{ path: "a.ts" }, { path: "b.ts" }] }),
      item("file_change", true, { id: "f", changes: [{ path: "a.ts" }, { path: "b.ts" }] }),
      item("mcp_tool_call", false, { id: "m", server: "s", tool: "t", arguments: '{"query":"q"}' }),
      DONE,
    );
    const seen: TraceEvent[] = [];
    await brain.run(req(dir), (e) => seen.push(e));
    const uses = seen.filter((e) => e.kind === "tool_use");
    assert.deepEqual(
      uses.map((e) => [e.tool, e.input]),
      [
        ["Bash", { command: "ls -la" }],
        ["WebSearch", { query: "node 24" }],
        ["FileChange", { path: "a.ts, b.ts" }],
        ["s.t", { query: "q" }],
      ],
    );
    const results = seen.filter((e) => e.kind === "tool_result");
    assert.equal(results.length, 2); // web_search and file_change end in a result, with their time
    assert.ok(results.every((e) => typeof inp(e).duration_ms === "number"));
    assert.deepEqual(
      results.map((e) => e.tool),
      ["WebSearch", "FileChange"],
    );
    assert.deepEqual(
      results.map((e) => e.call),
      uses.slice(1, 3).map((e) => e.call),
    );
  }),
);

/** A fake `codex` that logs argv and the prompt, then reports one finished turn. */
const FAKE_LOG = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), stdin }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "T1" }));
console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
`;

/** The prompt and argv codex got for `kw` on top of a plain read-only request. */
async function sent(kw: Partial<BrainRequest>): Promise<{ argv: string[]; stdin: string }> {
  const dir = tmpDir();
  const script = path.join(dir, "fake_codex.js");
  const logFile = path.join(dir, "log.json");
  writeFileSync(script, FAKE_LOG, "utf8");
  const request = newBrainRequest({
    system_prompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "openai",
    tools: ["Read"],
    claude_code: false,
    ...kw,
  });
  await withEnv({ FAKE_LOG: logFile }, () =>
    new CodexBrain(tmpSecrets(), [process.execPath, script]).run(request),
  );
  return JSON.parse(readFileSync(logFile, "utf8"));
}

const NOTE = /\(Unavailable on this engine: ([^)]*)\.\)/;

test("test_a_plain_request_carries_no_unavailable_note", async () => {
  const { stdin } = await sent({});
  assert.equal(stdin, "SYS\n\nINS");
});

test("test_every_field_codex_cannot_honour_is_named_in_the_unavailable_note", async () => {
  const fn = newHarnessTool({
    name: "recall",
    description: "d",
    schema: {},
    handler: async () => "",
  });
  const { stdin } = await sent({
    functions: [fn],
    subagents: [newSubagent({ name: "review", description: "d", prompt: "p" })],
    after_edits: ["review"],
    max_calls: 12,
    max_budget_usd: 1,
    sandbox: newSandboxPolicy({ allowed_domains: ["example.com"] }),
    cache_ttl: "1h",
    steers: async () => ({ id: "m", text: "more", images: [] }),
    before_write: () => null,
    before_stop: async () => null,
  });
  assert.equal(
    stdin.match(NOTE)?.[1],
    "tools recall; subagents review; after_edits; max_calls; max_budget_usd; sandbox; " +
      "cache_ttl; steers; before_write; before_stop",
  );
});

test("test_a_request_that_asks_before_tools_run_names_approval_in_the_unavailable_note", async () => {
  const asks = async () => null;
  const yolo = await sent({ can_use_tool: asks }); // yolo asks nothing: no note
  assert.equal(yolo.stdin, "SYS\n\nINS");
  const { stdin } = await sent({ approval: "exec", can_use_tool: asks });
  assert.equal(stdin.match(NOTE)?.[1], "approval");
});

test("test_the_effort_goes_into_codex_config", async () => {
  assert.ok((await sent({ effort: "low" })).argv.includes('model_reasoning_effort="low"'));
});

test("test_only_a_real_effort_parses_so_none_reaches_codex_config_as_text", () => {
  assert.equal(asEffort('x"\nsandbox_mode="danger-full-access'), null);
  assert.equal(asEffort("high"), "high");
});

test("test_an_unservable_request_is_not_a_retryable_brain_error", async () => {
  const request = newBrainRequest({ system_prompt: "", instruction: "x", cwd: tmpDir() });
  const attempts = [
    new CodexBrain(tmpSecrets(), [""]).run(request),
    new CodexBrain(tmpSecrets(), [process.execPath]).run({ ...request, tools: ["Edit"] }),
    new ByModel(new FakeBrain(), [openaiRoute(null)]).run({ ...request, model: "openai" }),
  ];
  for (const attempt of attempts) {
    await assert.rejects(attempt, (e) => e instanceof Unsupported && !(e instanceof BrainError));
  }
});
