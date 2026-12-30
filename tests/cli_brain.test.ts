import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AntigravityBrain, GOOGLE_KEY } from "../src/brains/antigravity.ts";
import { type Brain, BrainError, UnsupportedRequestError } from "../src/brains/brain.ts";
import { CodexBrain, OPENAI_KEY } from "../src/brains/codex.ts";
import {
  type BrainRequest,
  type BrainRequestFields,
  type BrainResult,
  newBrainRequest,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
  type TraceEvent,
} from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";
import { temporaryFolder, tmpSecrets, withEnv } from "./support/helpers.ts";

type EngineLine = Record<string, unknown>;

interface Engine {
  name: string;
  model: string;
  prefix: string;
  keyEnv: string;
  keyName: string;
  missing: RegExp;
  schemaFlag: string;
  webAndImages: boolean;
  make(dir: string, key: string | null, command?: string[]): Brain;
  promptOf(stdin: string): string;
  answer(text: string): EngineLine[];
  quiet: EngineLine[];
  toolOutput(output: string): EngineLine[];
  failed(message: string): EngineLine[];
}

const ENGINES: Engine[] = [
  {
    name: "codex",
    model: "openai",
    prefix: "openai:",
    missing: /codex CLI is not installed/,
    keyEnv: "CODEX_API_KEY",
    keyName: OPENAI_KEY,
    schemaFlag: "--output-schema",
    webAndImages: false,
    promptOf: (stdin: string): string => stdin,
    make: (_dir: string, key: string | null, command?: string[]): Brain =>
      new CodexBrain(tmpSecrets(key === null ? {} : { [OPENAI_KEY]: key }), command),
    answer: (text: string): EngineLine[] => [
      { type: "thread.started", thread_id: "T1" },
      { type: "item.completed", item: { id: "i1", type: "agent_message", text } },
      { type: "turn.completed", usage: {} },
    ],
    quiet: [{ type: "thread.started", thread_id: "T1" }],
    toolOutput: (output: string): EngineLine[] => [
      { type: "thread.started", thread_id: "T1" },
      {
        type: "item.completed",
        item: { type: "command_execution", command: "env", aggregated_output: output },
      },
      {
        type: "item.completed",
        item: { type: "mcp_tool_call", result: { content: [{ text: output }] } },
      },
      { type: "turn.completed", usage: {} },
    ],
    failed: (message: string): EngineLine[] => [
      { type: "thread.started", thread_id: "T1" },
      { type: "turn.failed", error: { message } },
    ],
  },
  {
    name: "google",
    model: "google",
    prefix: "google:",
    missing: /agy\) is not installed/,
    keyEnv: "GEMINI_API_KEY",
    keyName: GOOGLE_KEY,
    schemaFlag: "--json-schema",
    webAndImages: true,
    promptOf: (stdin: string): string => {
      assert.ok(stdin.endsWith("\n") && stdin.indexOf("\n") === stdin.length - 1, "one line");
      return JSON.parse(stdin).message.content;
    },
    make: (dir: string, key: string | null, command?: string[]): Brain =>
      new AntigravityBrain(
        path.join(dir, "home"),
        tmpSecrets(key === null ? {} : { [GOOGLE_KEY]: key }),
        command,
      ),
    answer: (text: string): EngineLine[] => [
      { event: "init", conversation_id: "C" },
      {
        event: "result",
        result: { conversation_id: "C", status: "SUCCESS", response: text, usage: {} },
      },
    ],
    quiet: [{ event: "init", conversation_id: "C" }],
    toolOutput: (output: string): EngineLine[] => [
      { event: "init", conversation_id: "C" },
      {
        event: "step_update",
        step_update: { step_type: "tool", state: "DONE", tool_info: { output } },
      },
      { event: "result", result: { conversation_id: "C", status: "SUCCESS", usage: {} } },
    ],
    failed: (message: string): EngineLine[] => [
      { event: "init", conversation_id: "C" },
      { event: "result", result: { conversation_id: "C", status: "ERROR", error: message } },
    ],
  },
];

