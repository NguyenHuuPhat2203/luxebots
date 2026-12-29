import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type {
  HookCallback,
  HookInput,
  McpSdkServerConfigWithInstance,
  Options,
  PostToolUseHookInput,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BrainError, costLine, FakeBrain } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/brains/claude.ts";
import { Budget, Crew } from "../src/brains/claude_hooks.ts";
import { sdkServer } from "../src/brains/claude_sdk.ts";
import { newRunTrace, traceMessage } from "../src/brains/claude_trace.ts";
import { MCP_PREFIX } from "../src/brains/claude_values.ts";
import type { BrainRequest, HarnessTool, Steer, TraceEvent } from "../src/core/domain.ts";
import {
  INSTRUCTION,
  newBrainRequest,
  newBrainResult,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
} from "../src/core/domain.ts";
import { isAbort, Queue } from "../src/std/aio.ts";
import { tmpDir, withEnv } from "./support/helpers.ts";

// The Python tests build claude_agent_sdk dataclasses (UserMessage, StreamEvent, ...). The TS
// SDK's messages are the raw wire shapes, so these helpers build those instead:
//   UserMessage(content=[...], tool_use_result=r)  -> {type:"user", message:{role,content}, tool_use_result}
//   ToolResultBlock(id, text, is_error=)           -> {type:"tool_result", tool_use_id, content, is_error}
//   StreamEvent(uuid, session_id, event)           -> {type:"stream_event", event, uuid, session_id}
//   AssistantMessage(content, model, message_id=)  -> {type:"assistant", message:{id, model, content}}
//   ResultMessage(...)                             -> {type:"result", ...} (same snake_case fields)
const asMessage = (m: unknown) => m as SDKMessage; // test fixtures are partial SDK messages

const toolResult = (id: string, content: unknown, isError = false) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...(isError ? { is_error: true } : {}),
});

const userMessage = (content: unknown, toolUseResult?: unknown) =>
  asMessage({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...(toolUseResult === undefined ? {} : { tool_use_result: toolUseResult }),
  });

const streamEvent = (event: unknown) =>
  asMessage({ type: "stream_event", event, parent_tool_use_id: null, uuid: "u", session_id: "s" });

const assistant = (content: unknown[], id: string, parent: string | null = null) =>
  asMessage({
    type: "assistant",
    message: { id, model: "m", role: "assistant", content },
    parent_tool_use_id: parent,
    uuid: `uuid-${id}`,
    session_id: "s",
  });

/** The API usage a result carries: every counter, as the SDK types it. */
const usageOf = (counted: Record<string, number> = {}) => ({
  input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  output_tokens: 0,
  ...counted,
});

const resultMessage = (extra: Record<string, unknown>) =>
  asMessage({
    type: "result",
    subtype: "success",
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    session_id: "s1",
    result: "ok",
    total_cost_usd: 0,
    usage: usageOf(),
    ...extra,
  });

function events(message: SDKMessage): TraceEvent[] {
  const out: TraceEvent[] = [];
  traceMessage(message, (e) => out.push(e));
  return out;
}

/** A PostToolUse event as the SDK hands it to a hook (`agent` set: a subagent's call). */
function postToolUse(tool_name: string, tool_input: unknown = {}, agent?: string) {
  const input: PostToolUseHookInput = {
    session_id: "s",
    transcript_path: "",
    cwd: "",
    hook_event_name: "PostToolUse",
    tool_name,
    tool_input,
    tool_response: null,
    tool_use_id: "u",
    ...(agent === undefined ? {} : { agent_id: agent }),
  };
  return input;
}
const signal = new AbortController().signal;
const send = (hook: HookCallback, input: HookInput) => hook(input, undefined, { signal });

/** What `query(...)` of the SDK would give: a fake that records its options and prompt. */
function fakeQuery(
  messages: (params: {
    prompt: string | AsyncIterable<SDKUserMessage>;
    options: Options;
  }) => AsyncGenerator<SDKMessage>,
  asked: Options[] = [],
): QueryFn {
  return (params) => {
    asked.push(params.options);
    return messages(params);
  };
}

