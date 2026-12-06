import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  AntigravityBrain,
  GOOGLE_KEY,
  GOOGLE_MODELS,
  googleRoute,
  isGoogle,
} from "../src/brains/antigravity.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { type BrainRequest, newBrainRequest, type TraceEvent } from "../src/core/domain.ts";
import { tmpDir, tmpSecrets, withEnv } from "./support/helpers.ts";

// What every CLI engine does the same (refusals, notes, key, abort, stdin) is in cli.test.ts.

type Ev = Record<string, unknown>;
type Log = {
  argv: string[];
  stdin: string;
  key: string | null;
  cwd: string;
};

/** A fake `agy`: logs argv, stdin and the key in its environment, prints canned NDJSON, exits with FAKE_EXIT. */
const FAKE = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({
  argv: process.argv.slice(2), stdin, key: process.env.GEMINI_API_KEY ?? null, cwd: process.cwd(),
}));
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
for (const line of fs.readFileSync(process.env.FAKE_EVENTS, "utf8").split("\\n")) console.log(line.trim());
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

const step = (kw: Ev): Ev => ({
  event: "step_update",
  step_update: { conversation_id: "C", ...kw },
});
const INIT = { event: "init", conversation_id: "C", init: { model: "gemini-4-hydrogen" } };
const RESULT = (kw: Ev = {}): Ev => ({
  event: "result",
  result: {
    conversation_id: "C",
    status: "SUCCESS",
    response: "ok",
    usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_tokens: 0 },
    ...kw,
  },
});
const OK = [INIT, RESULT()];

interface Played {
  brain: AntigravityBrain;
  log: () => Log;
  home: string;
  dir: string;
}

/** Runs `fn` with a fake agy printing `events`; `key` is the stored Google key, if any. */
async function played<T>(
  events: Ev[],
  key: string | null,
  fn: (p: Played) => Promise<T>,
): Promise<T> {
  const dir = tmpDir();
  const script = path.join(dir, "fake_agy.js");
  writeFileSync(script, FAKE, "utf8");
  writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));
  const secrets = tmpSecrets(key === null ? {} : { [GOOGLE_KEY]: key });
  const brain = new AntigravityBrain(path.join(dir, "home"), secrets, [process.execPath, script]);
  const logFile = path.join(dir, "log.json");
  return await withEnv(
    {
      FAKE_LOG: logFile,
      FAKE_EVENTS: path.join(dir, "events.jsonl"),
      GEMINI_API_KEY: "ambient-key",
    },
    () =>
      fn({
        brain,
        log: () => JSON.parse(readFileSync(logFile, "utf8")),
        home: path.join(dir, "home"),
        dir,
      }),
  );
}

const req = (dir: string, kw: Partial<BrainRequest> = {}): BrainRequest =>
  newBrainRequest({
    system_prompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "google",
    tools: ["Read"],
    claude_code: false,
    ...kw,
  });

const arg = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const inp = (e: TraceEvent | undefined) => (e?.input ?? {}) as Record<string, unknown>;
const settingsOf = (argv: string[]) => JSON.parse(arg(argv, "--settings") ?? "{}");

test("test_is_google_and_its_route", () => {
  for (const [model, want] of [
    ["google", true],
    ["google/gemini-4-neon", true],
    ["google/", true],
    ["codex", false],
    ["googleish", false],
    ["google:C", false],
    ["opus", false],
    ["", false],
  ] as const) {
    assert.equal(isGoogle(model), want, model);
  }
  const route = googleRoute(new FakeBrain());
  assert.equal(route.prefix, "google:");
  assert.ok(route.owns("google/x") && !route.owns("openai"));
});

