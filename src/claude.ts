/**
 * Claude as a model provider: an adapter over @anthropic-ai/claude-agent-sdk, the hooks it
 * runs (budget, crew, undo, stop), the in-process MCP server that lends it the harness's
 * tools, and the reading of its messages into trace lines.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  AgentDefinition,
  HookCallback,
  HookCallbackMatcher,
  HookJSONOutput,
  McpSdkServerConfigWithInstance,
  NonNullableUsage,
  Options,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { FileEditOutput, FileWriteOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import { Event, isAbort } from "./aio.ts";
import { Brain, BrainError, effortOf, resultEvent, runCost, SNIPPET } from "./brain.ts";
import { errorText, type Json, pyStr, splitLines } from "./compat.ts";
import type { BrainRequest, BrainResult, Function as Fn, Trace, Usage } from "./domain.ts";
import { describe, FILE_WRITERS, newTraceEvent } from "./domain.ts";
import { memoryDir } from "./home.ts";

/** Whether a raw JSON value holds anything: not null, false, 0, "" or an empty list or object. */
function truthy(x: unknown): boolean {
  if (x === null || x === undefined || x === false || x === 0 || x === "") return false;
  if (Array.isArray(x)) return x.length > 0;
  if (typeof x === "object") return Object.keys(x).length > 0;
  return true;
}

/** An object the SDK types as `unknown` (a tool's input or result), `{}` when it is none. */
function inputOf(raw: unknown): Json {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Json) : {};
}

/** How Claude Code names tools from our in-process MCP server. */
export const MCP_PREFIX = "mcp__luxebots__";

const SERVER = "luxebots";

/** `name` without the prefix Claude Code gives our MCP server's tools. */
function unprefixed(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

/**
 * The in-process MCP server for `fns`: `tools/list` returns each `Function.schema` (JSON
 * Schema) as it is, `tools/call` validates the arguments against it and runs the handler.
 * A handler that throws, bad arguments and an unknown tool all come back as error results
 * for the model. The TS SDK's `createSdkMcpServer` wants Zod, so the
 * server is built by hand; the SDK only needs `{type: "sdk", name, instance}` with an
 * `instance.connect(transport)`.
 */
export function sdkServer(fns: readonly Fn[]): McpSdkServerConfigWithInstance {
  const mcp = new McpServer({ name: SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  const byName = new Map(fns.map((f) => [f.name, f]));
  const validator = new AjvJsonSchemaValidator();
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: fns.map(
      (f): Tool => ({
        name: f.name,
        description: f.description,
        inputSchema: f.schema as Tool["inputSchema"],
        // lets calls overlap
        ...(f.read_only ? { annotations: { readOnlyHint: true } } : {}),
      }),
    ),
  }));
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const f = byName.get(request.params.name);
    if (f === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `Tool '${request.params.name}' not found`);
    }
    const args = request.params.arguments ?? {};
    try {
      const checked = validator.getValidator(f.schema)(args);
      if (!checked.valid) return failed(`Invalid arguments for ${f.name}: ${checked.errorMessage}`);
      return { content: [{ type: "text" as const, text: await f.handler(args) }] };
    } catch (e) {
      return failed(errorText(e));
    }
  });
  // McpServer.connect is the instance the SDK connects over its in-memory transport.
  return { type: "sdk", name: SERVER, instance: mcp };
}

/** The SDK's entry point (`query`): tests hand in a fake one. */
export type QueryFn = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: Options;
}) => AsyncIterable<SDKMessage> & { close?(): void };

interface ClaudeBrainOptions {
  sandbox?: boolean;
  env?: Record<string, string>;
  disk?: boolean;
  ledger?: string | null;
  query?: QueryFn;
}

/**
 * What each Claude Code session has cost so far, in a file (or this process only).
 * Claude Code counts a session's cost since it began: resumed, a run's `total_cost_usd` and
 * its `max_budget_usd` include every run before it (measured 2026-11-15, CLI 2.1.322). So a
 * session id maps to its total, to tell a run from its past.
 * ponytail: whole-file rewrite by one process; a table when servers share a home.
 */