test("test_a_run_is_budgeted_crewed_and_charged_for_itself_and_remembers_its_calls", async () => {
  {
    // the main agent is told once to wrap up past its request budget
    const b = new Budget(2);
    const said = (tool: string, agent?: string) => send(b.hook, postToolUse(tool, {}, agent));
    const call = (mid: string, parent: string | null = null) =>
      assistant([{ type: "text", text: "x" }], mid, parent);
    for (const m of [call("m1"), call("m1"), call("s1", "t1")]) b.count(m);
    assert.deepEqual(await said("Read"), {}); // 1 call so far
    b.count(call("m2"));
    assert.deepEqual(await said("Read", "a1"), {}); // a subagent's
    assert.deepEqual(await said("StructuredOutput"), {});
    const out = (await said("Read")) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const notice = out.hookSpecificOutput.additionalContext;
    assert.ok(notice.includes("Wrap up now"));
    assert.deepEqual(await said("Read"), {}); // once
  }

  {
    // a changed file sends the agent back once to spawn its missing crew
    const c = new Crew(["review", "test"]);
    const tool = (input: PostToolUseHookInput) => send(c.tool, input);
    const spawn = (name: string) => postToolUse("Agent", { subagent_type: name });
    await tool(postToolUse("Write", {}, "a1"));
    await tool(postToolUse("Write", { file_path: "C:\\r\\.venv\\.gitignore" }));
    assert.deepEqual(await c.stop(), {}); // nothing of its own changed (a venv's .gitignore is setup)
    await tool(spawn("review")); // before any change: does not count
    await tool(postToolUse(`${MCP_PREFIX}replace_string_in_file`));
    await tool(spawn("test"));
    const back = (await c.stop()) as { decision: string; reason: string };
    assert.ok(back.decision === "block" && back.reason.includes("spawn review."));
    assert.deepEqual(await c.stop(), {}); // once
    const done = new Crew(["review", "test"]);
    for (const input of [postToolUse("Edit"), spawn("review"), spawn("test")]) {
      await send(done.tool, input);
    }
    assert.deepEqual(await done.stop(), {});
  }

  {
    // a resumed session is charged and budgeted for this run only
    const totals = [0.04, 0.1][Symbol.iterator]();
    const asked: Options[] = [];
    const query = fakeQuery(async function* () {
      yield resultMessage({ total_cost_usd: totals.next().value });
    }, asked);
    const ledger = path.join(tmpDir(), "costs.json");
    const ask = newBrainRequest({
      system_prompt: "",
      instruction: "hi",
      cwd: tmpDir(),
      max_budget_usd: 2.0,
    });
    const first = await new ClaudeBrain({ ledger, query }).run(ask);
    const rows: TraceEvent[] = [];
    const restarted = new ClaudeBrain({ ledger, query });
    const second = await restarted.run({ ...ask, session_id: "s1" }, (e) => rows.push(e));
    const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    assert.ok(first.cost_usd === 0.04 && close(second.cost_usd, 0.06));
    const last = rows.at(-1);
    assert.ok(last?.kind === "result" && close(last.input?.cost_usd as number, 0.06));
    assert.ok(close(asked[1]?.maxBudgetUsd as number, 2.04));
  }

  {
    // a run remembers its calls so a result knows its tool and how long it ran
    const query = fakeQuery(async function* () {
      yield assistant(
        [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }],
        "m1",
      );
      // (real elapsed time is not asserted: only that the run remembered the call)
      const out = Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join("\n");
      yield userMessage([toolResult("b1", out)], { stdout: out, stderr: "", interrupted: false });
      yield resultMessage({});
    });
    const rows: TraceEvent[] = [];
    const ask = newBrainRequest({ system_prompt: "", instruction: "hi", cwd: tmpDir() });
    await new ClaudeBrain({ query }).run(ask, (e) => rows.push(e));
    const done = rows.find((e) => e.kind === "tool_result");
    assert.equal(done?.call, "b1");
    assert.equal(done?.tool, "Bash"); // a result names its tool, so a reader that missed the tool_use can still say it
    const got = (done?.input ?? {}) as Record<string, unknown>;
    assert.equal(typeof got.duration_ms, "number");
    assert.ok(done?.text.endsWith("row 60") && got.clip === "tail"); // Bash: its end
  }
});