const FAKE = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
const argv = process.argv.slice(2);
const flag = process.env.FAKE_SCHEMA_FLAG;
const i = argv.indexOf(flag);
const schema = i < 0 ? null : argv[i + 1];
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({
  argv, stdin, cwd: process.cwd(), key: process.env[process.env.FAKE_KEY_ENV] ?? null,
  schema, schemaText: schema === null ? null : fs.readFileSync(schema, "utf8"),
}));
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
for (const line of fs.readFileSync(process.env.FAKE_EVENTS, "utf8").split("\\n")) console.log(line);
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

interface ProgramLog {
  argv: string[];
  stdin: string;
  prompt: string;
  cwd: string;
  key: string | null;
  schema: string | null;
  schemaText: string | null;
}

interface RunOptions {
  exit?: number;
  stderr?: string;
  trace?: (event: TraceEvent) => void;
  signal?: AbortSignal;
}

interface Rig {
  brain: Brain;
  dir: string;
  log: () => ProgramLog;
  ran: () => boolean;
  prints: (events: (EngineLine | string)[]) => void;
  start: (overrides: Partial<BrainRequestFields>, options?: RunOptions) => Promise<BrainResult>;
}

function rig(engine: Engine, key: string | null): Rig {
  const dir = temporaryFolder();
  const script = path.join(dir, "fake.js");
  const logFile = path.join(dir, "log.json");
  const eventsFile = path.join(dir, "events.jsonl");
  writeFileSync(script, FAKE, "utf8");
  const brain = engine.make(dir, key, [process.execPath, script]);
  const request = (overrides: Partial<BrainRequestFields>): BrainRequest =>
    newBrainRequest({
      systemPrompt: "SYS",
      instruction: "INS",
      cwd: dir,
      model: engine.model,
      tools: ["Read"],
      claudeCode: false,
      ...overrides,
    });
  return {
    brain,
    dir,
    log: (): ProgramLog => {
      const raw = JSON.parse(readFileSync(logFile, "utf8")) as ProgramLog;
      return { ...raw, prompt: engine.promptOf(raw.stdin) };
    },
    ran: (): boolean => existsSync(logFile),
    prints: (events: (EngineLine | string)[]): void =>
      writeFileSync(
        eventsFile,
        events
          .map((event) => (typeof event === "string" ? event : JSON.stringify(event)))
          .join("\n"),
        "utf8",
      ),
    start: (
      overrides: Partial<BrainRequestFields>,
      options: RunOptions = {},
    ): Promise<BrainResult> =>
      withEnv(
        {
          FAKE_LOG: logFile,
          FAKE_EVENTS: eventsFile,
          FAKE_SCHEMA_FLAG: engine.schemaFlag,
          FAKE_KEY_ENV: engine.keyEnv,
          FAKE_EXIT: String(options.exit ?? 0),
          FAKE_STDERR: options.stderr,
          [engine.keyEnv]: "ambient-key",
        },
        () => brain.run(request(overrides), options.trace, options.signal),
      ),
  };
}

const NOTE = /\(Unavailable on this engine: ([^)]*)\.\)/;
const noteOf = (stdin: string): string | null => stdin.match(NOTE)?.[1] ?? null;

const recall = newHarnessTool({
  name: "recall",
  description: "d",
  schema: {},
  handler: async (): Promise<string> => "",
});