class Ledger {
  private readonly file: string | null;
  private readonly totals: Record<string, number>;

  constructor(file: string | null) {
    this.file = file;
    this.totals = file !== null && existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
  }

  /** What the session had cost; 0 for one older than the ledger (its first run here is charged its whole past). */
  get(session: string | null): number {
    return this.totals[session ?? ""] ?? 0;
  }

  set(session: string, total: number): void {
    this.totals[session] = total;
    if (this.file === null) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.totals), "utf-8");
  }
}

/**
 * Adapter over @anthropic-ai/claude-agent-sdk.
 *
 * The unmodified `claude` binary owns the OAuth token; this class never touches
 * credentials (see docs/research/2026-11-05-ai-brain-subscription.md).
 */
export class ClaudeBrain extends Brain {
  private readonly sandbox: boolean;
  private readonly env: Record<string, string>;
  private readonly denied: readonly string[];
  private readonly ledger: Ledger;
  private readonly query: QueryFn;

  /**
   * `sandbox: false` while testing features on native Windows (Claude Code's
   * sandbox needs bubblewrap/seatbelt). Flip to true on the Linux/WSL2 host.
   * `env` is merged into the `claude` subprocess env, e.g. `CLAUDE_CONFIG_DIR`. Held by
   * reference: `ClaudeAuth.env` changes (API key set/cleared) apply to the next run.
   * `disk: false` (company server): no run, whatever it asks for, gets a tool that reads,
   * writes or runs on this machine; agents work through the tools an editor lends.
   * `ledger`: file keeping what each session has cost so far (null: this process only).
   * `query`: the SDK's `query`; a test passes its own.
   */
  constructor(init: ClaudeBrainOptions = {}) {
    super();
    this.sandbox = init.sandbox ?? false;
    this.env = init.env ?? {};
    this.denied = init.disk === false ? DISK : [];
    this.ledger = new Ledger(init.ledger ?? null);
    this.query = init.query ?? sdkQuery;
  }

  /** The environment of the `claude` process: the host's, then ours (blanks kept). */
  private processEnv(request: BrainRequest): Record<string, string | undefined> {
    const { CLAUDECODE: _nested, ...host } = process.env; // a run inside Claude Code is not nested
    return { ...host, ...this.env, ...LIMITS, ...ttl(request.cache_ttl) };
  }