test("test_the_command_line_and_per_run_settings_of_agy", async () => {
  await played(
    [INIT, RESULT({ response: '{"a":1}', structured_output: { a: 1 } })],
    null,
    async ({ brain, log, dir, home }) => {
      await brain.run(
        req(dir, {
          model: "google/gemini-4-neon",
          effort: "low",
          session_id: "google:C0",
          output_schema: { type: "object" },
        }),
      );
      const { argv } = log();
      assert.equal(arg(argv, "--model"), "gemini-4-neon");
      assert.equal(arg(argv, "--effort"), "low");
      assert.equal(arg(argv, "--conversation"), "C0");
      assert.ok(arg(argv, "--json-schema")?.endsWith("schema.json"));
      for (const f of ["--input-format", "--output-format"])
        assert.equal(arg(argv, f), "stream-json");
      assert.ok(argv.includes("--disable-slash-commands"));
      // every write, command, URL and MCP tool is denied, and so is luxebots' own home
      const settings = settingsOf(argv);
      assert.deepEqual(settings.permissions.deny, [
        "write_file(*)",
        "command(*)",
        "read_url(*)",
        "execute_url(*)",
        "download_url(*)",
        "mcp(*)",
        `read_file(${home.replaceAll("\\", "/")})`,
      ]);
      assert.equal(settings.toolPermission, "request-review");
      // the prompt is one JSON line on stdin
      const { stdin } = log();
      assert.ok(stdin.endsWith("\n") && stdin.indexOf("\n") === stdin.length - 1);
      assert.deepEqual(JSON.parse(stdin), { event: "user", message: { content: "INS" } }); // resumed: no system prompt
      // no key: agy signs in itself, and settings name no provider
      assert.ok(!("modelProvider" in settings));
    },
  );
  await played(OK, null, async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const { argv } = log();
    assert.equal(arg(argv, "--model"), "gemini-4-hydrogen");
    assert.deepEqual(JSON.parse(log().stdin), {
      event: "user",
      message: { content: "SYS\n\nINS" },
    }); // a new conversation: the system prompt goes in once
    assert.ok(!argv.includes("--conversation") && !argv.includes("--json-schema"));
    // an unknown name after `google/` is passed on as it is
    await brain.run(req(dir, { model: "google/gemini-9" }));
    assert.equal(arg(log().argv, "--model"), "gemini-9");
  });
  // a kept key: handed over in the environment, and the settings name the provider
  await played(OK, "k-123", async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const l = log();
    assert.equal(l.key, "k-123");
    assert.equal(settingsOf(l.argv).modelProvider, "gemini");
  });
});

test("test_events_become_trace_usage_and_a_priced_cost_with_a_key", async () => {
  const events = [
    INIT,
    step({ step_index: 0, state: "DONE", step_type: "user_input" }),
    step({
      step_index: 2,
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "read_file",
      tool_info: { name: "read_file", parameters: { Path: "a.txt" } },
    }),
    step({
      step_index: 2,
      state: "ACTIVE", // the same step again: one tool_use
      step_type: "tool",
      tool_name: "read_file",
      tool_info: { parameters: { Path: "a.txt" } },
    }),
    step({
      step_index: 2,
      state: "DONE",
      step_type: "tool",
      tool_name: "read_file",
      duration_seconds: 0.75,
      tool_info: { parameters: { Path: "a.txt" }, output: "1 lines, 3 bytes" },
    }),
    step({
      step_index: 3,
      state: "ERROR",
      step_type: "tool",
      tool_name: "write_file",
      duration_seconds: 0.5,
      tool_info: { error: { type: "TOOL_ERROR", message: "permission check failed" } },
    }),
    step({
      step_index: 5,
      state: "DONE",
      step_type: "tool",
      tool_name: "list_dir",
      tool_info: { output: { entries: ["a", "b"] } }, // an output that is no text, and no time
    }),
    step({ step_index: 6, state: "ACTIVE", step_type: "tool", tool_name: "grep" }), // no parameters
    step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: "The " }),
    step({ step_index: 4, state: "DONE", step_type: "agent_response", text_delta: "end\n" }),
    step({ step_index: 7, state: "DONE", step_type: "agent_response", text_delta: " \n" }), // blank
    RESULT({ usage: { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_tokens: 500 } }),
  ];
  const run = async (key: string | null, model = "google") => {
    const seen: TraceEvent[] = [];
    const result = await played(events, key, ({ brain, dir }) =>
      brain.run(req(dir, { model }), (e) => seen.push(e)),
    );
    return { seen, result };
  };
  const { seen, result } = await run("k");
  const [use, ok, bad, listed, grep, text, done] = seen;
  assert.equal(use?.kind, "tool_use");
  assert.deepEqual([use?.tool, use?.call, use?.input], ["read_file", "2", { Path: "a.txt" }]);
  assert.equal(use?.text, '{"Path":"a.txt"}');
  assert.deepEqual([ok?.kind, ok?.text, ok?.call], ["tool_result", "1 lines, 3 bytes", "2"]);
  assert.equal(inp(ok).duration_ms, 750);
  assert.deepEqual([bad?.text, inp(bad).is_error], ["permission check failed", true]);
  assert.equal(inp(bad).duration_ms, 500);
  assert.equal(listed?.text, '{"entries":["a","b"]}');
  assert.ok(!("duration_ms" in inp(listed)));
  assert.deepEqual([grep?.kind, grep?.text, grep?.input], ["tool_use", "{}", {}]);
  assert.deepEqual([text?.kind, text?.text], ["text", "The end\n"]);
  assert.equal(done?.kind, "result");
  assert.equal(seen.length, 7);
  assert.equal(result.session_id, "google:C");
  assert.deepEqual(result.usage, {
    input: 1_000_000,
    cache_read: 500,
    cache_write: 0,
    cache_write_1h: 0,
    output: 100_000,
    context: 0,
  });
  assert.ok(Math.abs(result.cost_usd - (1.5 * 1.0005 + 7.5 * 0.1)) < 1e-9);
  // each model has its price; a model not on the list is not priced
  const [inRate, outRate] = GOOGLE_MODELS["gemini-4-neon"];
  const neon = (await run("k", "google/gemini-4-neon")).result;
  assert.ok(Math.abs(neon.cost_usd - (inRate * 1.0005 + outRate * 0.1)) < 1e-9);
  assert.equal((await run("k", "google/gemini-9")).result.cost_usd, 0);
  assert.equal((await run(null)).result.cost_usd, 0); // a plan reports no price
});

