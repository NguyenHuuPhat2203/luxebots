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
import {
  type BrainRequest,
  type BrainRequestFields,
  type BrainResult,
  newBrainRequest,
  type TraceEvent,
} from "../src/core/domain.ts";
import { temporaryFolder, tmpSecrets, withEnv } from "./support/helpers.ts";

type AgyLine = Record<string, unknown>;
type AgySettings = {
  permissions: { deny: string[] };
  toolPermission: string;
  modelProvider?: string;
};
type Log = {
  argv: string[];
  stdin: string;
  key: string | null;
  cwd: string;
};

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

const step = (fields: AgyLine): AgyLine => ({
  event: "step_update",
  step_update: { conversation_id: "C", ...fields },
});
const INIT = { event: "init", conversation_id: "C", init: { model: "gemini-4-hydrogen" } };
const RESULT = (fields: AgyLine = {}): AgyLine => ({
  event: "result",
  result: {
    conversation_id: "C",
    status: "SUCCESS",
    response: "ok",
    usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_tokens: 0 },
    ...fields,
  },
});
const PRICED_KEY = "k-priced-run";
const SUCCESSFUL_RUN: AgyLine[] = [INIT, RESULT()];

interface Played {
  brain: AntigravityBrain;
  log: () => Log;
  home: string;
  dir: string;
}

async function played<T>(
  events: AgyLine[],
  key: string | null,
  use: (played: Played) => Promise<T>,
): Promise<T> {
  const dir = temporaryFolder();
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
      use({
        brain,
        log: () => JSON.parse(readFileSync(logFile, "utf8")),
        home: path.join(dir, "home"),
        dir,
      }),
  );
}

const requestIn = (dir: string, overrides: Partial<BrainRequestFields> = {}): BrainRequest =>
  newBrainRequest({
    systemPrompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "google",
    tools: ["Read"],
    claudeCode: false,
    ...overrides,
  });

const arg = (argv: string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1];
const inputOf = (event: TraceEvent | undefined): Record<string, unknown> =>
  (event?.input ?? {}) as Record<string, unknown>;