  private options(
    request: BrainRequest,
    trace: Trace | undefined,
    spent: number,
    budget: Budget,
    crew: Crew,
    controller: AbortController,
  ): Options {
    const fns = new Set(request.functions.map((f) => f.name));
    const cc = request.claude_code;
    const skills = cc ? repoSkills(request.cwd) : []; // [] hides the CLI's bundled ones
    const subagents: Record<string, AgentDefinition> = {};
    for (const s of request.subagents) {
      const effort = effortOf(s.effort);
      subagents[s.name] = {
        description: s.description,
        prompt: s.prompt,
        ...(s.model !== null ? { model: s.model } : {}),
        ...(effort !== undefined ? { effort } : {}),
        tools: s.tools.map((t) => (fns.has(t) ? `${MCP_PREFIX}${t}` : t)),
      };
    }
    const hooks: Partial<Record<"PostToolUse" | "PreToolUse" | "Stop", HookCallbackMatcher[]>> = {
      PostToolUse: [{ hooks: [budget.hook, crew.tool] }],
      // Checks a `before_stop` runs take their time: the default is 60 s.
      Stop: [{ hooks: [stop(crew, request.before_stop)], timeout: 3600 }],
    };
    if (request.before_write !== null) {
      hooks.PreToolUse = [{ matcher: WRITES, hooks: [keep(request.before_write)] }];
    }
    return {
      env: this.processEnv(request),
      // Claude Code's own prompt (tool use, scope, verifying work) with ours after it.
      systemPrompt: cc
        ? { type: "preset", preset: "claude_code", append: request.system_prompt }
        : request.system_prompt,
      cwd: request.cwd,
      resume: request.session_id ?? undefined,
      tools: [...request.tools, ...(skills.length > 0 ? ["Skill"] : [])],
      allowedTools: [...request.tools, ...request.functions.map((f) => `${MCP_PREFIX}${f.name}`)],
      agents: Object.keys(subagents).length > 0 ? subagents : undefined,
      mcpServers: request.functions.length > 0 ? { [SERVER]: sdkServer(request.functions) } : {},
      permissionMode: "acceptEdits",
      maxTurns: request.max_turns + Math.floor(request.max_turns / 2), // hard stop: 1.5x the budget
      hooks: request.tools.length > 0 || request.functions.length > 0 ? hooks : undefined,
      includePartialMessages: trace !== undefined,
      maxBudgetUsd: spent + request.max_budget_usd,
      outputFormat:
        request.output_schema !== null && truthy(request.output_schema)
          ? { type: "json_schema", schema: request.output_schema }
          : undefined,
      model: request.model,
      effort: effortOf(request.effort),
      // The repo's CLAUDE.md and .claude/ (rules, hooks, agents, skills); never the
      // user's own ~/.claude (the isolated CLAUDE_CONFIG_DIR is luxebots's).
      settingSources: cc ? ["project"] : [],
      skills,
      // Agents never commit: Claude Code's commit/PR instructions and git snapshot out.
      // Their auto memory goes to the project's state folder, where the human reads it.
      settings: cc
        ? { includeGitInstructions: false, autoMemoryDirectory: memoryDir(request.cwd) }
        : undefined,
      disallowedTools: [...request.sandbox.denied_commands, ...this.denied],
      sandbox: this.sandbox
        ? {
            enabled: true,
            failIfUnavailable: true, // never silently fall back to unsandboxed
            allowUnsandboxedCommands: false, // no dangerouslyDisableSandbox retry
            autoAllowBashIfSandboxed: true,
            network: { allowedDomains: [...request.sandbox.allowed_domains] },
          }
        : undefined,
      abortController: controller,
    };
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const budget = new Budget(request.max_turns);
    const crew = new Crew(request.after_edits);
    const start = this.ledger.get(request.session_id);
    let spent = start;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw abortError(signal);
    signal?.addEventListener("abort", abort, { once: true });
    const done = new Event(); // a result is in: follow-ups typed later are the next turn's
    let result: BrainResult | null = null;
    let context = 0; // input tokens of the latest top-level model call = the context in use
    const hidden = new Set<string>(); // ids of the SDK's own StructuredOutput calls
    const stream = this.query({
      prompt: prompt(request, done),
      options: this.options(request, trace, spent, budget, crew, controller),
    });
    try {
      // Drain the stream: returning mid-iteration leaves the SDK generator un-closed.
      const messages = stream[Symbol.asyncIterator]();
      while (true) {
        let next: IteratorResult<SDKMessage>;
        try {
          next = await messages.next();
        } catch (e) {
          if (signal?.aborted) throw abortError(signal); // the SDK's own abort error is not ours
          // Claude Code exiting mid-run is the provider failing, like Codex: a run the caller may retry.
          throw e instanceof BrainError ? e : new BrainError(errorText(e), { cause: e });
        }
        if (next.done) break;
        // what follows is ours, not the provider's: a failed trace sink or ledger write must not
        // read as a provider failure, or a finished (and paid) run would be retried
        const message = next.value;
        budget.count(message);
        if (message.type === "stream_event" && !message.parent_tool_use_id) {
          const event = message.event;
          if (event.type === "message_start") context = promptTokens(event.message.usage);
        }
        if (trace) traceMessage(message, trace, context, hidden, spent);
        if (message.type === "result") {
          done.set();
          result = toResult(message, start, context);
          spent = message.total_cost_usd;
          this.ledger.set(message.session_id, spent);
        }
      }
    } finally {
      done.set(); // the follow-up stream ends with the run
      signal?.removeEventListener("abort", abort);
      stream.close?.();
    }
    if (signal?.aborted) throw abortError(signal);
    if (result === null) throw new BrainError("claude exited without a ResultMessage");
    return result;
  }
}

