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
import { ClaudeBrain, type QueryFunction } from "../src/brains/claude.ts";
import { Budget, Crew } from "../src/brains/claude_hooks.ts";
import { sdkServer } from "../src/brains/claude_sdk.ts";
import { RunTrace, traceMessage } from "../src/brains/claude_trace.ts";
import { MCP_PREFIX } from "../src/brains/claude_values.ts";
import type { BrainRequest, HarnessTool, Steer, TraceEvent } from "../src/core/domain.ts";
import {
  INSTRUCTION_READ,
  newBrainRequest,
  newBrainResult,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
} from "../src/core/domain.ts";
import { isAbort, Queue } from "../src/std/aio.ts";
import { temporaryFolder, withEnv } from "./support/helpers.ts";

async function scenario(label: string, steps: () => unknown): Promise<void> {
  try {
    await steps();
  } catch (error) {
    throw new Error(`scenario failed: ${label}`, { cause: error });
  }
}

const asMessage = (message: unknown): SDKMessage => message as SDKMessage;

const toolResult = (id: string, content: unknown, isError: boolean = false): object => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...(isError ? { is_error: true } : {}),
});

const userMessage = (content: unknown, toolUseResult?: unknown): SDKMessage =>
  asMessage({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...(toolUseResult === undefined ? {} : { tool_use_result: toolUseResult }),
  });

const streamEvent = (event: unknown): SDKMessage =>
  asMessage({ type: "stream_event", event, parent_tool_use_id: null, uuid: "u", session_id: "s" });

const assistant = (content: unknown[], id: string, parent: string | null = null): SDKMessage =>
  asMessage({
    type: "assistant",
    message: { id, model: "m", role: "assistant", content },
    parent_tool_use_id: parent,
    uuid: `uuid-${id}`,
    session_id: "s",
  });

const usageOf = (counted: Record<string, number> = {}): Record<string, unknown> => ({
  input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  output_tokens: 0,
  ...counted,
});

const resultMessage = (extra: Record<string, unknown>): SDKMessage =>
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