test("test_a_result_says_how_it_ended_its_structure_and_its_usage", async () => {
  const schema = { type: "object" };
  const text = step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "x" });
  const run = (events: Ev[], kw: Partial<BrainRequest> = {}) =>
    played(events, null, ({ brain, dir }) => brain.run(req(dir, kw)));
  // a structured_output wins over the response's own text
  assert.deepEqual(
    (
      await run([INIT, text, RESULT({ response: "{}", structured_output: { a: 1 } })], {
        output_schema: schema,
      })
    ).structured,
    { a: 1 },
  );
  assert.deepEqual(
    (await run([INIT, RESULT({ response: '{"b":2}' })], { output_schema: schema })).structured,
    { b: 2 },
  );
  // a failed result: its error as text or as JSON, else the status
  const failed = await run([INIT, RESULT({ status: "ERROR", error: "quota used up" })]);
  assert.deepEqual([failed.is_error, failed.error], [true, "quota used up"]);
  const object = await run([INIT, RESULT({ status: "ERROR", error: { code: 429 } })]);
  assert.equal(object.error, '{"code":429}');
  const bare = await run([INIT, RESULT({ status: "CANCELLED" })]);
  assert.deepEqual([bare.is_error, bare.error], [true, "CANCELLED"]);
  // a failed result is never parsed for its structure
  const noParse = await run([INIT, RESULT({ status: "ERROR", response: "x", error: "e" })], {
    output_schema: schema,
  });
  assert.deepEqual([noParse.error, noParse.structured], ["e", null]);
  // no usage in the result: zeros; a missing field: zero
  const none = await run([INIT, RESULT({ usage: undefined })]);
  assert.deepEqual(none.usage, {
    input: 0,
    cache_read: 0,
    cache_write: 0,
    cache_write_1h: 0,
    output: 0,
    context: 0,
  });
  assert.equal((await run([INIT, RESULT({ usage: { output_tokens: 5 } })])).usage?.output, 5);
  // the conversation may first show in a step or only in the result
  const late = await run([
    { event: "result", result: { conversation_id: "L", status: "SUCCESS" } },
  ]);
  assert.deepEqual([late.session_id, late.text], ["google:L", ""]);
  assert.equal((await run([step({ step_index: 1 }), RESULT()])).session_id, "google:C");
});