function toResult(message: SDKResultMessage, spent: number, context: number): BrainResult {
  const success = message.subtype === "success" ? message : null; // only it has a text and a structured output
  const text = success?.result ?? "";
  const errors = message.subtype === "success" ? "" : message.errors.join("; ");
  return {
    session_id: message.session_id,
    text,
    structured: success?.structured_output ?? null,
    cost_usd: since(message.total_cost_usd, spent),
    is_error: message.is_error,
    error: message.is_error ? errors || text || message.subtype : null,
    usage: usage(message.usage, context),
  };
}

/** The abort error `isAbort` knows: the signal's own reason, else a fresh AbortError. */
function abortError(signal: AbortSignal): unknown {
  return isAbort(signal.reason)
    ? signal.reason
    : new DOMException("This operation was aborted", { name: "AbortError", cause: signal.reason });
}

/** A run's token counts from the API's usage (the run's total) -> `BrainResult.usage`. */
export function usage(u: NonNullableUsage, context: number): Usage {
  return {
    input: u.input_tokens,
    cache_read: u.cache_read_input_tokens,
    cache_write: u.cache_creation_input_tokens,
    cache_write_1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0, // a CLI may leave the split out
    output: u.output_tokens,
    context,
  };
}

/** The prompt of one model call: what the context holds. */
function promptTokens(u: StartEvent["message"]["usage"]): number {
  return u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}

/** The conversation's cache lifetime, for Claude Code (2.1.242 and later). */
function ttl(value: string | null): Record<string, string> {
  return value ? { CLAUDE_CODE_PROMPT_CACHE_TTL: value } : {};
}

// Claude Code's built-ins that touch the machine it runs on (`ClaudeBrain({disk: false})`).
const DISK = ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "Bash"];
// omp's limits. Subagents never spawn their own (Claude Code's default nests 3 deep).
const LIMITS = { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1" };
const WRAP_UP = (n: number) =>
  `You have used your budget of ${n} model calls. Wrap up now: start nothing new, finish` +
  " the step you are on and give your final answer, saying what is left undone.";

/**
 * omp's soft request budget for one run: once the main agent has made `soft` model
 * calls, its next tool result carries a wrap-up notice, once. `max_turns` at 1.5x stays
 * the hard stop.
 */
export class Budget {
  private readonly calls = new Set<string>(); // top-level message ids, one per model call
  private readonly soft: number;
  private told = false;

  constructor(soft: number) {
    this.soft = soft;
  }

  count(message: SDKMessage): void {
    if (message.type === "assistant" && (message.parent_tool_use_id ?? null) === null) {
      this.calls.add(message.message.id || message.uuid || "");
    }
  }

  /** PostToolUse. `agent_id` marks a subagent's call; StructuredOutput is the end. */
  hook: HookCallback = async (input) => {
    if (
      input.hook_event_name !== "PostToolUse" ||
      this.told ||
      this.calls.size < this.soft ||
      input.agent_id !== undefined ||
      input.tool_name === "StructuredOutput"
    ) {
      return {};
    }
    this.told = true;
    const notice = WRAP_UP(this.soft);
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: notice } };
  };
}

const CREW = (names: string) =>
  `You changed files but did not spawn ${names}. Spawn them now, all in one message so they` +
  " work at the same time, act on what they report, then give your final answer.";

/**
 * `BrainRequest.after_edits`: once the main agent has changed a file, it may stop only
 * after spawning each of them; the Stop hook sends it back once naming the missing ones.
 * PostToolUse sees its calls in order (a subagent's own calls carry `agent_id`).
 */
export class Crew {
  private readonly names: readonly string[];
  private readonly spawned = new Set<string>(); // subagents spawned since the first change
  private changed = false;
  private told = false;

  constructor(names: readonly string[]) {
    this.names = names;
  }