function postToolUse(
  tool_name: string,
  tool_input: unknown = {},
  agent?: string,
): PostToolUseHookInput {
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
const signal: AbortSignal = new AbortController().signal;
const send = (hook: HookCallback, input: HookInput): ReturnType<HookCallback> =>
  hook(input, undefined, { signal });

function fakeQuery(
  messages: (params: {
    prompt: string | AsyncIterable<SDKUserMessage>;
    options: Options;
  }) => AsyncGenerator<SDKMessage>,
  asked: Options[] = [],
): QueryFunction {
  return (params: Parameters<QueryFunction>[0]): ReturnType<QueryFunction> => {
    asked.push(params.options);
    return messages(params);
  };
}

test("test_a_run_is_budgeted_crewed_and_charged_for_itself_and_remembers_its_calls", async () => {
  await scenario("the main agent is told once to wrap up past its request budget", async () => {
    const budget = new Budget(2);
    const said = (tool: string, agent?: string): ReturnType<HookCallback> =>
      send(budget.hook, postToolUse(tool, {}, agent));
    const call = (mid: string, parent: string | null = null): SDKMessage =>
      assistant([{ type: "text", text: "x" }], mid, parent);
    for (const message of [call("m1"), call("m1"), call("s1", "t1")]) budget.count(message);
    assert.deepEqual(await said("Read"), {});
    budget.count(call("m2"));
    assert.deepEqual(await said("Read", "a1"), {});
    assert.deepEqual(await said("StructuredOutput"), {});
    const out = (await said("Read")) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const notice = out.hookSpecificOutput.additionalContext;
    assert.ok(notice.includes("Wrap up now"));
    assert.deepEqual(await said("Read"), {});
  });

  await scenario("a changed file sends the agent back once to spawn its missing crew", async () => {
    const crew = new Crew(["review", "test"]);
    const tool = (input: PostToolUseHookInput): ReturnType<HookCallback> =>
      send(crew.toolHook, input);
    const spawn = (name: string): PostToolUseHookInput =>
      postToolUse("Agent", { subagent_type: name });
    await tool(postToolUse("Write", {}, "a1"));
    await tool(postToolUse("Write", { file_path: "C:\\r\\.venv\\.gitignore" }));
    assert.deepEqual(await crew.stopReminder(), {});
    await tool(spawn("review"));
    await tool(postToolUse(`${MCP_PREFIX}replace_string_in_file`));
    await tool(spawn("test"));
    const back = (await crew.stopReminder()) as { decision: string; reason: string };
    assert.ok(back.decision === "block" && back.reason.includes("spawn review."));
    assert.deepEqual(await crew.stopReminder(), {});
    const done = new Crew(["review", "test"]);
    for (const input of [postToolUse("Edit"), spawn("review"), spawn("test")]) {
      await send(done.toolHook, input);
    }
    assert.deepEqual(await done.stopReminder(), {});
  });

  await scenario("a resumed session is charged and budgeted for this run only", async () => {
    const totals = [0.04, 0.1][Symbol.iterator]();
    const asked: Options[] = [];
    const query = fakeQuery(async function* () {
      yield resultMessage({ total_cost_usd: totals.next().value });
    }, asked);
    const ledger = path.join(temporaryFolder(), "costs.json");
    const ask = newBrainRequest({
      systemPrompt: "",
      instruction: "hi",
      cwd: temporaryFolder(),
      maxBudgetUsd: 2.0,
    });
    const first = await new ClaudeBrain({ ledger, query }).run(ask);
    const rows: TraceEvent[] = [];
    const restarted = new ClaudeBrain({ ledger, query });
    const second = await restarted.run(
      { ...ask, session: { ...ask.session, sessionId: "s1" } },
      (e) => rows.push(e),
    );
    const close = (actual: number, expected: number): boolean => Math.abs(actual - expected) < 1e-9;
    assert.ok(first.costUsd === 0.04 && close(second.costUsd, 0.06));
    const last = rows.at(-1);
    assert.ok(last?.kind === "result" && close(last.input?.costUsd as number, 0.06));
    assert.ok(close(asked[1]?.maxBudgetUsd as number, 2.04));
  });

  await scenario(
    "a run remembers its calls so a result knows its tool and how long it ran",
    async () => {
      const query = fakeQuery(async function* () {
        yield assistant(
          [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }],
          "m1",
        );
        const out = Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join("\n");
        yield userMessage([toolResult("b1", out)], { stdout: out, stderr: "", interrupted: false });
        yield resultMessage({});
      });
      const rows: TraceEvent[] = [];
      const ask = newBrainRequest({ systemPrompt: "", instruction: "hi", cwd: temporaryFolder() });
      await new ClaudeBrain({ query }).run(ask, (e) => rows.push(e));
      const done = rows.find((e) => e.kind === "tool_result");
      assert.equal(done?.call, "b1");
      assert.equal(done?.tool, "Bash");
      const got = (done?.input ?? {}) as Record<string, unknown>;
      assert.equal(typeof got.durationMs, "number");
      assert.ok(done?.text.endsWith("row 60") && got.clip === "tail");
    },
  );
});

const frame = (id: string, opts: { list?: string[]; parent?: string } = {}): SDKMessage =>
  asMessage({
    type: "assistant",
    message: { id, model: "m", role: "assistant", content: [] },
    parent_tool_use_id: opts.parent ?? null,
    uuid: `uuid-${id}`,
    session_id: "s",
    ...(opts.list === undefined ? {} : { user_message_uuids: opts.list }),
  });

