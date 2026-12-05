import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AntigravityBrain, GOOGLE_KEY, googleRoute, isGoogle } from "../src/brains/antigravity.ts";
import { BrainError, FakeBrain, Unsupported } from "../src/brains/brain.ts";
import {
  type BrainRequest,
  newBrainRequest,
  newHarnessTool,
  type TraceEvent,
} from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";
import { tmpDir, tmpSecrets, withEnv } from "./support/helpers.ts";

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

const ev = (...events: Ev[]) => events.map((e) => JSON.stringify(e)).join("\n");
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

/** Runs `fn` with a fake agy printing `events` (and exiting `exit`); `key` is the stored Google key, if any. */
async function played<T>(
  events: Ev[],
  key: string | null,
  fn: (p: Played) => Promise<T>,
  env: Record<string, string> = {},
): Promise<T> {
  const dir = tmpDir();
  const script = path.join(dir, "fake_agy.js");
  writeFileSync(script, FAKE, "utf8");
  writeFileSync(path.join(dir, "events.jsonl"), ev(...events), "utf8");
  const secrets = tmpSecrets(key === null ? {} : { [GOOGLE_KEY]: key });
  const brain = new AntigravityBrain(path.join(dir, "home"), secrets, [process.execPath, script]);
  const logFile = path.join(dir, "log.json");
  return await withEnv(
    {
      FAKE_LOG: logFile,
      FAKE_EVENTS: path.join(dir, "events.jsonl"),
      GEMINI_API_KEY: "ambient-key",
      ...env,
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
  assert.ok(isGoogle("google") && isGoogle("google/gemini-4-neon") && !isGoogle("codex"));
  assert.ok(!isGoogle("googleish") && !isGoogle("opus"));
  const route = googleRoute(new FakeBrain());
  assert.equal(route.prefix, "google:");
  assert.ok(route.owns("google/x"));
});

test("test_argv_carries_model_effort_the_conversation_and_the_schema", async () => {
  await played(
    [INIT, RESULT({ response: '{"a":1}', structured_output: { a: 1 } })],
    null,
    async ({ brain, log, dir }) => {
      const schema = { type: "object" };
      await brain.run(
        req(dir, {
          model: "google/gemini-4-neon",
          effort: "low",
          session_id: "google:C0",
          output_schema: schema,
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
    },
  );
  await played(OK, null, async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const { argv } = log();
    assert.equal(arg(argv, "--model"), "gemini-4-hydrogen");
    assert.ok(!argv.includes("--conversation") && !argv.includes("--json-schema"));
  });
});

test("test_settings_deny_every_write_command_url_mcp_and_the_luxebots_home", async () => {
  await played(OK, null, async ({ brain, log, dir, home }) => {
    await brain.run(req(dir));
    const settings = settingsOf(log().argv);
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
  });
});

test("test_the_system_prompt_is_sent_once_and_the_prompt_is_one_json_line_on_stdin", async () => {
  await played(OK, null, async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const { stdin } = log();
    assert.ok(stdin.endsWith("\n") && stdin.indexOf("\n") === stdin.length - 1);
    assert.deepEqual(JSON.parse(stdin), { event: "user", message: { content: "SYS\n\nINS" } });
    await brain.run(req(dir, { session_id: "google:C" }));
    assert.equal(JSON.parse(log().stdin).message.content, "INS");
  });
});

test("test_a_request_asking_what_agy_cannot_do_names_it_in_the_unavailable_note", async () => {
  await played(OK, null, async ({ brain, log, dir }) => {
    const fn = newHarnessTool({
      name: "recall",
      description: "d",
      schema: {},
      handler: async () => "",
    });
    await brain.run(
      req(dir, { functions: [fn], max_calls: 12, steers: async () => null as never }),
    );
    assert.equal(
      JSON.parse(log().stdin).message.content,
      "SYS\n\nINS\n\n(Unavailable on this engine: tools recall; max_calls; steers.)",
    );
  });
});

test("test_an_api_key_goes_to_agy_in_its_environment_and_its_settings", async () => {
  await played(OK, "k-123", async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const l = log();
    assert.equal(l.key, "k-123");
    assert.equal(settingsOf(l.argv).modelProvider, "gemini");
  });
});

test("test_without_a_key_agy_signs_in_itself_and_an_ambient_key_is_not_passed", async () => {
  await played(OK, null, async ({ brain, log, dir }) => {
    await brain.run(req(dir));
    const l = log();
    assert.equal(l.key, null);
    assert.ok(!("modelProvider" in settingsOf(l.argv)));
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
    step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: "The " }),
    step({ step_index: 4, state: "DONE", step_type: "agent_response", text_delta: "end\n" }),
    RESULT({ usage: { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_tokens: 500 } }),
  ];
  const run = async (key: string | null) => {
    const seen: TraceEvent[] = [];
    const result = await played(events, key, ({ brain, dir }) =>
      brain.run(req(dir), (e) => seen.push(e)),
    );
    return { seen, result };
  };
  const { seen, result } = await run("k");
  const [use, ok, bad, text, done] = seen;
  assert.equal(use?.kind, "tool_use");
  assert.deepEqual([use?.tool, use?.call, use?.input], ["read_file", "2", { Path: "a.txt" }]);
  assert.equal(use?.text, '{"Path":"a.txt"}');
  assert.deepEqual([ok?.kind, ok?.text, ok?.call], ["tool_result", "1 lines, 3 bytes", "2"]);
  assert.equal(inp(ok).duration_ms, 750);
  assert.deepEqual([bad?.text, inp(bad).is_error], ["permission check failed", true]);
  assert.deepEqual([text?.kind, text?.text], ["text", "The end\n"]);
  assert.equal(done?.kind, "result");
  assert.equal(seen.length, 5);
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
  assert.equal((await run(null)).result.cost_usd, 0); // a plan reports no price
});