  /** The main agent changed a file with one of Claude Code's file tools or an editor's stand-in. */
  get edited(): boolean {
    return this.changed;
  }

  tool: HookCallback = async (input) => {
    if (input.hook_event_name === "PostToolUse" && input.agent_id === undefined) {
      const name = unprefixed(input.tool_name);
      const args = inputOf(input.tool_input);
      const file = String((args.file_path || args.filePath) ?? "");
      // The `.gitignore` it writes into a new `.venv/` is setup, not a change.
      if (FILE_WRITERS.has(name) && !file.split(/[\\/]/).includes(".venv")) {
        this.changed = true;
      } else if ((name === "Agent" || name === "Task") && this.changed) {
        this.spawned.add(pyStr(args.subagent_type)); // a call without one is recorded as "None"
      }
    }
    return {};
  };

  stop = async (): Promise<HookJSONOutput> => {
    const missing = this.names.filter((n) => !this.spawned.has(n));
    if (!(this.changed && missing.length > 0) || this.told) return {};
    this.told = true;
    return { decision: "block", reason: CREW(missing.join(", ")) };
  };
}

const WRITES = "Edit|Write|MultiEdit|NotebookEdit"; // Claude Code's own file tools

/**
 * PreToolUse on Claude Code's file tools: the file a call is about to write goes to
 * `beforeWrite` first. An editor's stand-ins are not matched: the editor has its undo.
 */
function keep(beforeWrite: (path: string) => void): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    const file = args.file_path || args.notebook_path;
    if (WRITES.split("|").includes(input.tool_name) && file) beforeWrite(String(file));
    return {};
  };
}

/**
 * Stop: the crew first (spawn review and test once a file changed), then
 * `beforeStop` (a lobby developer's checks): its text sends the agent back to work.
 */
function stop(
  crew: Crew,
  beforeStop: ((wroteFile: boolean) => Promise<string | null>) | null,
): HookCallback {
  return async () => {
    const said = await crew.stop();
    if ("decision" in said) return said;
    if (beforeStop) {
      const reason = await beforeStop(crew.edited);
      if (reason) return { decision: "block", reason };
    }
    return {};
  };
}

const SKILL_NAME = /^[\p{L}\p{N}_.-]+$/u; // names the SDK accepts in its allow rules

/**
 * The repo's own skills (`.claude/skills/<name>/SKILL.md`). Claude Code's bundled
 * ones stay hidden: some edit settings (update-config) or schedule work (loop).
 */
function repoSkills(cwd: string): string[] {
  const dir = path.join(cwd, ".claude", "skills");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => existsSync(path.join(dir, n, "SKILL.md")) && SKILL_NAME.test(n))
    .sort();
}

/**
 * Plain text; or streamed user messages: the instruction (with any images), then each
 * follow-up the human types while the run works, until `done` (its result is in). Claude
 * Code reads one sent during tool calls once they finish; one sent as the run ends starts
 * a turn of its own, in the same run.
 */
function prompt(request: BrainRequest, done: Event): string | AsyncIterable<SDKUserMessage> {
  const more = request.follow_ups;
  if (request.images.length === 0 && more === null) return request.instruction;
  const content = [
    ...request.images.map((i) => ({
      type: "image",
      source: { type: "base64", media_type: i.media_type, data: i.data },
    })),
    { type: "text", text: request.instruction },
  ];
  async function* stream(): AsyncGenerator<SDKUserMessage> {
    yield user(content);
    while (more !== null) {
      // Whichever wait loses is aborted: a cancelled wait for the next message takes none.
      const wait = new AbortController();
      const got: { text?: string } = {};
      const next = more(wait.signal).then((text) => {
        got.text = text;
      });
      const end = done.wait(wait.signal);
      next.catch(() => {}); // an aborted wait rejects; the race below already has its outcome
      end.catch(() => {});
      try {
        await Promise.race([next, end]);
      } finally {
        wait.abort();
      }
      if (got.text === undefined) return; // the run is over: what comes later is the chat's next turn
      yield user(got.text);
    }
  }
  return stream();
}

