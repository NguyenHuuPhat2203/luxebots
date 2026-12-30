import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AntigravityBrain, GOOGLE_KEY } from "../src/brains/antigravity.ts";
import { type Brain, BrainError, UnsupportedRequestError } from "../src/brains/brain.ts";
import { CodexBrain, OPENAI_KEY } from "../src/brains/codex.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainRequest,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
  type TraceEvent,
} from "../src/core/domain.ts";
import { isAbort } from "../src/std/aio.ts";
import { tmpDir, tmpSecrets, withEnv } from "./support/helpers.ts";

/**
 * What `CliBrain` does for every engine, once, over both of them: one fake program per engine
 * that logs what it was given and prints the events its script holds.
 */
type Ev = Record<string, unknown>;

interface Engine {
  name: string;
  model: string;
  prefix: string;
  /** the environment variable the engine's key travels in */
  keyEnv: string;
  keyName: string;
  /** what its "not installed" refusal says */
  missing: RegExp;
  /** the argv flag that carries the schema file */
  schemaFlag: string;
  /** an engine that names these in its note too (the codex table says nothing of them) */
  webAndImages: boolean;
  make(dir: string, key: string | null, command?: string[]): Brain;
  /** the prompt as the program received it on stdin */
  promptOf(stdin: string): string;
  /** a conversation that started and ended with `text` as its answer */
  answer(text: string): Ev[];
  /** a conversation that started and then went quiet: no result */
  quiet: Ev[];
  /** a conversation that failed with `message` */
  failed(message: string): Ev[];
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
    promptOf: (stdin) => stdin,
    make: (_dir, key, command) =>
      new CodexBrain(tmpSecrets(key === null ? {} : { [OPENAI_KEY]: key }), command),
    answer: (text) => [
      { type: "thread.started", thread_id: "T1" },
      { type: "item.completed", item: { id: "i1", type: "agent_message", text } },
      { type: "turn.completed", usage: {} },
    ],
    quiet: [{ type: "thread.started", thread_id: "T1" }],
    failed: (message) => [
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
    promptOf: (stdin) => {
      assert.ok(stdin.endsWith("\n") && stdin.indexOf("\n") === stdin.length - 1, "one line");
      return JSON.parse(stdin).message.content;
    },
    make: (dir, key, command) =>
      new AntigravityBrain(
        path.join(dir, "home"),
        tmpSecrets(key === null ? {} : { [GOOGLE_KEY]: key }),
        command,
      ),
    answer: (text) => [
      { event: "init", conversation_id: "C" },
      {
        event: "result",
        result: { conversation_id: "C", status: "SUCCESS", response: text, usage: {} },
      },
    ],
    quiet: [{ event: "init", conversation_id: "C" }],
    failed: (message) => [
      { event: "init", conversation_id: "C" },
      { event: "result", result: { conversation_id: "C", status: "ERROR", error: message } },
    ],
  },
];

/** A fake engine program: logs argv, stdin, cwd, its key and its schema file, then prints the events. */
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

interface Log {
  argv: string[];
  stdin: string;
  /** the prompt inside it */
  prompt: string;
  cwd: string;
  key: string | null;
  schema: string | null;
  schemaText: string | null;
}

interface Run {
  brain: Brain;
  dir: string;
  log: () => Log;
  ran: () => boolean;
  /** the events the program prints from now on, raw lines allowed */
  prints: (events: (Ev | string)[]) => void;
  /** runs `request` with the environment of the fake program set */
  go: (
    request: Partial<BrainRequest>,
    opts?: {
      exit?: number;
      stderr?: string;
      trace?: (e: TraceEvent) => void;
      signal?: AbortSignal;
    },
  ) => Promise<BrainResult>;
}