test("test_a_failed_result_is_an_error_result_with_its_text", async () => {
  await played(
    [INIT, RESULT({ status: "ERROR", error: "quota used up, key k-secret" })],
    "k-secret",
    async ({ brain, dir }) => {
      const r = await brain.run(req(dir));
      assert.ok(r.is_error);
      assert.equal(r.error, "quota used up, key [key]");
    },
    { FAKE_EXIT: "1" },
  );
});

test("test_an_exit_without_a_result_reports_the_stderr_tail_and_without_a_conversation_it_raises", async () => {
  await played(
    [INIT],
    null,
    async ({ brain, dir }) => {
      const r = await brain.run(req(dir));
      assert.ok(r.is_error);
      assert.equal(r.error, "boom");
    },
    { FAKE_EXIT: "3", FAKE_STDERR: "boom" },
  );
  await played(
    [],
    "k-secret",
    async ({ brain, dir }) => {
      await assert.rejects(
        brain.run(req(dir)),
        (e) => e instanceof BrainError && e.message === "google failed to start (exit 3): no [key]",
      );
    },
    { FAKE_EXIT: "3", FAKE_STDERR: "no k-secret" },
  );
});

test("test_structured_output_comes_from_the_result_or_its_response_and_is_not_traced_as_text", async () => {
  const text = step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "x" });
  const schema = { type: "object" };
  await played(
    [INIT, text, RESULT({ response: "{}", structured_output: { a: 1 } })],
    null,
    async ({ brain, dir }) => {
      const seen: TraceEvent[] = [];
      const r = await brain.run(req(dir, { output_schema: schema }), (e) => seen.push(e));
      assert.deepEqual(r.structured, { a: 1 });
      assert.deepEqual(
        seen.map((e) => e.kind),
        ["result"],
      );
    },
  );
  await played([INIT, RESULT({ response: '{"b":2}' })], null, async ({ brain, dir }) => {
    assert.deepEqual((await brain.run(req(dir, { output_schema: schema }))).structured, { b: 2 });
  });
  await played([INIT, RESULT({ response: "prose" })], null, async ({ brain, dir }) => {
    const r = await brain.run(req(dir, { output_schema: schema }));
    assert.ok(r.is_error);
    assert.match(r.error ?? "", /^google returned no JSON: prose/);
  });
});

test("test_a_request_agy_cannot_serve_is_refused_not_retried", async () => {
  await played(OK, null, async ({ brain, dir, log }) => {
    for (const tools of [["Edit"], ["Bash"], ["PowerShell"], ["Read", "Write"]]) {
      await assert.rejects(brain.run(req(dir, { tools })), (e) => e instanceof Unsupported);
    }
    await assert.rejects(
      brain.run(req(dir, { read_root: dir })),
      (e) => e instanceof Unsupported && /inside the repo/.test(e.message),
    );
    await assert.rejects(
      brain.run(req(dir, { trusted: false })),
      (e) => e instanceof Unsupported && /\/trust this folder first/.test(e.message),
    );
    assert.throws(() => log()); // agy never ran
  });
  await assert.rejects(
    new AntigravityBrain("h", tmpSecrets(), [""]).run(req(tmpDir())),
    (e) => e instanceof Unsupported && /agy\) is not installed/.test(e.message),
  );
});

test("test_an_abort_signal_kills_the_agy_process_and_the_run_rejects_with_an_abort_error", async () => {
  const dir = tmpDir();
  const script = path.join(dir, "slow.js");
  writeFileSync(
    script,
    `console.log(JSON.stringify({event:"init",conversation_id:"C"}));setInterval(()=>{},1000);`,
    "utf8",
  );
  const ac = new AbortController();
  const run = new AntigravityBrain(dir, tmpSecrets(), [process.execPath, script]).run(
    req(dir),
    undefined,
    ac.signal,
  );
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(run, (e) => isAbort(e));
});