/** An assistant frame; `list`: the uuids it says were consumed (absent: the SDK stamps none); `parent`: from a subagent. */
const frame = (id: string, opts: { list?: string[]; parent?: string } = {}) =>
  asMessage({
    type: "assistant",
    message: { id, model: "m", role: "assistant", content: [] },
    parent_tool_use_id: opts.parent ?? null,
    uuid: `uuid-${id}`,
    session_id: "s",
    ...(opts.list === undefined ? {} : { user_message_uuids: opts.list }),
  });

/** A run whose stream yields the instruction and `n` follow-ups, then plays `frames(instruction uuid, follow-up uuids)`; returns what was delivered, when. */
async function delivering(
  steers: Steer[],
  frames: (uuids: string[]) => Iterable<SDKMessage>,
): Promise<{
  delivered: string[];
  sent: SDKUserMessage[];
  at: string[][];
  all: (string | typeof INSTRUCTION)[];
}> {
  const all: (string | typeof INSTRUCTION)[] = []; // everything `on_delivered` heard, the instruction's marker too
  const at: string[][] = []; // what had been delivered when each frame was handed over
  const sent: SDKUserMessage[] = [];
  const query = fakeQuery(async function* ({ prompt }) {
    assert.ok(typeof prompt !== "string");
    const stream = prompt[Symbol.asyncIterator]();
    for (let n = 0; n <= steers.length; n++) {
      sent.push((await stream.next()).value as SDKUserMessage);
    }
    const said = () => all.filter((id) => typeof id === "string");
    for (const m of frames(sent.map((s) => s.uuid ?? ""))) {
      at.push(said());
      yield m;
    }
    at.push(said());
    yield resultMessage({ total_cost_usd: 0.01, result: "done" });
  });
  const heard = new Queue<Steer>();
  for (const s of steers) heard.put(s);
  await new ClaudeBrain({ query }).run(
    newBrainRequest({
      system_prompt: "",
      instruction: "fix the login",
      cwd: tmpDir(),
      steers: (signal) => heard.get(signal),
      on_delivered: (id) => void all.push(id),
    }),
  );
  const delivered = all.filter((id) => typeof id === "string");
  return { delivered, sent, at, all };
}