async function delivering(
  steers: Steer[],
  frames: (uuids: string[]) => Iterable<SDKMessage>,
): Promise<{
  delivered: string[];
  sent: SDKUserMessage[];
  deliveredAt: string[][];
  all: (string | typeof INSTRUCTION_READ)[];
}> {
  const all: (string | typeof INSTRUCTION_READ)[] = [];
  const deliveredAt: string[][] = [];
  const sent: SDKUserMessage[] = [];
  const query = fakeQuery(async function* ({ prompt }) {
    assert.ok(typeof prompt !== "string");
    const stream = prompt[Symbol.asyncIterator]();
    for (let index = 0; index <= steers.length; index++) {
      sent.push((await stream.next()).value as SDKUserMessage);
    }
    const said = (): string[] => all.filter((id) => typeof id === "string");
    for (const message of frames(sent.map((sentMessage) => sentMessage.uuid ?? ""))) {
      deliveredAt.push(said());
      yield message;
    }
    deliveredAt.push(said());
    yield resultMessage({ total_cost_usd: 0.01, result: "done" });
  });
  const heard = new Queue<Steer>();
  for (const sentMessage of steers) heard.put(sentMessage);
  await new ClaudeBrain({ query }).run(
    newBrainRequest({
      systemPrompt: "",
      instruction: "fix the login",
      cwd: temporaryFolder(),
      steers: (signal?: AbortSignal): Promise<Steer> => heard.get(signal),
      onDelivered: (id: string | typeof INSTRUCTION_READ): void => void all.push(id),
    }),
  );
  const delivered = all.filter((id) => typeof id === "string");
  return { delivered, sent, deliveredAt, all };
}

test("test_a_follow_up_streams_in_after_the_instruction_and_is_delivered_at_the_message_that_reads_it", async () => {
  await scenario("follow ups stream in after the instruction until the runs result", async () => {
    const sent: SDKUserMessage[] = [];
    const query = fakeQuery(async function* ({ prompt }) {
      assert.ok(typeof prompt !== "string");
      const stream = prompt[Symbol.asyncIterator]();
      sent.push((await stream.next()).value as SDKUserMessage);
      sent.push((await stream.next()).value as SDKUserMessage);
      yield resultMessage({ total_cost_usd: 0.01, result: "done" });
      for (let reply = await stream.next(); !reply.done; reply = await stream.next())
        sent.push(reply.value);
    });
    const heard = new Queue<Steer>();
    heard.put({ id: "a", text: "use the new endpoint", images: [] });
    const ask = newBrainRequest({
      systemPrompt: "",
      instruction: "fix the login",
      cwd: temporaryFolder(),
      steers: (signal?: AbortSignal): Promise<Steer> => heard.get(signal),
    });
    const result = await new ClaudeBrain({ query }).run(ask);
    heard.put({ id: "b", text: "rename it", images: [] });
    assert.equal(result.text, "done");
    assert.deepEqual(
      sent.map((message) => message.message.content),
      [[{ type: "text", text: "fix the login" }], "use the new endpoint"],
    );
    assert.equal(heard.size, 1);
  });

  await scenario("a follow up is delivered when an assistant message lists its uuid", async () => {
    const png = { mediaType: "image/png" as const, data: "AAAA" };
    const { delivered, sent, deliveredAt } = await delivering(
      [{ id: "note-1", text: "use the new endpoint", images: [png] }],
      ([instruction, steer]) => [
        frame("m1", { list: [instruction ?? ""] }),
        frame("s1", { parent: "toolu_1" }),
        frame("m2", { list: [steer ?? "", "some other message"] }),
        frame("m3", { list: [steer ?? ""] }),
      ],
    );
    assert.equal(typeof sent[0]?.uuid, "string");
    assert.equal(typeof sent[1]?.uuid, "string");
    assert.deepEqual(sent[1]?.message.content, [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "use the new endpoint" },
    ]);
    assert.deepEqual(deliveredAt.slice(0, 4), [[], [], [], ["note-1"]]);
    assert.deepEqual(delivered, ["note-1"]);
  });

  await scenario(
    "a follow up is delivered at the first main agent message after the one being written when the sdk stamps no list",
    async () => {
      const { delivered, deliveredAt, all } = await delivering(
        [
          { id: "a", text: "first", images: [] },
          { id: "b", text: "second", images: [] },
        ],
        () => [frame("s1", { parent: "toolu_1" }), frame("m1"), frame("m2")],
      );
      assert.deepEqual(deliveredAt.slice(0, 4), [[], [], [], ["a", "b"]]);
      assert.deepEqual(delivered, ["a", "b"]);
      assert.deepEqual(all, [INSTRUCTION_READ, "a", "b"]);
    },
  );

  await scenario(
    "a later frame of the message being written when a follow up was yielded does not report it",
    async () => {
      const delivered: string[] = [];
      const deliveredAt: string[][] = [];
      const query = fakeQuery(async function* ({ prompt }) {
        assert.ok(typeof prompt !== "string");
        const stream = prompt[Symbol.asyncIterator]();
        await stream.next();
        yield frame("m1");
        await stream.next();
        yield frame("m1");
        deliveredAt.push([...delivered]);
        yield frame("m2");
        deliveredAt.push([...delivered]);
        yield resultMessage({ total_cost_usd: 0.01, result: "done" });
      });
      const heard = new Queue<Steer>();
      heard.put({ id: "mid", text: "change course", images: [] });
      await new ClaudeBrain({ query }).run(
        newBrainRequest({
          systemPrompt: "",
          instruction: "fix the login",
          cwd: temporaryFolder(),
          steers: (signal?: AbortSignal): Promise<Steer> => heard.get(signal),
          onDelivered: (id: string | typeof INSTRUCTION_READ): void =>
            void (id !== INSTRUCTION_READ && delivered.push(id)),
        }),
      );
      assert.deepEqual(deliveredAt, [[], ["mid"]]);
    },
  );
});