test("test_a_request_a_read_only_cli_engine_cannot_serve_is_refused_before_anything_runs", async () => {
  for (const engine of ENGINES) {
    const rigged = rig(engine, null);
    rigged.prints(engine.answer("x"));
    const refused: [Partial<BrainRequestFields>, UnsupportedRequestError["reason"], RegExp][] = [
      [{ tools: ["Edit"] }, "writes", /read-only roles here; the role needs Edit/],
      [{ tools: ["Bash"] }, "writes", /needs Bash/],
      [{ tools: ["PowerShell"] }, "writes", /needs PowerShell/],
      [{ tools: ["Read", "Write"] }, "writes", /needs Write/],
      [{ tools: ["Write", "Edit", "Read"] }, "writes", /needs Edit, Write/],
      [{ readRoot: rigged.dir }, "read_root", /inside the repo/],
      [{ trusted: false }, "untrusted", /reads/],
    ];
    for (const [overrides, reason, message] of refused) {
      await assert.rejects(
        rigged.start(overrides),
        (error) => {
          assert.ok(
            error instanceof UnsupportedRequestError && !(error instanceof BrainError),
            engine.name,
          );
          assert.equal(error.reason, reason, `${engine.name} ${JSON.stringify(overrides)}`);
          assert.ok(message.test(error.message), `${engine.name}: ${error.message}`);
          assert.ok(error.message.includes(engine.name));
          return true;
        },
        `${engine.name} ${JSON.stringify(overrides)}`,
      );
    }
    assert.ok(!rigged.ran(), `${engine.name} never ran`);
    for (const tools of [["Read", "Grep", "Glob"], []]) {
      assert.equal((await rigged.start({ tools })).isError, false, engine.name);
    }
    await assert.rejects(
      engine.make(rigged.dir, null, [""]).run(
        newBrainRequest({
          systemPrompt: "",
          instruction: "x",
          cwd: rigged.dir,
          model: engine.model,
        }),
      ),
      (e) =>
        e instanceof UnsupportedRequestError &&
        e.reason === "not_installed" &&
        engine.missing.test(e.message),
      engine.name,
    );
  }
});

test("test_the_system_prompt_goes_in_once_and_a_session_of_another_provider_is_no_resume", async () => {
  for (const engine of ENGINES) {
    const rigged = rig(engine, null);
    rigged.prints(engine.answer("x"));
    await rigged.start({});
    assert.ok(rigged.log().prompt.includes("SYS\n\nINS"), engine.name);
    await rigged.start({ sessionId: `${engine.prefix}T9` });
    assert.ok(!rigged.log().prompt.includes("SYS"), engine.name);
    assert.ok(rigged.log().prompt.includes("INS"), engine.name);
    assert.ok(
      rigged.log().argv.includes("T9") || rigged.log().argv.includes("--conversation"),
      engine.name,
    );
    for (const sessionId of ["claude-abc", "", "codex:T9", "openai", "google"]) {
      await rigged.start({ sessionId: sessionId === "" ? null : sessionId });
      assert.ok(rigged.log().prompt.includes("SYS\n\nINS"), `${engine.name} ${sessionId}`);
      assert.ok(!rigged.log().argv.includes("T9"), `${engine.name} ${sessionId}`);
    }
    assert.equal(path.resolve(rigged.log().cwd), path.resolve(rigged.dir));
  }
});