function user(content: string | Json[]): SDKUserMessage {
  // any at the SDK boundary: image blocks are plain JSON
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
  } as unknown as SDKUserMessage;
}

/** A run's own cost, from its session's total and what the session had cost before it. */
function since(total: number, spent: number): number {
  return total >= spent ? total - spent : total; // a total below the past: not resumed
}

// --- The SDK's messages as trace lines ----------------------------------------------------

type Of<T extends SDKMessage["type"]> = Extract<SDKMessage, { type: T }>;
type StreamEvent = Of<"stream_event">["event"];
type StartEvent = Extract<StreamEvent, { type: "message_start" }>;

/**
 * One SDK message as the trace lines it shows. `hidden` (kept across one run's messages)
 * collects the tool calls whose result is not shown either.
 */
export function traceMessage(
  message: SDKMessage,
  trace: Trace,
  context = 0,
  hidden: Set<string> = new Set(),
  spent = 0,
): void {
  // set inside a subagent run
  const parent = "parent_tool_use_id" in message ? (message.parent_tool_use_id ?? null) : null;
  switch (message.type) {
    case "stream_event":
      traceStream(message.event, trace, parent);
      break;
    case "assistant":
      traceAssistant(message, trace, parent, hidden);
      break;
    case "user":
      traceUser(message, trace, parent, hidden);
      break;
    case "system":
      traceTask(message, trace);
      break;
    case "result":
      traceResult(message, trace, context, spent);
      break;
    case "rate_limit_event":
      traceRateLimit(message, trace);
      break;
  }
}

function traceStream(ev: StreamEvent, trace: Trace, parent: string | null): void {
  if (ev.type === "content_block_start") {
    // New live line: `input={"start": True}`; a tool call streams its JSON into it.
    const cb = ev.content_block;
    const tool = cb.type === "tool_use" ? unprefixed(cb.name) : null;
    trace(
      newTraceEvent({
        kind: "delta",
        text: "",
        tool,
        input: { start: true },
        call: "id" in cb ? cb.id : null,
        parent,
      }),
    );
  } else if (ev.type === "content_block_delta") {
    // A tool call's arguments stream as JSON pieces: `input={"json": True}`.
    const d = ev.delta;
    if (d.type === "text_delta" && d.text) {
      trace(newTraceEvent({ kind: "delta", text: d.text, parent }));
    } else if (d.type === "input_json_delta" && d.partial_json) {
      trace(newTraceEvent({ kind: "delta", text: d.partial_json, input: { json: true }, parent }));
    }
  }
}

function traceAssistant(
  message: Of<"assistant">,
  trace: Trace,
  parent: string | null,
  hidden: Set<string>,
): void {
  for (const block of message.message.content) {
    if (block.type === "text" && block.text.trim()) {
      trace(newTraceEvent({ kind: "text", text: block.text, parent }));
    } else if (block.type === "tool_use" && block.name === "StructuredOutput") {
      hidden.add(block.id); // the SDK's own final-answer call; "result" covers it
    } else if (block.type === "tool_use") {
      const input = inputOf(block.input);
      trace(
        newTraceEvent({
          kind: "tool_use",
          text: summarize(input),
          tool: unprefixed(block.name),
          input,
          call: block.id,
          parent,
        }),
      );
    }
  }
}

function traceUser(
  message: Of<"user">,
  trace: Trace,
  parent: string | null,
  hidden: Set<string>,
): void {
  const blocks = message.message.content;
  if (!Array.isArray(blocks)) return;
  const meta = inputOf(message.tool_use_result);
  const diffText = diff(meta);
  if (diffText !== null) {
    trace(newTraceEvent({ kind: "diff", text: diffText, input: meta, parent }));
    return;
  }
  // An Agent call launched in the background returns at once; its real end is a `task`.
  const launched = truthy(meta.isAsync) ? { async: true } : {};
  for (const block of blocks) {
    if (block.type === "tool_result" && !hidden.has(block.tool_use_id)) {
      const c = block.content;
      const text =
        typeof c === "string"
          ? c
          : (c ?? []).map((p) => pyStr("text" in p ? p.text : p)).join("\n");
      const failed = block.is_error ? { is_error: true } : {};
      const input = { ...launched, ...failed };
      trace(
        newTraceEvent({
          kind: "tool_result",
          text: text.slice(0, SNIPPET),
          input: Object.keys(input).length > 0 ? input : null,
          call: block.tool_use_id,
          parent,
        }),
      );
    }
  }
}