test("test_tool_results_and_text_deltas_become_the_trace_lines_the_ui_reads", async () => {
  await scenario("edit result becomes unified diff", async () => {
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
    const [event, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.equal(event?.kind, "diff");
    assert.equal(event?.text, "--- a.py\n+++ a.py\n@@ -1,2 +1,2 @@\n x = 1\n-y = 2\n+y = 3");
  });

  await scenario("fresh write shows whole file as added", async () => {
    const msg = userMessage([toolResult("t2", "File created")], {
      type: "create",
      filePath: "b.py",
      content: "z = 9\nw = 0\n",
      structuredPatch: [],
      originalFile: null,
    });
    const [event, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(event?.kind === "diff" && event.text.endsWith("@@ -0,0 +1,2 @@\n+z = 9\n+w = 0"));
  });

  await scenario("plain tool result stays tool result", async () => {
    const msg = userMessage([toolResult("t3", "1\tdef add(a, b):")], { type: "text" });
    const [event, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(event?.kind === "tool_result" && event.text.startsWith("1\tdef add"));
  });

  await scenario("text delta streams as delta event", async () => {
    const delta = { type: "text_delta", text: "Hel" };
    const [out, ...rest] = events(streamEvent({ type: "content_block_delta", index: 0, delta }));
    assert.equal(rest.length, 0);
    assert.ok(out?.kind === "delta" && out.text === "Hel");
    assert.deepEqual(events(streamEvent({ type: "message_stop" })), []);
  });

  await scenario("tool json and background agents are flagged not read from text", async () => {
    const piece = { type: "input_json_delta", partial_json: '{"file' };
    const [j] = events(streamEvent({ type: "content_block_delta", index: 1, delta: piece }));
    assert.deepEqual([j?.kind, j?.text, j?.input], ["delta", '{"file', { json: true }]);

    const launched = userMessage([toolResult("a1", "launched, any wording")], {
      isAsync: true,
      status: "async_launched",
      agentId: "x",
    });
    const [reply] = events(launched);
    assert.deepEqual([reply?.kind, reply?.input], ["tool_result", { async: true }]);

    const run = new RunTrace();
    const out: TraceEvent[] = [];
    const finalCall = assistant(
      [{ type: "tool_use", id: "so1", name: "StructuredOutput", input: {} }],
      "m",
    );
    traceMessage(finalCall, (e) => out.push(e), { run });
    traceMessage(userMessage([toolResult("so1", "any ack")]), (e) => out.push(e), { run });
    assert.deepEqual(out, []);
  });

  await scenario("a failed tool is flagged on its result", async () => {
    const msg = userMessage([toolResult("t4", "Exit code 1", true)]);
    const [event, ...rest] = events(msg);
    assert.equal(rest.length, 0);
    assert.ok(event?.kind === "tool_result");
    assert.deepEqual(event.input, { isError: true });
  });

  await scenario(
    "rate limit and task messages keep the traces snake case field names",
    async () => {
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
      const [reply] = events(rate);
      assert.equal(reply?.kind, "rate_limit");
      assert.equal(reply?.text, "allowed_warning (five_hour)");
      assert.deepEqual(reply?.input, {
        status: "allowed_warning",
        type: "five_hour",
        utilization: 0.8,
        resetsAt: 123,
      });

      const task = asMessage({
        type: "system",
        subtype: "task_progress",
        task_id: "k",
        tool_use_id: "call1",
        description: "reviewing",
        summary: "the SDK's own progress summary",
        usage: { total_tokens: 5, tool_uses: 2, duration_ms: 90 },
        last_tool_name: "Read",
        uuid: "u",
        session_id: "s",
      });
      const [line] = events(task);
      assert.equal(line?.kind, "task");
      assert.equal(line?.text, "the SDK's own progress summary");
      assert.equal(line?.call, "call1");
      assert.deepEqual(line?.input, {
        status: "running",
        taskId: "k",
        lastTool: "Read",
        totalTokens: 5,
        toolUses: 2,
        durationMs: 90,
      });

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
    },
  );

  await scenario("a tool call and a result line read like the python ones", async () => {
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
    assert.equal(odd?.text, `{"a":"it's","b":[1,true,null]}`);
    const [done] = events(
      resultMessage({
        total_cost_usd: 0.04,
        usage: usageOf({ input_tokens: 1200, output_tokens: 300 }),
      }),
    );
    assert.equal(done?.text, "$0.040  1.5k tok  0s");
    assert.equal(
      costLine({ costUsd: 0.0625, tokens: 250, durationMs: 3999 }),
      "$0.062  0.2k tok  3s",
    );
  });
});

test("test_the_run_options_and_the_in_process_tools_carry_the_request_to_the_sdk", async () => {
  await scenario("the run options carry the request to the sdk", async () => {
    const cwd = temporaryFolder();
    mkdirSync(path.join(cwd, ".claude", "skills", "deploy"), { recursive: true });
    writeFileSync(path.join(cwd, ".claude", "skills", "deploy", "SKILL.md"), "x");
    mkdirSync(path.join(cwd, ".claude", "skills", "empty"), { recursive: true });
    const asked: Options[] = [];
    const query = fakeQuery(async function* () {
      yield resultMessage({ total_cost_usd: 0 });
    }, asked);
    const recall = newHarnessTool({
      name: "recall",
      description: "d",
      schema: { type: "object", properties: {} },
      handler: async () => "ok",
    });
    const ask: BrainRequest = newBrainRequest({
      systemPrompt: "be brief",
      instruction: "go",
      cwd,
      tools: ["Read"],
      functions: [recall],
      subagents: [
        newSubagent({ name: "review", description: "d", prompt: "p", tools: ["Read", "recall"] }),
      ],
      maxCalls: 30,
      sandbox: newSandboxPolicy({ allowedDomains: ["example.com"] }),
      beforeWrite: () => null,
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
          claudeCode: false,
          access: { ...ask.access, tools: [], functions: [], subagents: [] },
          limits: { ...ask.limits, maxCalls: 1 },
          outputSchema: { type: "object" },
        },
        () => {},
      );
    });
    const [options, plain] = asked as [Options, Options];
    assert.equal(options.env?.CLAUDECODE, undefined);
    assert.equal(options.env?.LUXE_PROBE, "p");
    assert.equal(options.env?.ANTHROPIC_API_KEY, "");
    assert.equal(options.env?.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, "1");
    assert.deepEqual(options.systemPrompt, {
      type: "preset",
      preset: "claude_code",
      append: "be brief",
    });
    assert.deepEqual(options.tools, ["Read", "Skill"]);
    assert.deepEqual(options.skills, ["deploy"]);
    assert.deepEqual(options.allowedTools, ["Read", "mcp__luxebots__recall"]);
    assert.deepEqual(options.agents?.review?.tools, ["Read", "mcp__luxebots__recall"]);
    assert.equal(options.mcpServers?.luxebots?.type, "sdk");
    assert.equal(options.maxTurns, 45);
    assert.deepEqual(Object.keys(options.hooks ?? {}).sort(), [
      "PostToolUse",
      "PreToolUse",
      "Stop",
    ]);
    assert.equal(options.hooks?.Stop?.[0]?.timeout, 3600);
    assert.equal(options.includePartialMessages, false);
    assert.deepEqual(options.settingSources, ["project"]);
    assert.equal(
      typeof options.settings === "object" && options.settings.disableClaudeAiConnectors,
      true,
    );
    assert.ok(
      options.disallowedTools?.includes("Bash") && options.disallowedTools.includes("Write"),
    );
    assert.ok(
      options.disallowedTools?.includes("WebFetch") &&
        !options.disallowedTools.includes("WebSearch"),
    );
    assert.deepEqual(options.sandbox?.network?.allowedDomains, ["example.com"]);
    assert.equal(options.sandbox?.failIfUnavailable, true);
    assert.equal(options.permissionMode, "acceptEdits");
    assert.ok(options.abortController instanceof AbortController);
    assert.equal(plain.systemPrompt, "be brief");
    assert.equal(plain.maxTurns, 3);
    assert.deepEqual(plain.settingSources, []);
    assert.equal(plain.hooks, undefined);
    assert.deepEqual(plain.settings, {
      disableClaudeAiConnectors: true,
      showThinkingSummaries: true,
      autoMemoryEnabled: false,
    });
    assert.equal(plain.includePartialMessages, false);
    assert.deepEqual(plain.mcpServers, {});
  });

  await scenario(
    "the in process mcp server lists json schema as is and runs the handler",
    async () => {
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
          readOnly: true,
          handler: async (args: Record<string, unknown>): Promise<string> => {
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
      const [clientSide, budget] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "t", version: "1" });
      await Promise.all([server.instance.connect(budget), client.connect(clientSide)]);
      const listed = await client.listTools();
      assert.deepEqual(listed.tools[0]?.inputSchema, schema);
      assert.deepEqual(listed.tools[0]?.annotations, { readOnlyHint: true });
      assert.equal(listed.tools[1]?.annotations, undefined);
      const ok = await client.callTool({ name: "add", arguments: { n: 2 } });
      assert.deepEqual(ok.content, [{ type: "text", text: "got 2" }]);
      assert.deepEqual(calls, [{ n: 2 }]);
      const bad = await client.callTool({ name: "add", arguments: { n: 9 } });
      assert.equal(bad.isError, true);
      assert.equal(calls.length, 1);
      const boom = await client.callTool({ name: "boom", arguments: {} });
      assert.deepEqual([boom.isError, boom.content], [true, [{ type: "text", text: "nope" }]]);
      await assert.rejects(client.callTool({ name: "missing", arguments: {} }), /not found/);
      await client.close();
    },
  );

  await scenario(
    "an editor tool that writes hands its file to before write before the editor gets the call",
    async () => {
      const asked: Options[] = [];
      const query = fakeQuery(async function* () {
        yield resultMessage({ total_cost_usd: 0 });
      }, asked);
      const order: string[] = [];
      const tool = (name: string, writes: HarnessTool["writes"]): HarnessTool =>
        newHarnessTool({
          name,
          description: "d",
          schema: { type: "object", properties: {} },
          writes,
          handler: async (args: Record<string, unknown>): Promise<string> => {
            order.push(`${name} ${JSON.stringify(args)}`);
            return "ok";
          },
        });
      const named = (args: Record<string, unknown>): string | null =>
        typeof args.filePath === "string" ? args.filePath : null;
      await new ClaudeBrain({ disk: false, query }).run(
        newBrainRequest({
          systemPrompt: "s",
          instruction: "go",
          cwd: temporaryFolder(),
          functions: [tool("create_file", named), tool("read_file", null)],
          beforeWrite: (file: string): null => {
            order.push(`kept ${file}`);
            return null;
          },
        }),
      );
      const server = asked[0]?.mcpServers?.luxebots as McpSdkServerConfigWithInstance;
      const [clientSide, budget] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "t", version: "1" });
      await Promise.all([server.instance.connect(budget), client.connect(clientSide)]);
      await client.callTool({ name: "create_file", arguments: { filePath: "D:/repo/a.ts" } });
      await client.callTool({ name: "read_file", arguments: { filePath: "D:/repo/b.ts" } });
      await client.callTool({ name: "create_file", arguments: {} });
      assert.deepEqual(order, [
        "kept D:/repo/a.ts",
        'create_file {"filePath":"D:/repo/a.ts"}',
        'read_file {"filePath":"D:/repo/b.ts"}',
        "create_file {}",
      ]);
      await client.close();
    },
  );

  await scenario(
    "an editor write that before write refuses comes back as the calls error and never reaches the editor",
    async () => {
      const ran: string[] = [];
      const server = sdkServer(
        [
          newHarnessTool({
            name: "create_file",
            description: "d",
            schema: { type: "object", properties: {} },
            writes: (args: Record<string, unknown>): string => String(args.filePath),
            handler: async (args: Record<string, unknown>): Promise<string> => {
              ran.push(String(args.filePath));
              return "ok";
            },
          }),
        ],
        {
          beforeWrite: (file: string) =>
            file.endsWith("held.ts") ? "held.ts is held by chat web:2" : null,
        },
      );
      const [clientSide, budget] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "t", version: "1" });
      await Promise.all([server.instance.connect(budget), client.connect(clientSide)]);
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
    },
  );
});

