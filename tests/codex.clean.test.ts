import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BrainError, FakeBrain, Unsupported } from "../src/brain.ts";
import { CodexBrain, WithCodex } from "../src/codex.ts";
import {
  asEffort,
  type BrainRequest,
  newBrainRequest,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
} from "../src/domain.ts";
import { tmpDir, withEnv } from "./helpers.ts";

/** A fake `codex` that logs argv and the prompt, then reports one finished turn. */
const FAKE = `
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
  writeFileSync(script, FAKE, "utf8");
  const request = newBrainRequest({
    system_prompt: "SYS",
    instruction: "INS",
    cwd: dir,
    model: "codex",
    tools: ["Read"],
    claude_code: false,
    ...kw,
  });
  await withEnv({ FAKE_LOG: logFile }, () =>
    new CodexBrain([process.execPath, script]).run(request),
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
    max_turns: 12,
    max_budget_usd: 1,
    sandbox: newSandboxPolicy({ allowed_domains: ["example.com"] }),
    cache_ttl: "1h",
    follow_ups: async () => ({ id: "m", text: "more", images: [] }),
    before_write: () => undefined,
    before_stop: async () => null,
  });
  assert.equal(
    stdin.match(NOTE)?.[1],
    "tools recall; subagents review; after_edits; max_turns; max_budget_usd; sandbox; " +
      "cache_ttl; follow_ups; before_write; before_stop",
  );
});

test("test_a_request_that_asks_before_tools_run_names_approval_in_the_unavailable_note", async () => {
  const asks = async () => null;
  const yolo = await sent({ can_use_tool: asks }); // yolo asks nothing: no note
  assert.equal(yolo.stdin, "SYS\n\nINS");
  const { stdin } = await sent({ approval: "write", can_use_tool: asks });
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
    new CodexBrain([""]).run(request),
    new CodexBrain([process.execPath]).run({ ...request, tools: ["Edit"] }),
    new WithCodex(new FakeBrain(), null).run({ ...request, model: "codex" }),
  ];
  for (const attempt of attempts) {
    await assert.rejects(attempt, (e) => e instanceof Unsupported && !(e instanceof BrainError));
  }
});