/** Subagent lifecycle: id = the Agent tool call it belongs to. */
function traceTask(message: Of<"system">, trace: Trace): void {
  if (
    message.subtype !== "task_started" &&
    message.subtype !== "task_progress" &&
    message.subtype !== "task_notification"
  ) {
    return;
  }
  const notification = message.subtype === "task_notification";
  const status = notification ? message.status : "running";
  // Only the notification has a summary; progress and start show `description`.
  const text = notification ? message.summary : message.description;
  const last_tool = message.subtype === "task_progress" ? (message.last_tool_name ?? null) : null;
  let info: Json = { status, last_tool };
  if ("usage" in message && message.usage) info = { ...info, ...message.usage }; // tokens/tool_uses/duration_ms per subagent
  trace(newTraceEvent({ kind: "task", text, input: info, call: message.tool_use_id ?? null }));
}

/**
 * Free-text replies were already streamed as `text`; structured output, an error, or
 * (chat/lobby) the turn's cost is what remains.
 */
function traceResult(m: SDKResultMessage, trace: Trace, context: number, spent: number): void {
  const cost = runCost(
    usage(m.usage, context),
    since(m.total_cost_usd, spent),
    m.duration_ms,
    m.is_error,
  );
  const structured = m.subtype === "success" ? m.structured_output : undefined;
  let shown: string | null = null;
  if (truthy(structured)) shown = describe(structured);
  else if (m.is_error) shown = (m.subtype === "success" ? m.result : "") || m.subtype;
  trace(resultEvent(cost, shown));
}

/** camelCase in the TS SDK; the trace keeps the names hrstcrew wrote. */
function traceRateLimit(message: Of<"rate_limit_event">, trace: Trace): void {
  const i = message.rate_limit_info;
  const info = {
    status: i.status,
    type: i.rateLimitType ?? null,
    utilization: i.utilization ?? null,
    resets_at: i.resetsAt ?? null,
  };
  trace(
    newTraceEvent({
      kind: "rate_limit",
      text: `${i.status} (${i.rateLimitType ?? "None"})`,
      input: info,
    }),
  );
}

/**
 * One line per tool call: the path or pattern a human cares about; for a subagent,
 * which one and what for.
 */
function summarize(toolInput: Json): string {
  if ("subagent_type" in toolInput) {
    return `${pyStr(toolInput.subagent_type)}: ${"description" in toolInput ? pyStr(toolInput.description) : ""}`;
  }
  for (const key of [
    "file_path",
    "filePath",
    "path",
    "pattern",
    "query",
    "command",
    "notebook_path",
  ]) {
    if (key in toolInput) return pyStr(toolInput[key]);
  }
  return pyStr(toolInput).slice(0, SNIPPET);
}

/**
 * Unified diff from Claude Code's Edit/Write result (`structuredPatch` hunks).
 * A fresh Write has no hunks, so show its whole content as added lines.
 */
function diff(meta: Json): string | null {
  if (!("structuredPatch" in meta)) return null;
  const result = meta as unknown as FileEditOutput | FileWriteOutput; // boundary: `tool_use_result` is unknown
  const file = result.filePath;
  let hunks = result.structuredPatch;
  if (hunks.length === 0 && result.originalFile === null && "content" in result) {
    const body = splitLines(result.content);
    hunks = [
      {
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: body.length,
        lines: body.map((line) => `+${line}`),
      },
    ];
  }
  const out = [`--- ${file}`, `+++ ${file}`];
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    out.push(...h.lines);
  }
  return out.join("\n");
}