test("test_a_run_that_is_aborted_or_has_no_result_ends_in_the_error_that_says_so", async () => {
  await scenario(
    "an abort signal stops the sdk query and the run rejects with an abort error",
    async () => {
      for (const how of ["throws", "ends"]) {
        let closed = false;
        const started = Promise.withResolvers<void>();
        const query: QueryFunction = ({
          options,
        }: Parameters<QueryFunction>[0]): ReturnType<QueryFunction> => {
          const signal = options.abortController?.signal as AbortSignal;
          return {
            [Symbol.asyncIterator]: (): AsyncIterator<SDKMessage> => ({
              next: async (): Promise<IteratorResult<SDKMessage>> => {
                started.resolve();
                await once(signal, "abort");
                if (how === "throws") throw new Error("Claude Code process aborted by user");
                return { done: true, value: undefined };
              },
            }),
            close(): void {
              closed = true;
            },
          };
        };
        const stop = new AbortController();
        const run = new ClaudeBrain({ query }).run(
          newBrainRequest({ systemPrompt: "", instruction: "x", cwd: temporaryFolder() }),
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
        new ClaudeBrain({ query: async function* () {} as unknown as QueryFunction }).run(
          newBrainRequest({ systemPrompt: "", instruction: "x", cwd: temporaryFolder() }),
          undefined,
          gone,
        ),
        (e) => isAbort(e),
      );
    },
  );

  await scenario("a run with no result is a brain error and fake brain runs dry", async () => {
    const query = fakeQuery(async function* () {});
    await assert.rejects(
      new ClaudeBrain({ query }).run(
        newBrainRequest({ systemPrompt: "", instruction: "x", cwd: temporaryFolder() }),
      ),
      new BrainError("claude exited without a ResultMessage"),
    );
    const fake = new FakeBrain(newBrainResult({ sessionId: "s", text: "hi" }));
    const rows: TraceEvent[] = [];
    const ask = newBrainRequest({ systemPrompt: "", instruction: "x", cwd: "." });
    assert.equal((await fake.run(ask, (e) => rows.push(e))).text, "hi");
    assert.deepEqual(
      rows.map((reply) => [reply.kind, reply.text]),
      [["result", "hi"]],
    );
    assert.deepEqual(fake.requests, [ask]);
    await assert.rejects(fake.run(ask), new BrainError("FakeBrain: no scripted result left"));
  });
});