/** An engine's brain over the fake program, with a key kept or none. */
function rig(engine: Engine, key: string | null): Run {
  const dir = tmpDir();
  const script = path.join(dir, "fake.js");
  const logFile = path.join(dir, "log.json");
  const eventsFile = path.join(dir, "events.jsonl");
  writeFileSync(script, FAKE, "utf8");
  const brain = engine.make(dir, key, [process.execPath, script]);
  const request = (kw: Partial<BrainRequest>) =>
    newBrainRequest({
      systemPrompt: "SYS",
      instruction: "INS",
      cwd: dir,
      model: engine.model,
      tools: ["Read"],
      claudeCode: false,
      ...kw,
    });
  return {
    brain,
    dir,
    log: () => {
      const raw = JSON.parse(readFileSync(logFile, "utf8")) as Log;
      return { ...raw, prompt: engine.promptOf(raw.stdin) };
    },
    ran: () => existsSync(logFile),
    prints: (events) =>
      writeFileSync(
        eventsFile,
        events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n"),
        "utf8",
      ),
    go: (kw, opts = {}) =>
      withEnv(
        {
          FAKE_LOG: logFile,
          FAKE_EVENTS: eventsFile,
          FAKE_SCHEMA_FLAG: engine.schemaFlag,
          FAKE_KEY_ENV: engine.keyEnv,
          FAKE_EXIT: String(opts.exit ?? 0),
          FAKE_STDERR: opts.stderr,
          [engine.keyEnv]: "ambient-key",
        },
        () => brain.run(request(kw), opts.trace, opts.signal),
      ),
  };
}

const NOTE = /\(Unavailable on this engine: ([^)]*)\.\)/;
const noteOf = (stdin: string) => stdin.match(NOTE)?.[1] ?? null;

const recall = newHarnessTool({
  name: "recall",
  description: "d",
  schema: {},
  handler: async () => "",
});