test("test_every_field_a_cli_engine_cannot_honour_is_named_in_the_unavailable_note", async () => {
  const asks = async (): Promise<null> => null;
  const plain: Partial<BrainRequestFields>[] = [
    {},
    { canUseTool: asks },
    { model: "x", effort: "low", outputSchema: null, claudeCode: true, trusted: true },
  ];
  const named: [Partial<BrainRequestFields>, string][] = [
    [{ functions: [recall] }, "tools recall"],
    [
      {
        functions: [
          recall,
          newHarnessTool({
            name: "lookup",
            description: "d",
            schema: {},
            handler: async (): Promise<string> => "",
          }),
        ],
      },
      "tools recall, lookup",
    ],
    [
      { subagents: [newSubagent({ name: "review", description: "d", prompt: "p" })] },
      "subagents review",
    ],
    [{ afterEdits: ["review"] }, "afterEdits"],
    [{ maxCalls: 12 }, "maxCalls"],
    [{ maxBudgetUsd: 1 }, "maxBudgetUsd"],
    [{ sandbox: newSandboxPolicy({ allowedDomains: ["example.com"] }) }, "sandbox"],
    [{ cacheTtl: "1h" }, "cacheTtl"],
    [{ steers: async (): Promise<never> => null as never }, "steers"],
    [{ beforeWrite: (): null => null }, "beforeWrite"],
    [{ beforeStop: async (): Promise<null> => null }, "beforeStop"],
    [{ approval: "exec", canUseTool: asks }, "approval"],
    [
      {
        functions: [recall],
        subagents: [newSubagent({ name: "review", description: "d", prompt: "p" })],
        afterEdits: ["review"],
        maxCalls: 12,
        maxBudgetUsd: 1,
        sandbox: newSandboxPolicy({ allowedDomains: ["example.com"] }),
        cacheTtl: "1h",
        steers: async (): Promise<never> => null as never,
        beforeWrite: (): null => null,
        beforeStop: async (): Promise<null> => null,
        approval: "exec",
      },
      "tools recall; subagents review; afterEdits; maxCalls; maxBudgetUsd; sandbox; cacheTtl; steers; beforeWrite; beforeStop; approval",
    ],
  ];
  const extra: [Partial<BrainRequestFields>, string][] = [
    [{ web: { allowedDomains: ["example.com"] } as never }, "web"],
    [{ images: [{ mediaType: "image/png", data: "AA==" }] }, "images"],
  ];
  const pdf: Partial<BrainRequestFields> = {
    images: [{ mediaType: "application/pdf", data: "AA==" }],
  };
  for (const engine of ENGINES) {
    const rigged = rig(engine, null);
    rigged.prints(engine.answer("x"));
    for (const overrides of plain) {
      await rigged.start(overrides);
      assert.equal(
        rigged.log().prompt,
        "SYS\n\nINS",
        `${engine.name} ${JSON.stringify(overrides)}`,
      );
    }
    for (const [overrides, want] of named) {
      await rigged.start(overrides);
      assert.equal(noteOf(rigged.log().prompt), want, `${engine.name} ${Object.keys(overrides)}`);
    }
    await rigged.start(pdf);
    assert.match(noteOf(rigged.log().prompt) ?? "", /^(PDFs|images)$/, engine.name);
    for (const [overrides, want] of extra) {
      await rigged.start(overrides);
      assert.equal(
        noteOf(rigged.log().prompt),
        engine.webAndImages ? want : null,
        `${engine.name} ${want}`,
      );
    }
    await rigged.start({ maxCalls: 12, sessionId: `${engine.prefix}T9` });
    assert.equal(noteOf(rigged.log().prompt), "maxCalls", engine.name);
  }
});

test("test_a_kept_key_reaches_the_program_and_never_the_ambient_one_nor_any_text_shown", async () => {
  for (const engine of ENGINES) {
    const none = rig(engine, null);
    none.prints(engine.answer("x"));
    await none.start({});
    assert.equal(none.log().key, null, `${engine.name}: the ambient key is not passed on`);

    const kept = rig(engine, "k-secret");
    kept.prints(engine.answer("x"));
    await kept.start({});
    assert.equal(kept.log().key, "k-secret", engine.name);

    kept.prints(engine.failed("bad key k-secret, k-secret"));
    const seen: TraceEvent[] = [];
    const rigged = await kept.start(
      {},
      {
        trace: (event: TraceEvent): void => {
          seen.push(event);
        },
      },
    );
    assert.ok(rigged.isError);
    assert.equal(rigged.error, "bad key [key], [key]", engine.name);
    assert.equal(seen.at(-1)?.text, "bad key [key], [key]", engine.name);

    kept.prints(engine.toolOutput("KEY=k-secret"));
    const traced: TraceEvent[] = [];
    await kept.start(
      {},
      {
        trace: (event: TraceEvent): void => {
          traced.push(event);
        },
      },
    );
    const outputs = traced.filter((event) => event.kind === "tool_result");
    assert.ok(outputs.length > 0, engine.name);
    for (const event of outputs) assert.equal(event.text, "KEY=[key]", engine.name);

    kept.prints([]);
    await assert.rejects(
      kept.start({}, { exit: 3, stderr: "no k-secret" }),
      (e) =>
        e instanceof BrainError &&
        e.message === `${engine.name} failed to start (exit 3): no [key]`,
      engine.name,
    );
  }
});

