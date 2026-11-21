/**
 * Brain = the model provider behind an agent (Strategy pattern).
 *
 * One implementation per provider. Agents depend only on `Brain`, so swapping
 * Claude for Codex/Copilot later touches this file only.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  AgentDefinition,
  EffortLevel,
  HookCallback,
  HookCallbackMatcher,
  McpSdkServerConfigWithInstance,
  Options,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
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
import { pyRound } from "./compat.ts";
import type { BrainRequest, BrainResult, Function as Fn, Trace } from "./domain.ts";
import { describe, FILE_WRITERS, newTraceEvent } from "./domain.ts";
import { memoryDir } from "./home.ts";

/** Provider failed to produce any result (crash, auth, no CLI). */
export class BrainError extends Error {
  override name = "BrainError";
}

/** Python `str(x)`, for the values a trace line shows (dicts, lists, scalars from JSON). */
function pyStr(x: unknown): string {
  return typeof x === "string" ? x : pyRepr(x);
}

/** Python `repr(x)` of what JSON holds. */
function pyRepr(x: unknown): string {
  if (x === null || x === undefined) return "None";
  if (x === true) return "True";
  if (x === false) return "False";
  if (typeof x === "number" || typeof x === "bigint") return String(x);
  if (typeof x === "string") {
    const q = x.includes("'") && !x.includes('"') ? '"' : "'";
    const body = x
      .replaceAll("\\", "\\\\")
      .replaceAll("\n", "\\n")
      .replaceAll("\r", "\\r")
      .replaceAll("\t", "\\t");
    return q + (q === "'" ? body.replaceAll("'", "\\'") : body) + q;
  }
  if (Array.isArray(x)) return `[${x.map(pyRepr).join(", ")}]`;
  if (typeof x === "object") {
    const items = Object.entries(x).map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`);
    return `{${items.join(", ")}}`;
  }
  return String(x);
}

/** Python truthiness of a JSON value (`if x:`). */
function truthy(x: unknown): boolean {
  if (x === null || x === undefined || x === false || x === 0 || x === "") return false;
  if (Array.isArray(x)) return x.length > 0;
  if (typeof x === "object") return Object.keys(x).length > 0;
  return true;
}

/** A number from a JSON field that may be missing (`u.get(k) or 0`). */
function num(x: unknown): number {
  return typeof x === "number" ? x : 0;
}

/** `str.splitlines()`: Python splits on more than `\n`, and a final terminator adds no line. */
function splitlines(s: string): string[] {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Python's line boundaries include these
  const parts = s.split(/\r\n|[\n\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/);
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

type Json = Record<string, unknown>;

/** What the SDK hands a hook: the event's JSON, read by key. */
export type HookData = Json;

/** What a hook answers: `{}` for no opinion, else a decision or extra context. */
export type HookOut = Json;

/** The SDK's own typing of a hook is a union of events; ours read the few keys they need. */
function asHook(f: (data: HookData) => Promise<HookOut>): HookCallback {
  return f as unknown as HookCallback; // any at the SDK boundary: hook input/output are JSON
}

/** How Claude Code names tools from our in-process MCP server. */
export const MCP_PREFIX = "mcp__luxebots__";

const SERVER = "luxebots";

/** `name.removeprefix(_MCP_PREFIX)`. */
function unprefixed(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

/**
 * The in-process MCP server for `fns`: `tools/list` returns each `Function.schema` (JSON
 * Schema) as it is, `tools/call` validates the arguments against it and runs the handler.
 * A handler that throws, bad arguments and an unknown tool all come back as error results
 * for the model, as with Python's SDK. The TS SDK's `createSdkMcpServer` wants Zod, so the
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
      return failed(e instanceof Error ? e.message : String(e));
    }
  });
  // McpServer.connect is the instance the SDK connects over its in-memory transport.
  return { type: "sdk", name: SERVER, instance: mcp };
}

export abstract class Brain {
  /**
   * Execute one turn; may resume `request.session_id`. Must return a session id.
   * `trace` receives each visible step as it happens. `signal` aborts the turn: the run
   * rejects with an abort error (`isAbort`).
   */
  abstract run(request: BrainRequest, trace?: Trace, signal?: AbortSignal): Promise<BrainResult>;
}

/** The SDK's entry point (`query`): tests hand in a fake one. */
export type QueryFn = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: Options;
}) => AsyncIterable<SDKMessage> & { close?(): void };

export interface ClaudeBrainOptions {
  sandbox?: boolean;
  env?: Record<string, string>;
  disk?: boolean;
  ledger?: string | null;
  query?: QueryFn;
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
  private readonly ledger: string | null;
  private readonly totals: Record<string, number>;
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
    // Claude Code counts a session's cost since it began: resumed, a run's
    // `total_cost_usd` and its `max_budget_usd` include every run before it (measured
    // 2026-11-15, CLI 2.1.322). session id -> its total, to tell a run from its past.
    // ponytail: whole-file rewrite by one process; a table when servers share a home.
    this.ledger = init.ledger ?? null;
    this.totals =
      this.ledger !== null && existsSync(this.ledger)
        ? JSON.parse(readFileSync(this.ledger, "utf-8"))
        : {};
    this.query = init.query ?? (sdkQuery as QueryFn);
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
      subagents[s.name] = {
        description: s.description,
        prompt: s.prompt,
        ...(s.model !== null ? { model: s.model } : {}),
        // any string: the SDK passes it to Claude Code as it is
        ...(s.effort !== null ? { effort: s.effort as EffortLevel } : {}),
        tools: s.tools.map((t) => (fns.has(t) ? `${MCP_PREFIX}${t}` : t)),
      };
    }
    const hooks: Partial<Record<"PostToolUse" | "PreToolUse" | "Stop", HookCallbackMatcher[]>> = {
      PostToolUse: [{ hooks: [asHook(budget.hook), asHook(crew.tool)] }],
      // Checks a `before_stop` runs take their time: the default is 60 s.
      Stop: [{ hooks: [asHook(stop(crew, request.before_stop))], timeout: 3600 }],
    };
    if (request.before_write !== null) {
      hooks.PreToolUse = [{ matcher: WRITES, hooks: [asHook(keep(request.before_write))] }];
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
      effort: request.effort as EffortLevel, // any string: the SDK passes it on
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
    // 0 for a session older than the ledger: its first run here is charged its whole past.
    const start = this.totals[request.session_id ?? ""] ?? 0;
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
      for await (const message of stream) {
        budget.count(message);
        if (message.type === "stream_event" && !message.parent_tool_use_id) {
          const event = message.event as unknown as StreamBody; // any at the SDK boundary
          if (event.type === "message_start") {
            const u = event.message?.usage ?? {};
            context = INPUT_TOKENS.reduce((sum, k) => sum + num(u[k]), 0);
          }
        }
        if (trace) traceMessage(message, trace, context, hidden, spent);
        if (message.type === "result") {
          done.set();
          result = ClaudeBrain.toResult(message, start, context);
          spent = this.totals[message.session_id] = message.total_cost_usd || 0;
          if (this.ledger !== null) {
            mkdirSync(path.dirname(this.ledger), { recursive: true });
            writeFileSync(this.ledger, JSON.stringify(this.totals), "utf-8");
          }
        }
      }
    } catch (e) {
      if (signal?.aborted) throw abortError(signal); // the SDK's own abort error is not ours
      throw e;
    } finally {
      done.set(); // the follow-up stream ends with the run
      signal?.removeEventListener("abort", abort);
      stream.close?.();
    }
    if (signal?.aborted) throw abortError(signal);
    if (result === null) throw new BrainError("claude exited without a ResultMessage");
    return result;
  }

  private static toResult(message: ResultBody, spent = 0, context = 0): BrainResult {
    let error: string | null = null;
    if (message.is_error) {
      error = (message.errors ?? []).join("; ") || message.result || message.subtype;
    }
    return {
      session_id: message.session_id,
      text: message.result || "",
      structured: message.structured_output ?? null,
      cost_usd: since(message.total_cost_usd || 0, spent),
      is_error: message.is_error,
      error,
      usage: usage((message.usage ?? {}) as Json, context),
    };
  }
}

/** The abort error `isAbort` knows: the signal's own reason, else a fresh AbortError. */
function abortError(signal: AbortSignal): unknown {
  return isAbort(signal.reason)
    ? signal.reason
    : new DOMException("This operation was aborted", { name: "AbortError", cause: signal.reason });
}

/** A run's token counts from the API's usage (the run's total) -> `BrainResult.usage`. */
export function usage(u: Json, context = 0): Record<string, number> {
  const split = (u.cache_creation ?? {}) as Json;
  return {
    input: num(u.input_tokens),
    cache_read: num(u.cache_read_input_tokens),
    cache_write: num(u.cache_creation_input_tokens),
    cache_write_1h: num(split.ephemeral_1h_input_tokens),
    output: num(u.output_tokens),
    context,
  };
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
  readonly calls = new Set<string>(); // top-level message ids, one per model call
  told = false;

  readonly soft: number;

  constructor(soft: number) {
    this.soft = soft;
  }

  count(message: SDKMessage): void {
    if (message.type === "assistant" && (message.parent_tool_use_id ?? null) === null) {
      this.calls.add(message.message.id || message.uuid || "");
    }
  }

  /** PostToolUse. `agent_id` marks a subagent's call; StructuredOutput is the end. */
  hook = async (data: HookData): Promise<HookOut> => {
    if (
      this.told ||
      this.calls.size < this.soft ||
      "agent_id" in data ||
      data.tool_name === "StructuredOutput"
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
  edited = false;
  readonly spawned = new Set<string>(); // subagents spawned since the first change
  told = false;

  readonly names: readonly string[];

  constructor(names: readonly string[]) {
    this.names = names;
  }

  tool = async (data: HookData): Promise<HookOut> => {
    if (!("agent_id" in data)) {
      const name = unprefixed(String(data.tool_name ?? ""));
      const args = (truthy(data.tool_input) ? data.tool_input : {}) as Json;
      const file = String((args.file_path || args.filePath) ?? "");
      // The `.gitignore` it writes into a new `.venv/` is setup, not a change.
      if (FILE_WRITERS.has(name) && !file.split(/[\\/]/).includes(".venv")) {
        this.edited = true;
      } else if ((name === "Agent" || name === "Task") && this.edited) {
        this.spawned.add(pyStr(args.subagent_type)); // str(None) is "None", as in Python
      }
    }
    return {};
  };

  stop = async (_data?: HookData): Promise<HookOut> => {
    const missing = this.names.filter((n) => !this.spawned.has(n));
    if (!(this.edited && missing.length > 0) || this.told) return {};
    this.told = true;
    return { decision: "block", reason: CREW(missing.join(", ")) };
  };
}

const WRITES = "Edit|Write|MultiEdit|NotebookEdit"; // Claude Code's own file tools

/**
 * PreToolUse on Claude Code's file tools: the file a call is about to write goes to
 * `beforeWrite` first. An editor's stand-ins are not matched: the editor has its undo.
 */
function keep(beforeWrite: (path: string) => void): (data: HookData) => Promise<HookOut> {
  return async (data) => {
    const args = (truthy(data.tool_input) ? data.tool_input : {}) as Json;
    const file = args.file_path || args.notebook_path;
    if (WRITES.split("|").includes(String(data.tool_name)) && file) beforeWrite(String(file));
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
): (data: HookData) => Promise<HookOut> {
  return async (data) => {
    const said = await crew.stop(data);
    if (truthy(said)) return said;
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

export const SNIPPET = 400;

const INPUT_TOKENS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];

/** A run's own cost, from its session's total and what the session had cost before it. */
function since(total: number, spent: number): number {
  return total >= spent ? total - spent : total; // a total below the past: not resumed
}

/** The parts of the SDK's messages that a trace reads, as plain JSON (any at the boundary). */
interface StreamBody {
  type?: string;
  message?: { usage?: Json };
  content_block?: { type?: string; name?: string; id?: string };
  delta?: { type?: string; text?: string; partial_json?: string };
}
interface Block {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Json;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}
interface ResultBody {
  subtype: string;
  is_error: boolean;
  session_id: string;
  result?: string;
  errors?: string[];
  total_cost_usd?: number;
  usage?: unknown;
  structured_output?: unknown;
  duration_ms: number;
}

/**
 * `hidden` (kept across one run's messages) collects the tool calls whose result is
 * not shown either.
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
  if (message.type === "stream_event") {
    const ev = message.event as unknown as StreamBody;
    if (ev.type === "content_block_start") {
      // New live line: `input={"start": True}`; a tool call streams its JSON into it.
      const cb = ev.content_block ?? {};
      const tool = cb.type === "tool_use" ? unprefixed(cb.name ?? "") : null;
      trace(
        newTraceEvent({
          kind: "delta",
          text: "",
          tool,
          input: { start: true },
          call: cb.id ?? null,
          parent,
        }),
      );
    } else if (ev.type === "content_block_delta") {
      // A tool call's arguments stream as JSON pieces: `input={"json": True}`.
      const d = ev.delta as NonNullable<StreamBody["delta"]>;
      if (d.type === "text_delta" && d.text) {
        trace(newTraceEvent({ kind: "delta", text: d.text, parent }));
      } else if (d.partial_json) {
        trace(
          newTraceEvent({ kind: "delta", text: d.partial_json, input: { json: true }, parent }),
        );
      }
    }
  } else if (message.type === "assistant") {
    for (const block of message.message.content as unknown as Block[]) {
      if (block.type === "text" && (block.text ?? "").trim()) {
        trace(newTraceEvent({ kind: "text", text: block.text as string, parent }));
      } else if (block.type === "tool_use" && block.name === "StructuredOutput") {
        hidden.add(block.id as string); // the SDK's own final-answer call; "result" covers it
      } else if (block.type === "tool_use") {
        const input = block.input ?? {};
        trace(
          newTraceEvent({
            kind: "tool_use",
            text: summarize(input),
            tool: unprefixed(block.name as string),
            input,
            call: block.id as string,
            parent,
          }),
        );
      }
    }
  } else if (message.type === "user" && Array.isArray(message.message.content)) {
    const raw = message.tool_use_result;
    const meta =
      typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Json) : {};
    const diffText = diff(meta);
    if (diffText !== null) {
      trace(newTraceEvent({ kind: "diff", text: diffText, input: meta, parent }));
      return;
    }
    // An Agent call launched in the background returns at once; its real end is a `task`.
    const launched = truthy(meta.isAsync) ? { async: true } : {};
    for (const block of message.message.content as unknown as Block[]) {
      if (block.type === "tool_result" && !hidden.has(block.tool_use_id as string)) {
        const c = block.content;
        const text =
          typeof c === "string"
            ? c
            : (Array.isArray(c) ? c : [])
                .map((p: Json) => pyStr(truthy(p) && "text" in p ? p.text : p))
                .join("\n");
        const failed = block.is_error ? { is_error: true } : {};
        const input = { ...launched, ...failed };
        trace(
          newTraceEvent({
            kind: "tool_result",
            text: text.slice(0, SNIPPET),
            input: Object.keys(input).length > 0 ? input : null,
            call: block.tool_use_id as string,
            parent,
          }),
        );
      }
    }
  } else if (
    message.type === "system" &&
    (message.subtype === "task_started" ||
      message.subtype === "task_progress" ||
      message.subtype === "task_notification")
  ) {
    // Subagent lifecycle: id = the Agent tool call it belongs to.
    const m = message as {
      status?: string;
      summary?: string;
      description?: string;
      last_tool_name?: string;
      usage?: Json;
      tool_use_id?: string;
    };
    const status = m.status ?? "running";
    // Python's summary is only on the notification; progress and start show `description`.
    const text =
      (message.subtype === "task_notification" ? m.summary : "") || (m.description ?? "");
    let info: Json = { status, last_tool: m.last_tool_name ?? null };
    if (truthy(m.usage)) info = { ...info, ...m.usage }; // tokens/tool_uses/duration_ms per subagent
    trace(newTraceEvent({ kind: "task", text, input: info, call: m.tool_use_id ?? null }));
  } else if (message.type === "result") {
    // Free-text replies were already streamed as `text`; structured output, an error,
    // or (chat/lobby) the turn's cost is what remains.
    const m = message as unknown as ResultBody;
    const u = (m.usage ?? {}) as Json;
    const tokens = Object.entries(u)
      .filter(([k, v]) => k.endsWith("_tokens") && Number.isInteger(v))
      .reduce((sum, [, v]) => sum + (v as number), 0);
    const cost = {
      cost_usd: since(m.total_cost_usd || 0, spent),
      tokens,
      duration_ms: m.duration_ms,
      context_tokens: context, // last call's prompt: what an editor shows as used
      output_tokens: num(u.output_tokens),
      is_error: m.is_error,
    };
    if (truthy(m.structured_output)) {
      trace(newTraceEvent({ kind: "result", text: describe(m.structured_output), input: cost }));
    } else if (m.is_error) {
      trace(newTraceEvent({ kind: "result", text: m.result || m.subtype, input: cost }));
    } else {
      trace(newTraceEvent({ kind: "result", text: costLine(cost), input: cost }));
    }
  } else if (message.type === "rate_limit_event") {
    // camelCase in the TS SDK; the trace keeps the names hrstcrew wrote.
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

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/**
 * Unified diff from Claude Code's Edit/Write result (`structuredPatch` hunks).
 * A fresh Write has no hunks, so show its whole content as added lines.
 */
function diff(result: Json): string | null {
  if (!("structuredPatch" in result)) return null;
  const file = "filePath" in result ? pyStr(result.filePath) : "?";
  let hunks = (result.structuredPatch ?? []) as Hunk[];
  if (hunks.length === 0 && (result.originalFile ?? null) === null && "content" in result) {
    const body = splitlines(String(result.content));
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

/** Scripted brain for tests: returns results in order, records every request. */
export class FakeBrain extends Brain {
  private readonly results: BrainResult[];
  readonly requests: BrainRequest[] = [];

  constructor(...results: BrainResult[]) {
    super();
    this.results = results;
  }

  override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
    this.requests.push(request);
    const result = this.results.shift();
    if (result === undefined) throw new BrainError("FakeBrain: no scripted result left");
    if (trace) {
      trace(
        newTraceEvent({
          kind: "result",
          text: result.text || pyStr(result.structured),
        }),
      );
    }
    return result;
  }
}

/** `$0.040  1.2k tok  3s`: Python's `:.3f`, `:.1f` and `//`. */
export function costLine(c: { cost_usd: number; tokens: number; duration_ms: number }): string {
  const cost = pyRound(c.cost_usd, 3).toFixed(3);
  const tokens = pyRound(c.tokens / 1000, 1).toFixed(1);
  return `$${cost}  ${tokens}k tok  ${Math.floor(c.duration_ms / 1000)}s`;
}