test("test_a_follow_up_streams_in_after_the_instruction_and_is_delivered_at_the_message_that_reads_it", async () => {
  {
    // follow ups stream in after the instruction until the runs result
    const sent: SDKUserMessage[] = [];
    const query = fakeQuery(async function* ({ prompt }) {
      assert.ok(typeof prompt !== "string");
      const stream = prompt[Symbol.asyncIterator]();
      sent.push((await stream.next()).value as SDKUserMessage); // the instruction
      sent.push((await stream.next()).value as SDKUserMessage); // typed while it worked
      yield resultMessage({ total_cost_usd: 0.01, result: "done" });
      for (let r = await stream.next(); !r.done; r = await stream.next()) sent.push(r.value); // ends: nothing more was typed
    });
    const heard = new Queue<Steer>();
    heard.put({ id: "a", text: "use the new endpoint", images: [] });
    const ask = newBrainRequest({
      system_prompt: "",
      instruction: "fix the login",
      cwd: tmpDir(),
      steers: (signal) => heard.get(signal),
    });
    const result = await new ClaudeBrain({ query }).run(ask);
    heard.put({ id: "b", text: "rename it", images: [] }); // after the run: the next turn's
    assert.equal(result.text, "done");
    assert.deepEqual(
      sent.map((m) => m.message.content),
      [[{ type: "text", text: "fix the login" }], "use the new endpoint"],
    );
    assert.equal(heard.size, 1);
  }

  {
    // a follow up is delivered when an assistant message lists its uuid
    const png = { media_type: "image/png" as const, data: "AAAA" };
    const { delivered, sent, at } = await delivering(
      [{ id: "note-1", text: "use the new endpoint", images: [png] }],
      ([instruction, steer]) => [
        frame("m1", { list: [instruction ?? ""] }), // the turn's first frame: the instruction only
        frame("s1", { parent: "toolu_1" }), // a subagent's, no list: says nothing of the main agent
        frame("m2", { list: [steer ?? "", "some other message"] }), // read it, and one we never sent
        frame("m3", { list: [steer ?? ""] }), // later frames list it again: told once
      ],
    );
    assert.equal(typeof sent[0]?.uuid, "string"); // the instruction has one too, so the frames carry the list
    assert.equal(typeof sent[1]?.uuid, "string");
    assert.deepEqual(sent[1]?.message.content, [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "use the new endpoint" },
    ]); // its images go with it
    assert.deepEqual(at.slice(0, 4), [[], [], [], ["note-1"]]); // not before m2 lists it
    assert.deepEqual(delivered, ["note-1"]); // the sender's id, not the uuid, once
  }

  {
    // a follow up is delivered at the first main agent message after the one being written when the sdk stamps no list
    const { delivered, at, all } = await delivering(
      [
        { id: "a", text: "first", images: [] },
        { id: "b", text: "second", images: [] },
      ],
      () => [
        frame("s1", { parent: "toolu_1" }), // a subagent's frame is no sign the main agent read it
        frame("m1"), // written while they were yielded: the model has not seen them yet
        frame("m2"), // the next request: Claude Code folded them in before it
      ],
    );
    assert.deepEqual(at.slice(0, 4), [[], [], [], ["a", "b"]]); // at m2, in the order they were sent
    assert.deepEqual(delivered, ["a", "b"]); // once each
    assert.deepEqual(all, [INSTRUCTION, "a", "b"]); // the instruction was read at the first main frame
  }

  {
    // a later frame of the message being written when a follow up was yielded does not report it
    const delivered: string[] = [];
    const at: string[][] = [];
    const query = fakeQuery(async function* ({ prompt }) {
      assert.ok(typeof prompt !== "string");
      const stream = prompt[Symbol.asyncIterator]();
      await stream.next(); // the instruction
      yield frame("m1"); // the model is writing message m1
      await stream.next(); // the human typed meanwhile: yielded now
      yield frame("m1"); // the next block of the same message: the model has not seen it
      at.push([...delivered]);
      yield frame("m2"); // the next request: it has
      at.push([...delivered]);
      yield resultMessage({ total_cost_usd: 0.01, result: "done" });
    });
    const heard = new Queue<Steer>();
    heard.put({ id: "mid", text: "change course", images: [] });
    await new ClaudeBrain({ query }).run(
      newBrainRequest({
        system_prompt: "",
        instruction: "fix the login",
        cwd: tmpDir(),
        steers: (signal) => heard.get(signal),
        on_delivered: (id) => void (id !== INSTRUCTION && delivered.push(id)),
      }),
    );
    assert.deepEqual(at, [[], ["mid"]]);
  }
});

// --- TS-only seams: the SDK's shapes, the in-process MCP server, abort, env ---------------