test("test_a_run_ends_in_a_result_an_error_result_or_a_brain_error_by_what_the_program_printed", async () => {
  for (const engine of ENGINES) {
    const rigged = rig(engine, null);
    rigged.prints(["starting...", "[1,2]", '"text"', "null", "", ...engine.answer("fine")]);
    const ok = await rigged.start({});
    assert.deepEqual([ok.text, ok.isError, ok.error], ["fine", false, null], engine.name);
    assert.ok(ok.sessionId.startsWith(engine.prefix), engine.name);
    rigged.prints(engine.quiet);
    const quiet = await rigged.start({}, { exit: 3, stderr: "boom" });
    assert.ok(quiet.isError, engine.name);
    assert.equal(quiet.error, "boom", engine.name);
    const long = await rigged.start({}, { stderr: `${"a".repeat(1000)}END  \n` });
    assert.equal(long.error?.length, 800, engine.name);
    assert.ok(long.error?.endsWith("END"), engine.name);
    rigged.prints([]);
    await assert.rejects(
      rigged.start({}, { exit: 2 }),
      (e) => e instanceof BrainError && /failed to start \(exit 2\)/.test(e.message),
      engine.name,
    );
    const gone = engine.make(rigged.dir, null, [path.join(rigged.dir, "no-such-program")]);
    await assert.rejects(
      gone.run(
        newBrainRequest({
          systemPrompt: "",
          instruction: "x",
          cwd: rigged.dir,
          model: engine.model,
          claudeCode: false,
        }),
      ),
      (e) =>
        e instanceof BrainError &&
        !(e instanceof UnsupportedRequestError) &&
        /cannot start/.test(e.message),
      engine.name,
    );
  }
});

test("test_a_schema_run_hands_the_schema_over_in_a_file_that_is_gone_after_and_parses_the_answer", async () => {
  const schema = { type: "object", properties: { verdict: { type: "string" } } };
  for (const engine of ENGINES) {
    const rigged = rig(engine, null);
    const out = { verdict: "ok", notes: ["a", "é Việt"] };
    rigged.prints(engine.answer(JSON.stringify(out)));
    const seen: TraceEvent[] = [];
    const ok = await rigged.start(
      { outputSchema: schema },
      {
        trace: (event: TraceEvent): void => {
          seen.push(event);
        },
      },
    );
    assert.deepEqual(ok.structured, out, engine.name);
    assert.equal(rigged.log().schemaText, JSON.stringify(schema), engine.name);
    assert.ok(
      rigged.log().schema && !existsSync(rigged.log().schema as string),
      `${engine.name}: tmp removed`,
    );
    assert.deepEqual(
      seen.map((e) => e.kind),
      ["result"],
      engine.name,
    );
    assert.ok(seen[0].text.includes("verdict: ok"), engine.name);

    const prose = "prose ".repeat(100);
    rigged.prints(engine.answer(prose));
    const bad = await rigged.start({ outputSchema: schema });
    assert.ok(bad.isError, engine.name);
    assert.ok(bad.error?.startsWith(`${engine.name} returned no JSON: prose prose`), engine.name);
    assert.ok((bad.error?.length ?? 0) < prose.length, engine.name);

    rigged.prints(engine.answer("{}"));
    const plain = await rigged.start({});
    assert.deepEqual([plain.structured, plain.text], [null, "{}"], engine.name);
  }
});

test("test_an_abort_before_or_during_a_run_rejects_with_an_abort_error_and_the_program_is_stopped", async () => {
  for (const engine of ENGINES) {
    const dir = temporaryFolder();
    const script = path.join(dir, "slow.js");
    writeFileSync(
      script,
      `console.log(${JSON.stringify(JSON.stringify(engine.quiet[0]))});setInterval(()=>{},1000);`,
      "utf8",
    );
    const brain = engine.make(dir, null, [process.execPath, script]);
    const request = newBrainRequest({
      systemPrompt: "",
      instruction: "x",
      cwd: dir,
      model: engine.model,
      claudeCode: false,
    });
    await assert.rejects(
      brain.run(request, undefined, AbortSignal.abort()),
      (e) => isAbort(e),
      engine.name,
    );
    const controller = new AbortController();
    const run = brain.run(request, undefined, controller.signal);
    setTimeout(() => controller.abort(), 300);
    await assert.rejects(run, (e) => isAbort(e), engine.name);
  }
});