test("test_a_request_a_read_only_cli_engine_cannot_serve_is_refused_before_anything_runs", async () => {
  for (const engine of ENGINES) {
    const r = rig(engine, null);
    r.prints(engine.answer("x"));
    const refused: [Partial<BrainRequest>, UnsupportedRequestError["reason"], RegExp][] = [
      [{ tools: ["Edit"] }, "writes", /read-only roles here; the role needs Edit/],
      [{ tools: ["Bash"] }, "writes", /needs Bash/],
      [{ tools: ["PowerShell"] }, "writes", /needs PowerShell/],
      [{ tools: ["Read", "Write"] }, "writes", /needs Write/],
      [{ tools: ["Write", "Edit", "Read"] }, "writes", /needs Edit, Write/], // sorted
      [{ readRoot: r.dir }, "read_root", /inside the repo/],
      [{ trusted: false }, "untrusted", /reads/],
    ];
    for (const [kw, reason, message] of refused) {
      await assert.rejects(
        r.go(kw),
        (e) => {
          assert.ok(
            e instanceof UnsupportedRequestError && !(e instanceof BrainError),
            engine.name,
          );
          assert.equal(e.reason, reason, `${engine.name} ${JSON.stringify(kw)}`);
          assert.ok(message.test(e.message), `${engine.name}: ${e.message}`);
          assert.ok(e.message.includes(engine.name));
          return true;
        },
        `${engine.name} ${JSON.stringify(kw)}`,
      );
    }
    assert.ok(!r.ran(), `${engine.name} never ran`);
    // a read-only tool set, and no tools at all, are served
    for (const tools of [["Read", "Grep", "Glob"], []]) {
      assert.equal((await r.go({ tools })).isError, false, engine.name);
    }
    // its program is not on PATH: not retryable either
    await assert.rejects(
      engine
        .make(r.dir, null, [""])
        .run(
          newBrainRequest({ systemPrompt: "", instruction: "x", cwd: r.dir, model: engine.model }),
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
    const r = rig(engine, null);
    r.prints(engine.answer("x"));
    await r.go({});
    assert.ok(r.log().prompt.includes("SYS\n\nINS"), engine.name);
    await r.go({ sessionId: `${engine.prefix}T9` });
    // the thread holds the system prompt already: only the instruction goes in
    assert.ok(!r.log().prompt.includes("SYS"), engine.name);
    assert.ok(r.log().prompt.includes("INS"), engine.name);
    assert.ok(r.log().argv.includes("T9") || r.log().argv.includes("--conversation"), engine.name);
    for (const sid of ["claude-abc", "", "codex:T9", "openai", "google"]) {
      await r.go({ sessionId: sid === "" ? null : sid });
      assert.ok(r.log().prompt.includes("SYS\n\nINS"), `${engine.name} ${sid}`);
      assert.ok(!r.log().argv.includes("T9"), `${engine.name} ${sid}`);
    }
    // the folder of the run is the request's, and the program saw no key of the environment's
    assert.equal(path.resolve(r.log().cwd), path.resolve(r.dir));
  }
});

test("test_every_field_a_cli_engine_cannot_honour_is_named_in_the_unavailable_note", async () => {
  const asks = async () => null;
  const plain: Partial<BrainRequest>[] = [
    {},
    { canUseTool: asks }, // yolo asks nothing
    { model: "x", effort: "low", outputSchema: null, claudeCode: true, trusted: true },
  ];
  const named: [Partial<BrainRequest>, string][] = [
    [{ functions: [recall] }, "tools recall"],
    [
      {
        functions: [
          recall,
          newHarnessTool({ name: "lookup", description: "d", schema: {}, handler: async () => "" }),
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
    [{ steers: async () => null as never }, "steers"],
    [{ beforeWrite: () => null }, "beforeWrite"],
    [{ beforeStop: async () => null }, "beforeStop"],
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
        steers: async () => null as never,
        beforeWrite: () => null,
        beforeStop: async () => null,
        approval: "exec",
      },
      "tools recall; subagents review; afterEdits; maxCalls; maxBudgetUsd; sandbox; cacheTtl; steers; beforeWrite; beforeStop; approval",
    ],
  ];
  const extra: [Partial<BrainRequest>, string][] = [
    [{ web: { allowedDomains: ["example.com"] } as never }, "web"],
    [{ images: [{ mediaType: "image/png", data: "AA==" }] }, "images"],
  ];
  const pdf: Partial<BrainRequest> = { images: [{ mediaType: "application/pdf", data: "AA==" }] };
  for (const engine of ENGINES) {
    const r = rig(engine, null);
    r.prints(engine.answer("x"));
    for (const kw of plain) {
      await r.go(kw);
      assert.equal(r.log().prompt, "SYS\n\nINS", `${engine.name} ${JSON.stringify(kw)}`);
    }
    for (const [kw, want] of named) {
      await r.go(kw);
      assert.equal(noteOf(r.log().prompt), want, `${engine.name} ${Object.keys(kw)}`);
    }
    await r.go(pdf);
    assert.match(noteOf(r.log().prompt) ?? "", /^(PDFs|images)$/, engine.name); // none of them reads one
    for (const [kw, want] of extra) {
      await r.go(kw);
      // an engine that has a web tool or takes images says so; the other says nothing of it
      assert.equal(
        noteOf(r.log().prompt),
        engine.webAndImages ? want : null,
        `${engine.name} ${want}`,
      );
    }
    // a resumed turn names them too
    await r.go({ maxCalls: 12, sessionId: `${engine.prefix}T9` });
    assert.equal(noteOf(r.log().prompt), "maxCalls", engine.name);
  }
});

test("test_a_kept_key_reaches_the_program_and_never_the_ambient_one_nor_any_text_shown", async () => {
  for (const engine of ENGINES) {
    const none = rig(engine, null);
    none.prints(engine.answer("x"));
    await none.go({});
    assert.equal(none.log().key, null, `${engine.name}: the ambient key is not passed on`);

    const kept = rig(engine, "k-secret");
    kept.prints(engine.answer("x"));
    await kept.go({});
    assert.equal(kept.log().key, "k-secret", engine.name);

    // a failed turn that quotes it shows it scrubbed, in the error and in the trace's result line
    kept.prints(engine.failed("bad key k-secret, k-secret"));
    const seen: TraceEvent[] = [];
    const r = await kept.go({}, { trace: (e) => seen.push(e) });
    assert.ok(r.isError);
    assert.equal(r.error, "bad key [key], [key]", engine.name);
    assert.equal(seen.at(-1)?.text, "bad key [key], [key]", engine.name);

    // so does a program that quotes it and never starts a conversation
    kept.prints([]);
    await assert.rejects(
      kept.go({}, { exit: 3, stderr: "no k-secret" }),
      (e) =>
        e instanceof BrainError &&
        e.message === `${engine.name} failed to start (exit 3): no [key]`,
      engine.name,
    );
  }
});

test("test_a_run_ends_in_a_result_an_error_result_or_a_brain_error_by_what_the_program_printed", async () => {
  for (const engine of ENGINES) {
    const r = rig(engine, null);
    // log lines among the events (not JSON, JSON that is no object) are skipped
    r.prints(["starting...", "[1,2]", '"text"', "null", "", ...engine.answer("fine")]);
    const ok = await r.go({});
    assert.deepEqual([ok.text, ok.isError, ok.error], ["fine", false, null], engine.name);
    assert.ok(ok.sessionId.startsWith(engine.prefix), engine.name);
    // no trace given: still fine
    // a conversation with no result: the stderr tail is the error, whatever the exit code
    r.prints(engine.quiet);
    const quiet = await r.go({}, { exit: 3, stderr: "boom" });
    assert.ok(quiet.isError, engine.name);
    assert.equal(quiet.error, "boom", engine.name);
    // only the end of a long stderr is kept (800 characters), trimmed
    const long = await r.go({}, { stderr: `${"a".repeat(1000)}END  \n` });
    assert.equal(long.error?.length, 800, engine.name);
    assert.ok(long.error?.endsWith("END"), engine.name);
    // nothing said at all and an exit: the program never started
    r.prints([]);
    await assert.rejects(
      r.go({}, { exit: 2 }),
      (e) => e instanceof BrainError && /failed to start \(exit 2\)/.test(e.message),
      engine.name,
    );
    // a program that cannot be launched at all
    const gone = engine.make(r.dir, null, [path.join(r.dir, "no-such-program")]);
    await assert.rejects(
      gone.run(
        newBrainRequest({
          systemPrompt: "",
          instruction: "x",
          cwd: r.dir,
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
    const r = rig(engine, null);
    const out = { verdict: "ok", notes: ["a", "é Việt"] };
    r.prints(engine.answer(JSON.stringify(out)));
    const seen: TraceEvent[] = [];
    const ok = await r.go({ outputSchema: schema }, { trace: (e) => seen.push(e) });
    assert.deepEqual(ok.structured, out, engine.name);
    assert.equal(r.log().schemaText, JSON.stringify(schema), engine.name);
    assert.ok(
      r.log().schema && !existsSync(r.log().schema as string),
      `${engine.name}: tmp removed`,
    );
    // the answer is not traced as text, the result line shows the structure
    assert.deepEqual(
      seen.map((e) => e.kind),
      ["result"],
      engine.name,
    );
    assert.ok(seen[0].text.includes("verdict: ok"), engine.name);

    // not JSON: an error naming the engine, with the start of the text only
    const prose = "prose ".repeat(100);
    r.prints(engine.answer(prose));
    const bad = await r.go({ outputSchema: schema });
    assert.ok(bad.isError, engine.name);
    assert.ok(bad.error?.startsWith(`${engine.name} returned no JSON: prose prose`), engine.name);
    assert.ok((bad.error?.length ?? 0) < prose.length, engine.name);

    // no schema asked: the text is plain and nothing is parsed
    r.prints(engine.answer("{}"));
    const plain = await r.go({});
    assert.deepEqual([plain.structured, plain.text], [null, "{}"], engine.name);
  }
});

test("test_an_abort_before_or_during_a_run_rejects_with_an_abort_error_and_the_program_is_stopped", async () => {
  for (const engine of ENGINES) {
    const dir = tmpDir();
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
    // already aborted: never started
    await assert.rejects(
      brain.run(request, undefined, AbortSignal.abort()),
      (e) => isAbort(e),
      engine.name,
    );
    // aborted while the program is quiet
    const ac = new AbortController();
    const run = brain.run(request, undefined, ac.signal);
    setTimeout(() => ac.abort(), 300);
    await assert.rejects(run, (e) => isAbort(e), engine.name);
  }
});