test("test_tool_results_and_text_deltas_become_the_trace_lines_the_ui_reads", () => {
  {
    // edit result becomes unified diff
    const msg = userMessage([toolResult("t1", "The file a.py has been updated")], {
      filePath: "a.py",
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 2,
          lines: [" x = 1", "-y = 2", "+y = 3"],
        },
      ],
    });
    const [ev, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.equal(ev?.kind, "diff");
    assert.equal(ev?.text, "--- a.py\n+++ a.py\n@@ -1,2 +1,2 @@\n x = 1\n-y = 2\n+y = 3");
  }

  {
    // fresh write shows whole file as added
    const msg = userMessage([toolResult("t2", "File created")], {
      type: "create",
      filePath: "b.py",
      content: "z = 9\nw = 0\n",
      structuredPatch: [],
      originalFile: null,
    });
    const [ev, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(ev?.kind === "diff" && ev.text.endsWith("@@ -0,0 +1,2 @@\n+z = 9\n+w = 0"));
  }

  {
    // plain tool result stays tool result
    const msg = userMessage([toolResult("t3", "1\tdef add(a, b):")], { type: "text" });
    const [ev, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(ev?.kind === "tool_result" && ev.text.startsWith("1\tdef add"));
  }

  {
    // text delta streams as delta event
    const delta = { type: "text_delta", text: "Hel" };
    const [out, ...rest] = events(streamEvent({ type: "content_block_delta", index: 0, delta }));
    assert.equal(rest.length, 0);
    assert.ok(out?.kind === "delta" && out.text === "Hel");
    assert.deepEqual(events(streamEvent({ type: "message_stop" })), []);
  }

  {
    // tool json and background agents are flagged not read from text
    const piece = { type: "input_json_delta", partial_json: '{"file' };
    const [j] = events(streamEvent({ type: "content_block_delta", index: 1, delta: piece }));
    assert.deepEqual([j?.kind, j?.text, j?.input], ["delta", '{"file', { json: true }]);

    const launched = userMessage([toolResult("a1", "launched, any wording")], {
      isAsync: true,
      status: "async_launched",
      agentId: "x",
    });
    const [r] = events(launched);
    assert.deepEqual([r?.kind, r?.input], ["tool_result", { async: true }]);

    const run = newRunTrace();
    const out: TraceEvent[] = [];
    const so = assistant(
      [{ type: "tool_use", id: "so1", name: "StructuredOutput", input: {} }],
      "m",
    );
    traceMessage(so, (e) => out.push(e), 0, 0, run);
    traceMessage(userMessage([toolResult("so1", "any ack")]), (e) => out.push(e), 0, 0, run);
    assert.deepEqual(out, []);
  }

  {
    // a failed tool is flagged on its result
    const msg = userMessage([toolResult("t4", "Exit code 1", true)]);
    const [ev, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(ev?.kind === "tool_result");
    assert.deepEqual(ev.input, { is_error: true });
  }

  {
    // rate limit and task messages keep the traces snake case field names
    const rate = asMessage({
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed_warning",
        rateLimitType: "five_hour",
        utilization: 0.8,
        resetsAt: 123,
      },
      uuid: "u",
      session_id: "s",
    });
    const [r] = events(rate);
    assert.equal(r?.kind, "rate_limit");
    assert.equal(r?.text, "allowed_warning (five_hour)");
    assert.deepEqual(r?.input, {
      status: "allowed_warning",
      type: "five_hour",
      utilization: 0.8,
      resets_at: 123,
    });

    const task = asMessage({
      type: "system",
      subtype: "task_progress",
      task_id: "k",
      tool_use_id: "call1",
      description: "reviewing",
      summary: "the SDK's own progress summary", // Python's progress message has none
      usage: { total_tokens: 5, tool_uses: 2, duration_ms: 90 },
      last_tool_name: "Read",
      uuid: "u",
      session_id: "s",
    });
    const [t] = events(task);
    assert.equal(t?.kind, "task");
    assert.equal(t?.text, "the SDK's own progress summary"); // over the description
    assert.equal(t?.call, "call1");
    assert.deepEqual(t?.input, {
      status: "running",
      task_id: "k", // what a stop names the subagent by
      last_tool: "Read",
      total_tokens: 5,
      tool_uses: 2,
      duration_ms: 90,
    });

    // Only the notification's summary replaces the description.
    const [done] = events(
      asMessage({
        type: "system",
        subtype: "task_notification",
        task_id: "k",
        tool_use_id: "call1",
        status: "completed",
        summary: "all reviewed",
        description: "reviewing",
        uuid: "u",
        session_id: "s",
      }),
    );
    assert.equal(done?.text, "all reviewed");
  }

  {
    // a tool call and a result line read like the python ones
    const [use] = events(
      assistant(
        [{ type: "tool_use", id: "c1", name: `${MCP_PREFIX}recall`, input: { query: "login" } }],
        "m1",
      ),
    );
    assert.deepEqual(
      [use?.kind, use?.text, use?.tool, use?.call],
      ["tool_use", "login", "recall", "c1"],
    );
    const [agent] = events(
      assistant(
        [
          {
            type: "tool_use",
            id: "c2",
            name: "Agent",
            input: { subagent_type: "review", description: "look" },
          },
        ],
        "m2",
      ),
    );
    assert.equal(agent?.text, "review: look");
    const [odd] = events(
      assistant(
        [{ type: "tool_use", id: "c3", name: "X", input: { a: "it's", b: [1, true, null] } }],
        "m3",
      ),
    );
    assert.equal(odd?.text, `{'a': "it's", 'b': [1, True, None]}`); // str(dict), like Python
    const [done] = events(
      resultMessage({
        total_cost_usd: 0.04,
        usage: usageOf({ input_tokens: 1200, output_tokens: 300 }),
      }),
    );
    assert.equal(done?.text, "$0.040  1.5k tok  0s");
    assert.equal(
      costLine({ cost_usd: 0.0625, tokens: 250, duration_ms: 3999 }),
      "$0.062  0.2k tok  3s",
    );
  }
});

test("test_the_run_options_and_the_in_process_tools_carry_the_request_to_the_sdk", async () => {
  {
    // the run options carry the request to the sdk
    const cwd = tmpDir();
    mkdirSync(path.join(cwd, ".claude", "skills", "deploy"), { recursive: true });
    writeFileSync(path.join(cwd, ".claude", "skills", "deploy", "SKILL.md"), "x");
    mkdirSync(path.join(cwd, ".claude", "skills", "empty"), { recursive: true });
    const asked: Options[] = [];
    const query = fakeQuery(async function* () {
      yield resultMessage({ total_cost_usd: 0 });
    }, asked);
    const fn = newHarnessTool({
      name: "recall",
      description: "d",
      schema: { type: "object", properties: {} },
      handler: async () => "ok",
    });
    const ask: BrainRequest = newBrainRequest({
      system_prompt: "be brief",
      instruction: "go",
      cwd,
      tools: ["Read"],
      functions: [fn],
      subagents: [
        newSubagent({ name: "review", description: "d", prompt: "p", tools: ["Read", "recall"] }),
      ],
      max_calls: 30,
      sandbox: newSandboxPolicy({ allowed_domains: ["example.com"] }),
      before_write: () => null,
    });
    await withEnv({ CLAUDECODE: "1", LUXE_PROBE: "p" }, async () => {
      const brain = new ClaudeBrain({
        sandbox: true,
        disk: false,
        env: () => ({ ANTHROPIC_API_KEY: "" }),
        query,
      });
      await brain.run(ask);
      await brain.run(
        {
          ...ask,
          claude_code: false,
          tools: [],
          functions: [],
          subagents: [],
          max_calls: 1,
          output_schema: { type: "object" },
        },
        () => {},
      );
    });
    const [o, plain] = asked as [Options, Options];
    assert.equal(o.env?.CLAUDECODE, undefined);
    assert.equal(o.env?.LUXE_PROBE, "p");
    assert.equal(o.env?.ANTHROPIC_API_KEY, ""); // a blank credential survives the merge
    assert.equal(o.env?.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, "1");
    assert.deepEqual(o.systemPrompt, { type: "preset", preset: "claude_code", append: "be brief" });
    assert.deepEqual(o.tools, ["Read", "Skill"]);
    assert.deepEqual(o.skills, ["deploy"]);
    assert.deepEqual(o.allowedTools, ["Read", "mcp__luxebots__recall"]);
    assert.deepEqual(o.agents?.review?.tools, ["Read", "mcp__luxebots__recall"]);
    assert.equal(o.mcpServers?.luxebots?.type, "sdk");
    assert.equal(o.maxTurns, 45);
    assert.deepEqual(Object.keys(o.hooks ?? {}).sort(), ["PostToolUse", "PreToolUse", "Stop"]);
    assert.equal(o.hooks?.Stop?.[0]?.timeout, 3600);
    assert.equal(o.includePartialMessages, false);
    assert.deepEqual(o.settingSources, ["project"]);
    assert.equal(typeof o.settings === "object" && o.settings.disableClaudeAiConnectors, true);
    assert.ok(o.disallowedTools?.includes("Bash") && o.disallowedTools.includes("Write"));
    assert.ok(o.disallowedTools?.includes("WebFetch") && !o.disallowedTools.includes("WebSearch")); // a page is fetched from the server
    assert.deepEqual(o.sandbox?.network?.allowedDomains, ["example.com"]);
    assert.equal(o.sandbox?.failIfUnavailable, true);
    assert.equal(o.permissionMode, "acceptEdits");
    assert.ok(o.abortController instanceof AbortController);
    assert.equal(plain.systemPrompt, "be brief");
    assert.equal(plain.maxTurns, 3); // one look that answers in a shape has room to hand it over
    assert.deepEqual(plain.settingSources, []);
    assert.equal(plain.hooks, undefined);
    // the login's claude.ai connectors stay off, and a run that is not Claude Code's keeps no notes
    assert.deepEqual(plain.settings, {
      disableClaudeAiConnectors: true,
      showThinkingSummaries: true,
      autoMemoryEnabled: false,
    });
    assert.equal(plain.includePartialMessages, true);
    assert.deepEqual(plain.mcpServers, {});
  }

  {
    // the in process mcp server lists json schema as is and runs the handler
    const schema = {
      type: "object",
      properties: { n: { type: "integer", maximum: 3 }, mode: { enum: ["a", "b"] } },
      required: ["n"],
    };
    const calls: unknown[] = [];
    const server = sdkServer([
      newHarnessTool({
        name: "add",
        description: "adds",
        schema,
        read_only: true,
        handler: async (args) => {
          calls.push(args);
          return `got ${args.n}`;
        },
      }),
      newHarnessTool({
        name: "boom",
        description: "fails",
        schema: { type: "object", properties: {} },
        handler: async () => {
          throw new Error("nope");
        },
      }),
    ]);
    assert.equal(server.type, "sdk");
    assert.equal(server.name, "luxebots");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.instance.connect(b), client.connect(a)]);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools[0]?.inputSchema, schema);
    assert.deepEqual(listed.tools[0]?.annotations, { readOnlyHint: true });
    assert.equal(listed.tools[1]?.annotations, undefined);
    const ok = await client.callTool({ name: "add", arguments: { n: 2 } });
    assert.deepEqual(ok.content, [{ type: "text", text: "got 2" }]);
    assert.deepEqual(calls, [{ n: 2 }]);
    const bad = await client.callTool({ name: "add", arguments: { n: 9 } });
    assert.equal(bad.isError, true);
    assert.equal(calls.length, 1); // the handler never saw the invalid arguments
    const boom = await client.callTool({ name: "boom", arguments: {} });
    assert.deepEqual([boom.isError, boom.content], [true, [{ type: "text", text: "nope" }]]);
    await assert.rejects(client.callTool({ name: "missing", arguments: {} }), /not found/);
    await client.close();
  }

  {
    // an editor tool that writes hands its file to before write before the editor gets the call
    const asked: Options[] = [];
    const query = fakeQuery(async function* () {
      yield resultMessage({ total_cost_usd: 0 });
    }, asked);
    const order: string[] = [];
    const tool = (name: string, writes: HarnessTool["writes"]) =>
      newHarnessTool({
        name,
        description: "d",
        schema: { type: "object", properties: {} },
        writes,
        handler: async (args) => {
          order.push(`${name} ${JSON.stringify(args)}`);
          return "ok";
        },
      });
    const named = (args: Record<string, unknown>) =>
      typeof args.filePath === "string" ? args.filePath : null;
    await new ClaudeBrain({ disk: false, query }).run(
      newBrainRequest({
        system_prompt: "s",
        instruction: "go",
        cwd: tmpDir(),
        functions: [tool("create_file", named), tool("read_file", null)],
        before_write: (file) => {
          order.push(`kept ${file}`);
          return null;
        },
      }),
    );
    const server = asked[0]?.mcpServers?.luxebots as McpSdkServerConfigWithInstance;
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.instance.connect(b), client.connect(a)]);
    await client.callTool({ name: "create_file", arguments: { filePath: "D:/repo/a.ts" } });
    await client.callTool({ name: "read_file", arguments: { filePath: "D:/repo/b.ts" } });
    await client.callTool({ name: "create_file", arguments: {} }); // names no file: nothing to keep
    assert.deepEqual(order, [
      "kept D:/repo/a.ts",
      'create_file {"filePath":"D:/repo/a.ts"}',
      'read_file {"filePath":"D:/repo/b.ts"}',
      "create_file {}",
    ]);
    await client.close();
  }

  {
    // an editor write that before write refuses comes back as the calls error and never reaches the editor
    const ran: string[] = [];
    const server = sdkServer(
      [
        newHarnessTool({
          name: "create_file",
          description: "d",
          schema: { type: "object", properties: {} },
          writes: (args) => String(args.filePath),
          handler: async (args) => {
            ran.push(String(args.filePath));
            return "ok";
          },
        }),
      ],
      (file) => (file.endsWith("held.ts") ? "held.ts is held by chat web:2" : null),
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.instance.connect(b), client.connect(a)]);
    const refused = await client.callTool({
      name: "create_file",
      arguments: { filePath: "held.ts" },
    });
    assert.deepEqual(
      [refused.isError, refused.content],
      [true, [{ type: "text", text: "held.ts is held by chat web:2" }]],
    );
    await client.callTool({ name: "create_file", arguments: { filePath: "free.ts" } });
    assert.deepEqual(ran, ["free.ts"]);
    await client.close();
  }
});