const settingsOf = (argv: string[]): AgySettings => JSON.parse(arg(argv, "--settings") ?? "{}");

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
        requestIn(dir, {
          model: "google/gemini-4-neon",
          effort: "low",
          sessionId: "google:C0",
          outputSchema: { type: "object" },
        }),
      );
      const { argv } = log();
      assert.equal(arg(argv, "--model"), "gemini-4-neon");
      assert.equal(arg(argv, "--effort"), "low");
      assert.equal(arg(argv, "--conversation"), "C0");
      assert.ok(arg(argv, "--json-schema")?.endsWith("schema.json"));
      for (const flag of ["--input-format", "--output-format"])
        assert.equal(arg(argv, flag), "stream-json");
      assert.ok(argv.includes("--disable-slash-commands"));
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
      const { stdin } = log();
      assert.ok(stdin.endsWith("\n") && stdin.indexOf("\n") === stdin.length - 1);
      assert.deepEqual(JSON.parse(stdin), { event: "user", message: { content: "INS" } });
      assert.ok(!("modelProvider" in settings));
    },
  );
  await played(SUCCESSFUL_RUN, null, async ({ brain, log, dir }) => {
    await brain.run(requestIn(dir));
    const { argv } = log();
    assert.equal(arg(argv, "--model"), "gemini-4-hydrogen");
    assert.deepEqual(JSON.parse(log().stdin), {
      event: "user",
      message: { content: "SYS\n\nINS" },
    });
    assert.ok(!argv.includes("--conversation") && !argv.includes("--json-schema"));
    await brain.run(requestIn(dir, { model: "google/gemini-9" }));
    assert.equal(arg(log().argv, "--model"), "gemini-9");
  });
  await played(SUCCESSFUL_RUN, "k-123", async ({ brain, log, dir }) => {
    await brain.run(requestIn(dir));
    const given = log();
    assert.equal(given.key, "k-123");
    assert.equal(settingsOf(given.argv).modelProvider, "gemini");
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
      state: "ACTIVE",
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
      tool_info: { output: { entries: ["a", "b"] } },
    }),
    step({ step_index: 6, state: "ACTIVE", step_type: "tool", tool_name: "grep" }),
    step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: "The " }),
    step({ step_index: 4, state: "DONE", step_type: "agent_response", text_delta: "end\n" }),
    step({ step_index: 7, state: "DONE", step_type: "agent_response", text_delta: " \n" }),
    RESULT({ usage: { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_tokens: 500 } }),
  ];
  const run = async (
    key: string | null,
    model: string = "google",
  ): Promise<{ seen: TraceEvent[]; result: BrainResult }> => {
    const seen: TraceEvent[] = [];
    const result = await played(events, key, ({ brain, dir }) =>
      brain.run(requestIn(dir, { model }), (e) => seen.push(e)),
    );
    return { seen, result };
  };
  const { seen, result } = await run(PRICED_KEY);
  const [use, ok, bad, listed, grep, text, done] = seen;
  assert.equal(use?.kind, "tool_use");
  assert.deepEqual([use?.tool, use?.call, use?.input], ["read_file", "2", { Path: "a.txt" }]);
  assert.equal(use?.text, '{"Path":"a.txt"}');
  assert.deepEqual([ok?.kind, ok?.text, ok?.call], ["tool_result", "1 lines, 3 bytes", "2"]);
  assert.equal(inputOf(ok).durationMs, 750);
  assert.deepEqual([bad?.text, inputOf(bad).isError], ["permission check failed", true]);
  assert.equal(inputOf(bad).durationMs, 500);
  assert.equal(listed?.text, '{"entries":["a","b"]}');
  assert.ok(!("durationMs" in inputOf(listed)));
  assert.deepEqual([grep?.kind, grep?.text, grep?.input], ["tool_use", "{}", {}]);
  assert.deepEqual([text?.kind, text?.text], ["text", "The end\n"]);
  assert.equal(done?.kind, "result");
  assert.equal(seen.length, 7);
  assert.equal(result.sessionId, "google:C");
  assert.deepEqual(result.usage, {
    input: 1_000_000,
    cacheRead: 500,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: 100_000,
    context: 0,
  });
  assert.ok(Math.abs(result.costUsd - (1.5 * 1.0005 + 7.5 * 0.1)) < 1e-9);
  const [inRate, outRate] = GOOGLE_MODELS["gemini-4-neon"];
  const neon = (await run(PRICED_KEY, "google/gemini-4-neon")).result;
  assert.ok(Math.abs(neon.costUsd - (inRate * 1.0005 + outRate * 0.1)) < 1e-9);
  assert.equal((await run(PRICED_KEY, "google/gemini-9")).result.costUsd, 0);
  assert.equal((await run(null)).result.costUsd, 0);
});

test("test_a_result_says_how_it_ended_its_structure_and_its_usage", async () => {
  const schema = { type: "object" };
  const text = step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "x" });
  const run = (
    events: AgyLine[],
    overrides: Partial<BrainRequestFields> = {},
  ): Promise<BrainResult> =>
    played(events, null, ({ brain, dir }) => brain.run(requestIn(dir, overrides)));
  assert.deepEqual(
    (
      await run([INIT, text, RESULT({ response: "{}", structured_output: { a: 1 } })], {
        outputSchema: schema,
      })
    ).structured,
    { a: 1 },
  );
  assert.deepEqual(
    (await run([INIT, RESULT({ response: '{"b":2}' })], { outputSchema: schema })).structured,
    { b: 2 },
  );
  const failed = await run([INIT, RESULT({ status: "ERROR", error: "quota used up" })]);
  assert.deepEqual([failed.isError, failed.error], [true, "quota used up"]);
  const object = await run([INIT, RESULT({ status: "ERROR", error: { code: 429 } })]);
  assert.equal(object.error, '{"code":429}');
  const bare = await run([INIT, RESULT({ status: "CANCELLED" })]);
  assert.deepEqual([bare.isError, bare.error], [true, "CANCELLED"]);
  const noParse = await run([INIT, RESULT({ status: "ERROR", response: "x", error: "e" })], {
    outputSchema: schema,
  });
  assert.deepEqual([noParse.error, noParse.structured], ["e", null]);
  const none = await run([INIT, RESULT({ usage: undefined })]);
  assert.deepEqual(none.usage, {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: 0,
    context: 0,
  });
  assert.equal((await run([INIT, RESULT({ usage: { output_tokens: 5 } })])).usage?.output, 5);
  const late = await run([
    { event: "result", result: { conversation_id: "L", status: "SUCCESS" } },
  ]);
  assert.deepEqual([late.sessionId, late.text], ["google:L", ""]);
  assert.equal((await run([step({ step_index: 1 }), RESULT()])).sessionId, "google:C");
});