test("test_a_run_that_is_aborted_or_has_no_result_ends_in_the_error_that_says_so", async () => {
  {
    // an abort signal stops the sdk query and the run rejects with an abort error
    for (const how of ["throws", "ends"]) {
      let closed = false;
      const started = Promise.withResolvers<void>();
      const query: QueryFn = ({ options }) => {
        const signal = options.abortController?.signal as AbortSignal;
        // biome-ignore lint/correctness/useYield: a stream that ends or throws without a message
        const gen = (async function* (): AsyncGenerator<SDKMessage> {
          started.resolve();
          await once(signal, "abort");
          if (how === "throws") throw new Error("Claude Code process aborted by user");
        })();
        return Object.assign(gen, {
          close() {
            closed = true;
          },
        });
      };
      const stop = new AbortController();
      const run = new ClaudeBrain({ query }).run(
        newBrainRequest({ system_prompt: "", instruction: "x", cwd: tmpDir() }),
        undefined,
        stop.signal,
      );
      await started.promise;
      stop.abort();
      await assert.rejects(run, (e) => isAbort(e));
      assert.ok(closed);
    }
    const gone = AbortSignal.abort();
    await assert.rejects(
      new ClaudeBrain({ query: async function* () {} as unknown as QueryFn }).run(
        newBrainRequest({ system_prompt: "", instruction: "x", cwd: tmpDir() }),
        undefined,
        gone,
      ),
      (e) => isAbort(e),
    );
  }

  {
    // a run with no result is a brain error and fake brain runs dry
    const query = fakeQuery(async function* () {});
    await assert.rejects(
      new ClaudeBrain({ query }).run(
        newBrainRequest({ system_prompt: "", instruction: "x", cwd: tmpDir() }),
      ),
      new BrainError("claude exited without a ResultMessage"),
    );
    const fake = new FakeBrain(newBrainResult({ session_id: "s", text: "hi" }));
    const rows: TraceEvent[] = [];
    const ask = newBrainRequest({ system_prompt: "", instruction: "x", cwd: "." });
    assert.equal((await fake.run(ask, (e) => rows.push(e))).text, "hi");
    assert.deepEqual(
      rows.map((r) => [r.kind, r.text]),
      [["result", "hi"]],
    );
    assert.deepEqual(fake.requests, [ask]);
    await assert.rejects(fake.run(ask), new BrainError("FakeBrain: no scripted result left"));
  }
});
