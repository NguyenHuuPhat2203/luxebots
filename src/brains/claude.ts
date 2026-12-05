/**
 * Claude as a model provider: an adapter over @anthropic-ai/claude-agent-sdk, the hooks it
 * runs (budget, crew, undo, stop), the in-process MCP server that lends it the harness's
 * tools, and the reading of its messages into trace lines.
 */
import { randomUUID, type UUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  AgentDefinition,
  CanUseTool,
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
import type {
  BrainRequest,
  BrainResult,
  HarnessTool,
  Image,
  ShellWatch,
  Steer,
  Trace,
  Ttl,
  Usage,
  WebWatch,
} from "../core/domain.ts";
import {
  describe,
  EXEC_TOOLS,
  FILE_WRITERS,
  INSTRUCTION,
  needsApproval,
  newTraceEvent,
} from "../core/domain.ts";
import { home, memoryDir } from "../core/home.ts";
import { type McpConfig, RESERVED } from "../core/mcp.ts";
import { gitGuard } from "../repo/git_guard.ts";
import { viewOf } from "../repo/widgets.ts";
import { abortError, Event } from "../std/aio.ts";
import {
  errorText,
  type Json,
  pyStr,
  readJson,
  relativeTo,
  resolveReal,
  splitLines,
} from "../std/compat.ts";
import { Brain, BrainError, clipText, resultEvent, runCost, SNIPPET } from "./brain.ts";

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

const SERVER = RESERVED;

/** `name` without the prefix Claude Code gives our MCP server's tools. */
function unprefixed(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

/**
 * The in-process MCP server for `fns`: `tools/list` returns each `HarnessTool.schema` (JSON
 * Schema) as it is, `tools/call` validates the arguments against it and runs the handler.
 * A call of a tool that `writes` a file (an editor's file tools) hands that file to
 * `beforeWrite` first, as the PreToolUse hook does for Claude Code's own (`keep`): its text
 * refuses the call, which then never reaches the handler. One that runs a `shell` command (the
 * editor's terminal) is wrapped in `watch.before` and `after`, as the Bash hooks do. One that
 * `keeps` something (a fact, a skill) is put to `ask` first, as tier `keep`: its text refuses it.
 * A handler that throws, bad arguments and an unknown tool all come back as error results
 * for the model. The TS SDK's `createSdkMcpServer` wants Zod, so the
 * server is built by hand; the SDK only needs `{type: "sdk", name, instance}` with an
 * `instance.connect(transport)`.
 */
export function sdkServer(
  fns: readonly HarnessTool[],
  beforeWrite: ((path: string) => string | null) | null = null,
  watch: ShellWatch | null = null,
  ask: BrainRequest["can_use_tool"] = null,
): McpSdkServerConfigWithInstance {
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
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const f = byName.get(request.params.name);
    if (f === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `Tool '${request.params.name}' not found`);
    }
    const args = request.params.arguments ?? {};
    try {
      const checked = validator.getValidator(f.schema)(args);
      if (!checked.valid) return failed(`Invalid arguments for ${f.name}: ${checked.errorMessage}`);
      const unkept = f.keeps && ask !== null ? await ask(f.name, args, signal, "keep") : null;
      if (unkept !== null) return failed(unkept);
      const file = f.writes?.(args) ?? null;
      const refused = file !== null && beforeWrite !== null ? beforeWrite(file) : null;
      if (refused !== null) return failed(refused);
      const background = watch !== null ? f.shell?.(args) : undefined; // undefined: no shell command
      const id = randomUUID();
      if (watch !== null && background !== undefined) await watch.before(id, background);
      let ran = false; // a call that throws ran no command: its window closes now, even a background one's
      try {
        const text = await f.handler(args);
        ran = true;
        return { content: [{ type: "text" as const, text }] };
      } finally {
        if (watch !== null && background !== undefined) await watch.after(id, !ran);
      }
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
}) => AsyncIterable<SDKMessage> & {
  close?(): void;
  /** stops one subagent task; the SDK's `Query` has it, a test's fake need not */
  stopTask?(taskId: string): Promise<void>;
};

interface ClaudeBrainOptions {
  sandbox?: boolean;
  env?: Record<string, string>;
  disk?: boolean;
  ledger?: string | null;
  query?: QueryFn;
  mcp?: McpConfig;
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
    this.totals = file === null ? {} : readJson<Record<string, number>>(file, {});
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
  private readonly mcp: McpConfig | null;

  /**
   * `sandbox: false` while testing features on native Windows (Claude Code's
   * sandbox needs bubblewrap/seatbelt). Flip to true on the Linux/WSL2 host.
   * `env` is merged into the `claude` subprocess env, e.g. `CLAUDE_CONFIG_DIR`. Held by
   * reference: `ClaudeAuth.env` changes (API key set/cleared) apply to the next run.
   * `disk: false` (company server): no run, whatever it asks for, gets a tool that reads,
   * writes or runs on this machine; agents work through the tools an editor lends.
   * `ledger`: file keeping what each session has cost so far (null: this process only).
   * `query`: the SDK's `query`; a test passes its own. `mcp`: the owner's MCP servers, handed
   * to the runs that ask for them (`BrainRequest.mcp`); never on a company server.
   */
  constructor(init: ClaudeBrainOptions = {}) {
    super();
    this.sandbox = init.sandbox ?? false;
    this.env = init.env ?? {};
    this.denied = init.disk === false ? DISK : [];
    this.ledger = new Ledger(init.ledger ?? null);
    this.query = init.query ?? sdkQuery;
    this.mcp = init.disk === false ? null : (init.mcp ?? null);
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
    // the owner's MCP servers of this run: their tools execute, as `isOwnerMcp` says
    const owned = request.mcp !== null && this.mcp !== null ? this.mcp.forRun(request.mcp) : {};
    const servers = Object.keys(owned);
    // What the repo itself says (CLAUDE.md, `.claude/` settings, hooks, agents, skills) counts
    // only in a repo its human trusts.
    const own = cc && request.trusted;
    const skills = own ? repoSkills(request.cwd) : []; // [] hides the CLI's bundled ones
    // Claude Code's auto memory is the notes of the owner's own turns: a turn someone else
    // asked for (`read_root`) neither reads nor writes them.
    const notes = cc && request.read_root === null ? memoryDir(request.cwd) : null;
    const subagents: Record<string, AgentDefinition> = {};
    for (const s of request.subagents) {
      subagents[s.name] = {
        description: s.description,
        prompt: s.prompt,
        ...(s.model !== null ? { model: s.model } : {}),
        ...(s.effort !== null ? { effort: s.effort } : {}),
        tools: s.tools.map((t) => (fns.has(t) ? `${MCP_PREFIX}${t}` : t)),
      };
    }
    const hooks: Partial<
      Record<
        "PostToolUse" | "PostToolUseFailure" | "PermissionDenied" | "PreToolUse" | "Stop",
        HookCallbackMatcher[]
      >
    > = {
      PostToolUse: [{ hooks: [budget.hook, crew.tool] }],
      // Checks a `before_stop` runs take their time: the default is 60 s.
      Stop: [{ hooks: [stop(crew, request.before_stop)], timeout: 3600 }],
    };
    // Where the file tools may go comes first: a write the fence refuses is never kept for an undo.
    const fenced = strict(fence(request.cwd, request.read_root, notes));
    const writes = request.before_write !== null ? keep(request.before_write) : null;
    const pre: HookCallbackMatcher[] = [
      { matcher: READS, hooks: [fenced] },
      { matcher: WRITES, hooks: [writes !== null ? chain(fenced, writes) : fenced] },
      { matcher: COMMANDS, hooks: [strict(gitBefore)] },
    ];
    // Under `yolo` nothing is asked ahead of time, yet the handler hears of each call that
    // executes: it may have a reason of its own to ask (its chat has read the web).
    const heard =
      request.approval === "yolo" && request.can_use_tool !== null
        ? strict(gate(request.can_use_tool))
        : null;
    if (request.watch_shell !== null) {
      const shell = shellHooks(request.watch_shell);
      const done = { matcher: SHELL, hooks: [shell.done] };
      // a command the handler refuses is never watched
      const start = heard !== null ? chain(heard, shell.start) : shell.start;
      pre.push({ matcher: SHELL, hooks: [start], timeout: ASK_S });
      hooks.PostToolUse = [...(hooks.PostToolUse ?? []), done];
      hooks.PostToolUseFailure = [done];
      hooks.PermissionDenied = [done]; // a call that will not run is over too
    } else if (heard !== null) {
      pre.push({ matcher: SHELL, hooks: [heard], timeout: ASK_S });
    }
    if (heard !== null) pre.push({ matcher: SPAWNS, hooks: [heard], timeout: ASK_S });
    if (heard !== null && servers.length > 0) {
      pre.push({ matcher: `^mcp__(${servers.join("|")})__`, hooks: [heard], timeout: ASK_S });
    }
    pre.push({ matcher: WEB, hooks: [strict(webBefore(request.web))], timeout: ASK_S });
    if (request.web !== null) {
      hooks.PostToolUse = [
        ...(hooks.PostToolUse ?? []),
        { matcher: WEB, hooks: [webAfter(request.web)] },
      ];
    }
    hooks.PreToolUse = pre;
    // Asked calls are the ones the mode does not allow ahead of time: they reach `canUseTool`.
    // `always-ask` also leaves file edits to it (`default` mode); `exec` keeps `acceptEdits`.
    const ask = request.approval !== "yolo" ? request.can_use_tool : null;
    // A lent tool that writes a file (an editor's edit tools) is asked about as Edit is.
    const lentWriters = new Set(
      ask !== null && request.approval === "always-ask"
        ? request.functions.filter((f) => f.writes !== null).map((f) => `${MCP_PREFIX}${f.name}`)
        : [],
    );
    return {
      env: this.processEnv(request),
      // Claude Code's own prompt (tool use, scope, verifying work) with ours after it.
      systemPrompt: cc
        ? { type: "preset", preset: "claude_code", append: request.system_prompt }
        : request.system_prompt,
      cwd: request.cwd,
      resume: request.session_id ?? undefined,
      ...(copies(request)
        ? { forkSession: true, resumeSessionAt: request.fork?.at ?? undefined }
        : {}),
      tools: [...request.tools, ...(skills.length > 0 ? ["Skill"] : [])],
      allowedTools: [
        ...request.tools.filter((t) => ask === null || !needsApproval(request.approval, t)),
        ...request.functions
          .map((f) => `${MCP_PREFIX}${f.name}`)
          .filter((t) => !lentWriters.has(t)),
        // asked ones reach `canUseTool`; without it nothing could allow them
        ...(ask === null ? servers.map((n) => `mcp__${n}`) : []),
      ],
      agents: Object.keys(subagents).length > 0 ? subagents : undefined,
      mcpServers: {
        ...owned,
        ...(request.functions.length > 0
          ? {
              [SERVER]: sdkServer(
                request.functions,
                request.before_write,
                request.watch_shell,
                request.can_use_tool,
              ),
            }
          : {}),
      },
      // env and headers stay off the command line, where other accounts could read them
      mcpServersDelivery: servers.length > 0 ? "initialize" : undefined,
      permissionMode: ask !== null && request.approval === "always-ask" ? "default" : "acceptEdits",
      canUseTool: ask === null ? undefined : permit(ask, request.watch_shell, lentWriters),
      maxTurns: request.max_calls + Math.floor(request.max_calls / 2), // hard stop: 1.5x the budget
      hooks:
        request.tools.length > 0 || request.functions.length > 0 || servers.length > 0
          ? hooks
          : undefined,
      includePartialMessages: trace !== undefined,
      maxBudgetUsd: spent + request.max_budget_usd,
      outputFormat:
        request.output_schema !== null && truthy(request.output_schema)
          ? { type: "json_schema", schema: request.output_schema }
          : undefined,
      model: request.model,
      effort: request.effort,
      // The repo's CLAUDE.md and .claude/ (rules, hooks, agents, skills); never the
      // user's own ~/.claude (the isolated CLAUDE_CONFIG_DIR is luxebots's).
      settingSources: own ? ["project"] : [],
      skills,
      // Agents never commit: Claude Code's commit/PR instructions and git snapshot out.
      // Their auto memory goes to the project's state folder, where the human reads it.
      // The login's claude.ai connectors (its meetings, docs, stores) never reach an agent: it
      // has only the tools it is given, and a guest in a chat app is a stranger.
      settings: {
        disableClaudeAiConnectors: true,
        ...(cc ? { includeGitInstructions: false } : {}),
        ...(notes !== null ? { autoMemoryDirectory: notes } : { autoMemoryEnabled: false }),
      },
      disallowedTools: [
        ...request.sandbox.denied_commands,
        ...this.denied,
        ...(request.read_root !== null ? sealed(request.cwd) : []),
      ],
      sandbox: this.sandbox
        ? {
            enabled: true,
            failIfUnavailable: true, // never silently fall back to unsandboxed
            allowUnsandboxedCommands: false, // no dangerouslyDisableSandbox retry
            autoAllowBashIfSandboxed: ask === null, // asked: the sandbox does not allow a command ahead of the human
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
    const budget = new Budget(request.max_calls);
    const crew = new Crew(request.after_edits);
    // a copy is a session of its own: Claude Code counts its cost from nothing (unlike a resumed one)
    const start = copies(request) ? 0 : this.ledger.get(request.session_id);
    let spent = start;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw abortError(signal);
    signal?.addEventListener("abort", abort, { once: true });
    const done = new Event(); // a result is in: follow-ups typed later are the next turn's
    const reads: Reads = { sent: new Map(), frame: null, started: false };
    let result: BrainResult | null = null;
    let context = 0; // input tokens of the latest top-level model call = the context in use
    let tail: string | null = null; // the main conversation's last message: where a copy of the session can be taken
    const hidden = new Set<string>(); // ids of the SDK's own StructuredOutput calls
    const calls = newRunTrace(); // what the trace remembers between this run's messages
    const stream = this.query({
      prompt: prompt(request, done, reads),
      options: this.options(request, trace, spent, budget, crew, controller),
    });
    // the caller may stop one subagent while the run is live; a fake query without it refuses
    request.on_control?.({
      stopTask: async (id) => {
        if (stream.stopTask === undefined) throw new BrainError("this query cannot stop a task");
        await stream.stopTask(id);
      },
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
        if (trace) traceMessage(message, trace, context, hidden, spent, calls);
        if (message.type === "assistant") {
          if (message.parent_tool_use_id === null && message.error === undefined)
            tail = message.uuid;
          // The model has read these follow-ups: tell their owner, once. A frame that carries the
          // list of consumed uuids (the first of a turn) says exactly which. One without it, from
          // the main agent, counts what was yielded while an earlier API message was being
          // written: the model sees input folded in at its next request, so a later frame of the
          // message that was running then proves nothing, and the first of the next does. One
          // yielded before any frame waits for the second message.
          const main = message.parent_tool_use_id === null;
          if (main && !reads.started) {
            reads.started = true;
            request.on_delivered?.(INSTRUCTION);
          }
          const listed = message.user_message_uuids;
          for (const [uuid, s] of reads.sent) {
            const read = listed
              ? listed.includes(uuid)
              : main && s.frame !== null && s.frame !== message.message.id;
            if (read) {
              reads.sent.delete(uuid);
              request.on_delivered?.(s.id);
            } else if (main && s.frame === null) {
              s.frame = message.message.id;
            }
          }
          if (main) reads.frame = message.message.id;
        }
        if (message.type === "result") {
          done.set();
          result = { ...toResult(message, start, context), tail };
          spent = message.total_cost_usd;
          this.ledger.set(message.session_id, spent);
        }
      }
    } finally {
      done.set(); // the follow-up stream ends with the run
      request.on_control?.(null);
      signal?.removeEventListener("abort", abort);
      stream.close?.();
    }
    if (signal?.aborted) throw abortError(signal);
    if (result === null) throw new BrainError("claude exited without a ResultMessage");
    return result;
  }
}

/** The request resumes a copy of its session (`BrainRequest.fork`): it needs a session to copy. */
function copies(request: BrainRequest): boolean {
  return request.fork !== null && request.session_id !== null;
}

function toResult(
  message: SDKResultMessage,
  spent: number,
  context: number,
): Omit<BrainResult, "tail"> {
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

/** A run's token counts from the API's usage (the run's total) -> `BrainResult.usage`. */
function usage(u: NonNullableUsage, context: number): Usage {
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
function promptTokens(u: {
  input_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): number {
  return u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}

/** The conversation's cache lifetime, for Claude Code (2.1.242 and later). */
function ttl(value: Ttl | null): Record<string, string> {
  return value ? { CLAUDE_CODE_PROMPT_CACHE_TTL: value } : {};
}

// Claude Code's built-ins that touch the machine it runs on (`ClaudeBrain({disk: false})`); a
// page WebFetch opens is fetched from it too (WebSearch runs at the model's provider).
const DISK = [
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Glob",
  "Grep",
  "Bash",
  "WebFetch",
];
// Limits on what a run may spawn. Subagents never spawn their own (Claude Code's default nests 3 deep).
const LIMITS = { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1" };
const WRAP_UP = (n: number) =>
  `You have used your budget of ${n} model calls. Wrap up now: start nothing new, finish` +
  " the step you are on and give your final answer, saying what is left undone.";

/**
 * The soft request budget for one run: once the main agent has made `soft` model
 * calls, its next tool result carries a wrap-up notice, once. The SDK's `maxTurns` at 1.5x stays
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
  readonly hook: HookCallback = async (input) => {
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

  readonly tool: HookCallback = async (input) => {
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

  readonly stop = async (): Promise<HookJSONOutput> => {
    const missing = this.names.filter((n) => !this.spawned.has(n));
    if (!(this.changed && missing.length > 0) || this.told) return {};
    this.told = true;
    return { decision: "block", reason: CREW(missing.join(", ")) };
  };
}

/** A PreToolUse answer that denies the call; `why` is what the model reads. */
function deny(why: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: why,
    },
  };
}

/** `hooks` in order: the first that answers (a denial) is the answer, and the rest do not run. */
function chain(...hooks: HookCallback[]): HookCallback {
  return async (input, id, options) => {
    for (const hook of hooks) {
      const out = await hook(input, id, options);
      if (Object.keys(out).length > 0) return out;
    }
    return {};
  };
}

/**
 * `hook`, a guard: when it throws, the call is denied. The SDK lets a call go ahead when a hook
 * of it fails, which a guard must never do.
 */
function strict(hook: HookCallback): HookCallback {
  return async (input, id, options) => {
    try {
      return await hook(input, id, options);
    } catch (e) {
      return deny(`luxebots could not check this call (${errorText(e)}): it does not run.`);
    }
  };
}

// A hook that may wait for a human gets a time limit no run reaches (`Agent.runS`): the SDK lets
// a call go ahead when its hook runs out of time. `answered` refuses on its own a minute earlier.
const ASK_S = 24 * 60 * 60;
const NOBODY = "nobody answered in time: it does not run.";

/** What `ask` answers, or a refusal once it has waited almost `ASK_S` (its wait is then stopped). */
async function answered(
  ask: (signal: AbortSignal) => Promise<string | null>,
  signal: AbortSignal,
): Promise<string | null> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), (ASK_S - 60) * 1000);
  const gaveUp = Promise.withResolvers<string>();
  late.signal.addEventListener("abort", () => gaveUp.resolve(NOBODY), { once: true });
  try {
    return await Promise.race([ask(AbortSignal.any([signal, late.signal])), gaveUp.promise]);
  } finally {
    clearTimeout(timer);
  }
}

const WRITES = "Edit|Write|MultiEdit|NotebookEdit"; // Claude Code's own file tools

/**
 * PreToolUse on Claude Code's file tools: the file a call is about to write goes to
 * `beforeWrite` first, and a text it gives back denies the call (the model reads it). An
 * editor's file tools are harness tools: `sdkServer` does the same for them (`HarnessTool.writes`).
 */
function keep(beforeWrite: (path: string) => string | null): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    const file = args.file_path || args.notebook_path;
    if (!WRITES.split("|").includes(input.tool_name) || !file) return {};
    const refused = beforeWrite(String(file));
    return refused === null ? {} : deny(refused);
  };
}

const READS = "Read|Grep|Glob"; // Claude Code's own tools that read files

/** A `..` that climbs a folder, anywhere in a glob (`../x`, `a/..`, `{src,..}`). */
const CLIMB = /(^|[\\/{,])\.\.($|[\\/},])/;

/** The folders a glob starts from before its first wildcard: `src/**\/*.ts` -> `src`. */
function globBase(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const wild = parts.findIndex((p) => /[*?[\]{}]/.test(p));
  return (wild < 0 ? parts.slice(0, -1) : parts.slice(0, wild)).join("/");
}

/**
 * PreToolUse on Claude Code's file tools (a subagent's too): where a run's files may be. A
 * denial says why, for the model.
 * - luxebots's own state (`home()`: tokens, logins, every chat) is closed to all of them, but
 *   for `notes`, the run's own auto memory.
 * - A write lands inside the repo (`cwd`) or in `notes`: what the change of a turn does not
 *   hold, no human would see.
 * - With `readRoot` (someone other than the owner asked) a read stays inside it: a path that is
 *   absolute, starts with `~`, climbs out with `..` or follows a link out is refused.
 */
function fence(cwd: string, readRoot: string | null, notes: string | null): HookCallback {
  const repo = resolveReal(cwd);
  const root = readRoot === null ? null : resolveReal(readRoot);
  const state = resolveReal(home());
  const kept = notes === null ? null : resolveReal(notes);
  const within = (dir: string | null, p: string): boolean =>
    dir !== null && relativeTo(dir, p) !== null;
  const stateHoldsRepo = within(state, repo); // a company server's workspace folder
  /** Why a call may not touch `p` (as the tool got it, from `from`), or null. */
  const refusal = (p: string, write: boolean, from = repo): string | null => {
    const full = /^~([\\/]|$)/.test(p) ? path.join(homedir(), p.slice(1)) : path.resolve(from, p);
    const real = resolveReal(full);
    if (within(kept, real)) return null;
    if (within(state, real) && !(stateHoldsRepo && within(repo, real))) {
      return `${p} is luxebots's own state (tokens, logins, other chats): no agent's file tool opens it.`;
    }
    if (write && !within(repo, real)) {
      return `${p} is outside the repo: a file tool writes only inside it. Say what should change there, for its human to do.`;
    }
    if (!write && root !== null && !within(root, real)) {
      return `${p} is outside the repo: in this chat only the repo's own files are read.`;
    }
    return null;
  };
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    const text = (key: string): string => {
      const v = args[key];
      return typeof v === "string" ? v : "";
    };
    let why: string | null = null;
    if (WRITES.split("|").includes(input.tool_name)) {
      const file = text("file_path") || text("notebook_path");
      if (file !== "") why = refusal(file, true);
    } else if (input.tool_name === "Read") {
      if (text("file_path") !== "") why = refusal(text("file_path"), false);
    } else if (input.tool_name === "Grep" || input.tool_name === "Glob") {
      const where = text("path") || ".";
      why = refusal(where, false);
      if (why === null && input.tool_name === "Glob") {
        const pattern = text("pattern");
        why =
          root !== null && CLIMB.test(pattern)
            ? `${pattern} is outside the repo: in this chat only the repo's own files are read.`
            : refusal(globBase(pattern), false, path.resolve(repo, where));
      }
    }
    return why === null ? {} : deny(why);
  };
}

/**
 * Claude Code deny rules that keep luxebots's own state out of what a search of `cwd` walks,
 * when the home lies inside it (the luxebots repo itself): Grep and Glob leave out what a Read
 * rule denies, and they do walk ignored folders. Only for a run that keeps no notes there: a
 * rule has no exception, and the notes are in the home.
 */
function sealed(cwd: string): string[] {
  const rel = relativeTo(resolveReal(cwd), resolveReal(home()));
  return rel === null || rel === "." ? [] : [`Read(${rel}/**)`];
}

/**
 * PreToolUse on what executes, under `yolo`: `ask` hears of the call (see `BrainRequest.approval`),
 * and a text it answers denies it. A subagent's call passes: its spawn was heard.
 */
function gate(ask: NonNullable<BrainRequest["can_use_tool"]>): HookCallback {
  return async (input, _id, { signal }) => {
    if (input.hook_event_name !== "PreToolUse" || input.agent_id !== undefined) return {};
    const why = await answered((s) => ask(input.tool_name, inputOf(input.tool_input), s), signal);
    return why === null ? {} : deny(why);
  };
}

const WEB = "WebSearch|WebFetch"; // Claude Code's web tools

/**
 * The host of `url` when it is this machine or its own network, else null: a name with no dot,
 * `localhost`, `.local` and `.internal` names, and addresses in the loopback, private,
 * link-local and carrier ranges. "" for what is no address at all.
 * ponytail: by name and literal address only; a public name that resolves to a private address
 * passes (Claude Code opens pages over https, which a plain local server does not answer).
 */
export function localHost(url: string): string | null {
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname;
  } catch {
    return "";
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (host === "") return "";
  const v6 = host.startsWith("[") ? host.slice(1, -1) : null;
  if (v6 !== null) {
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (mapped !== null) {
      const [hi, lo] = [Number.parseInt(mapped[1], 16), Number.parseInt(mapped[2], 16)];
      return localHost(`http://${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}/`) === null
        ? null
        : host;
    }
    return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) ? host : null;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const inside =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);
    return inside ? host : null;
  }
  const named =
    !host.includes(".") || /(^|\.)localhost$/.test(host) || /\.(local|internal)$/.test(host);
  return named ? host : null;
}

/**
 * PreToolUse on Claude Code's web tools (a subagent's too). A page on this machine or its own
 * network is never opened: the page is fetched from here, where the owner's own services
 * answer. Then `watch.before`, whose text denies the call.
 */
function webBefore(watch: WebWatch | null): HookCallback {
  return async (input, _id, { signal }) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    if (input.tool_name === "WebFetch") {
      const host = localHost(typeof args.url === "string" ? args.url : "");
      if (host !== null) {
        return deny(
          `${host || "that"} is this machine or its own network: no page is opened there.`,
        );
      }
    }
    if (watch === null) return {};
    const why = await answered((s) => watch.before(input.tool_name, args, s), signal);
    return why === null ? {} : deny(why);
  };
}

/** Every string in `x`, one per line: what a tool's result says, whatever its shape. */
function strings(x: unknown): string {
  if (typeof x === "string") return x;
  if (x === null || typeof x !== "object") return "";
  return Object.values(x).map(strings).filter(Boolean).join("\n");
}

/** PostToolUse on Claude Code's web tools: `watch.after` gets what the call returned. */
function webAfter(watch: WebWatch): HookCallback {
  return async (input) => {
    if (input.hook_event_name === "PostToolUse") {
      watch.after(input.tool_name, strings(input.tool_response));
    }
    return {};
  };
}

const SHELL = "Bash"; // Claude Code's own shell tool
const SPAWNS = [...EXEC_TOOLS].filter((t) => t !== SHELL).join("|"); // what else executes (`tierOf`)
const COMMANDS = "Bash|PowerShell|Monitor"; // Claude Code's tools that run a shell command line

/**
 * PreToolUse on every tool that runs a command line: a line that would write to the repo's git
 * (`gitGuard`) is denied, whichever role or subagent runs it. The `disallowedTools` prefix rules
 * stay as a second layer.
 */
const gitBefore: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const { command } = inputOf(input.tool_input);
  if (typeof command !== "string") return {}; // a Monitor on a socket has none
  const why = gitGuard(command, input.tool_name === "PowerShell" ? "powershell" : "bash");
  return why === null ? {} : deny(why);
};

/**
 * Hooks around Claude Code's Bash: `start` (PreToolUse) opens the watch of the call, `done` (a
 * result, a failure, or a denial) ends it. A command run in the background (`run_in_background`)
 * returns at once: the watch keeps it until the turn ends. A subagent's commands are watched too.
 * An editor's terminal is a harness tool: `sdkServer` does the same for it (`HarnessTool.shell`).
 */
function shellHooks(watch: ShellWatch): { start: HookCallback; done: HookCallback } {
  return {
    start: async (input) => {
      if (input.hook_event_name === "PreToolUse") {
        await watch.before(input.tool_use_id, inputOf(input.tool_input).run_in_background === true);
      }
      return {};
    },
    done: async (input) => {
      // a result keeps a command run in the background watched; a failure or a denial means
      // nothing is running
      if (input.hook_event_name === "PostToolUse") await watch.after(input.tool_use_id);
      else if (
        input.hook_event_name === "PostToolUseFailure" ||
        input.hook_event_name === "PermissionDenied"
      ) {
        await watch.after(input.tool_use_id, true);
      }
      return {};
    },
  };
}

/**
 * The SDK's `canUseTool` over a request's `can_use_tool`. A call of a subagent passes (its
 * spawn was asked, as in omp) and so does a tool of the harness, but one of `lentWriters` (asked
 * about under its own name, as a write); any other waits for the handler's answer: null runs
 * it, a text denies it and is what the model reads. A shell command that is denied will not
 * run: its watch ends.
 */
function permit(
  ask: NonNullable<BrainRequest["can_use_tool"]>,
  watch: ShellWatch | null,
  lentWriters: ReadonlySet<string>,
): CanUseTool {
  return async (tool, input, { signal, agentID, toolUseID }) => {
    const lent = tool.startsWith(MCP_PREFIX);
    let why: string | null = null;
    if (agentID === undefined && lentWriters.has(tool)) {
      why = await ask(tool.slice(MCP_PREFIX.length), input, signal, "write");
    } else if (agentID === undefined && !lent) {
      why = await ask(tool, input, signal);
    }
    if (why !== null && tool === SHELL) await watch?.after(toolUseID, true);
    return why === null
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: why };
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

type UserContent = SDKUserMessage["message"]["content"];

/**
 * What a run knows of the follow-ups it has yielded and the model has not yet been seen to
 * read: by uuid, the sender's id and the API message the main agent was writing when it was
 * yielded (null: none yet). `frame` is the latest such message; `started`: the main agent
 * has answered, so the instruction was read.
 */
interface Reads {
  sent: Map<string, { id: string; frame: string | null }>;
  frame: string | null;
  started: boolean;
}

/**
 * Plain text; or streamed user messages: the instruction (with any images), then each
 * follow-up the human types while the run works, until `done` (its result is in). Claude
 * Code reads one sent during tool calls once they finish; one sent as the run ends starts
 * a turn of its own, in the same run. Each follow-up carries a `uuid` of our own, kept in
 * `reads` with the client's id until an assistant message shows it read (`run`).
 */
function prompt(
  request: BrainRequest,
  done: Event,
  reads: Reads,
): string | AsyncIterable<SDKUserMessage> {
  const more = request.steers;
  if (request.images.length === 0 && more === null) return request.instruction;
  async function* stream(): AsyncGenerator<SDKUserMessage> {
    yield user(blocks(request.instruction, request.images), randomUUID()); // a uuid, so Claude Code stamps its replies with the list
    while (more !== null) {
      // Whichever wait loses is aborted: a cancelled wait for the next message takes none.
      const wait = new AbortController();
      const got: { next?: Steer } = {};
      const next = more(wait.signal).then((f) => {
        got.next = f;
      });
      const end = done.wait(wait.signal);
      next.catch(() => {}); // an aborted wait rejects; the race below already has its outcome
      end.catch(() => {});
      try {
        await Promise.race([next, end]);
      } finally {
        wait.abort();
      }
      const f = got.next;
      if (f === undefined) return; // the run is over: what comes later is the chat's next turn
      const uuid = randomUUID();
      reads.sent.set(uuid, { id: f.id, frame: reads.frame });
      yield user(f.images.length === 0 ? f.text : blocks(f.text, f.images), uuid);
    }
  }
  return stream();
}

/** The images, then the text, as the blocks of one user message. */
function blocks(text: string, images: readonly Image[]): UserContent {
  return [
    ...images.map((i) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: i.media_type, data: i.data },
    })),
    ...(text.trim() === "" ? [] : [{ type: "text" as const, text }]), // the API refuses an empty text block, and one of only whitespace
  ];
}

function user(content: UserContent, uuid?: UUID): SDKUserMessage {
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid };
}

/** A run's own cost, from its session's total and what the session had cost before it. */
function since(total: number, spent: number): number {
  return total >= spent ? total - spent : total; // a total below the past: not resumed
}

// --- The SDK's messages as trace lines ----------------------------------------------------

type Of<T extends SDKMessage["type"]> = Extract<SDKMessage, { type: T }>;
type StreamEvent = Of<"stream_event">["event"];

/**
 * What one run's trace remembers between its messages, so `traceMessage` stays a function of
 * its arguments: a test passes `newRunTrace()` (or nothing).
 */
export interface RunTrace {
  /** tool call -> its tool, when the server saw it start, and a Bash call's command */
  calls: Map<string, { tool: string; t0: number; command?: string }>;
  /** a task's id -> the call it belongs to and what `task_started` said of it (`task_updated` names only the task) */
  tasks: Map<string, { call: string; kind?: Json }>;
  /** an Agent call -> the distinct model requests its subagent made, and its latest prompt's tokens */
  agents: Map<string, { requests: Set<string>; context_tokens: number }>;
  /** where a thinking block began, by the agent that thinks (`""`: the main one) */
  thinking: Map<string, number>;
  now: () => number;
}

export function newRunTrace(now: () => number = () => performance.now()): RunTrace {
  return { calls: new Map(), tasks: new Map(), agents: new Map(), thinking: new Map(), now };
}

const TAILED = new Set(["Bash", "BashOutput", "TaskOutput"]); // what these print last matters most
const STRING_CAP = 8 * 1024; // a string of a tool call's input
const DIFF_LINES = 200;
const DIFF_BYTES = 16 * 1024;

/** `x` with every string in it cut to `STRING_CAP`; a cut one ends in `…`. */
function capStrings(x: unknown): unknown {
  if (typeof x === "string") return x.length > STRING_CAP ? `${x.slice(0, STRING_CAP - 1)}…` : x;
  if (Array.isArray(x)) return x.map(capStrings);
  if (typeof x === "object" && x !== null) {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, capStrings(v)]));
  }
  return x;
}

/** `o` without its undefined values. */
function defined(o: Json): Json {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/**
 * One SDK message as the trace lines it shows. `hidden` and `run` (kept across one run's
 * messages) collect the tool calls whose result is not shown, and what a later line needs of an
 * earlier one: when a call began, which task is whose, how a subagent is doing.
 */
export function traceMessage(
  message: SDKMessage,
  trace: Trace,
  context = 0,
  hidden: Set<string> = new Set(),
  spent = 0,
  run: RunTrace = newRunTrace(),
): void {
  // set inside a subagent run
  const parent = "parent_tool_use_id" in message ? (message.parent_tool_use_id ?? null) : null;
  switch (message.type) {
    case "stream_event":
      traceStream(message.event, trace, parent, run);
      break;
    case "assistant":
      traceAssistant(message, trace, parent, hidden, run);
      break;
    case "user":
      traceUser(message, trace, parent, hidden, run);
      break;
    case "system":
      traceTask(message, trace, run);
      break;
    case "result":
      traceResult(message, trace, context, spent);
      break;
    case "rate_limit_event":
      traceRateLimit(message, trace);
      break;
  }
}

function traceStream(ev: StreamEvent, trace: Trace, parent: string | null, run: RunTrace): void {
  if (ev.type === "content_block_start") {
    // New live line: `input={"start": True}`; a tool call streams its JSON into it.
    const cb = ev.content_block;
    const tool = cb.type === "tool_use" ? unprefixed(cb.name) : null;
    const thinking = cb.type === "thinking";
    if (thinking) run.thinking.set(parent ?? "", run.now());
    trace(
      newTraceEvent({
        kind: "delta",
        text: "",
        tool,
        input: thinking ? { start: true, thinking: true } : { start: true },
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
    } else if (d.type === "thinking_delta" && d.thinking) {
      trace(newTraceEvent({ kind: "delta", text: d.thinking, input: { thinking: true }, parent }));
    }
  }
}

function traceAssistant(
  message: Of<"assistant">,
  trace: Trace,
  parent: string | null,
  hidden: Set<string>,
  run: RunTrace,
): void {
  if (parent !== null) {
    // a subagent's model call (its blocks arrive as messages of one id): the Agent row counts them
    const seen = run.agents.get(parent) ?? { requests: new Set<string>(), context_tokens: 0 };
    seen.requests.add(message.message.id);
    const u = message.message.usage;
    if (u) seen.context_tokens = promptTokens(u);
    run.agents.set(parent, seen);
  }
  for (const block of message.message.content) {
    if (block.type === "text" && block.text.trim()) {
      trace(newTraceEvent({ kind: "text", text: block.text, parent }));
    } else if (block.type === "thinking" || block.type === "redacted_thinking") {
      const t0 = run.thinking.get(parent ?? "");
      run.thinking.delete(parent ?? "");
      const redacted = block.type === "redacted_thinking";
      const input = redacted
        ? { thinking: true, redacted: true }
        : defined({
            thinking: true,
            duration_ms: t0 === undefined ? undefined : Math.round(run.now() - t0),
          });
      const text = block.type === "thinking" ? String(capStrings(block.thinking)) : "";
      trace(newTraceEvent({ kind: "text", text, input, parent }));
    } else if (block.type === "tool_use" && block.name === "StructuredOutput") {
      hidden.add(block.id); // the SDK's own final-answer call; "result" covers it
    } else if (block.type === "tool_use") {
      const raw = inputOf(block.input);
      const input = inputOf(capStrings(raw));
      const tool = unprefixed(block.name);
      const command = typeof raw.command === "string" ? { command: raw.command } : {};
      run.calls.set(block.id, { tool, t0: run.now(), ...command });
      trace(
        newTraceEvent({
          kind: "tool_use",
          text: summarize(input),
          tool,
          input,
          call: block.id,
          parent,
        }),
      );
    }
  }
}

/** The call's tool, its Bash command and how long it took (server clock); forgets it. */
function finished(
  run: RunTrace,
  call: string | null,
): { tool?: string; command?: string; duration_ms?: number } {
  const c = call === null ? undefined : run.calls.get(call);
  if (call === null || c === undefined) return {};
  run.calls.delete(call);
  return { tool: c.tool, command: c.command, duration_ms: Math.round(run.now() - c.t0) };
}

/** A subagent's request count and context, for the lines of its Agent call. */
function agentStats(run: RunTrace, call: string | null): Json {
  const a = call === null ? undefined : run.agents.get(call);
  return a ? { requests: a.requests.size, context_tokens: a.context_tokens } : {};
}

/** What a tool's own result (`tool_use_result`) says, by its shape: a body to show instead of the model's text, and fields. */
function fieldsOf(meta: Json): { text?: string; fields: Json } {
  const file = inputOf(meta.file);
  if (meta.type === "text" && typeof file.content === "string") {
    return {
      text: file.content, // no line numbers, unlike what the model reads
      fields: {
        from_line: file.startLine,
        lines: file.numLines,
        total: file.totalLines,
        ...(file.truncatedByTokenCap ? { truncated: true } : {}),
      },
    };
  }
  if (meta.type === "image" && "file" in meta) return { text: "", fields: { image: true } };
  if ("filenames" in meta && "numFiles" in meta) {
    if ("truncated" in meta) {
      return { fields: { files: meta.numFiles, ...(meta.truncated ? { truncated: true } : {}) } };
    }
    return {
      fields: {
        files: meta.numFiles,
        matches: meta.numMatches ?? meta.numLines ?? meta.numFiles,
        ...(meta.appliedLimit != null ? { truncated: true } : {}),
      },
    };
  }
  if (typeof meta.code === "number" && "bytes" in meta && "url" in meta) {
    return { fields: { http_status: meta.code, bytes: meta.bytes, url: meta.url } };
  }
  if (Array.isArray(meta.results) && "durationSeconds" in meta) {
    const sources = meta.results
      .flatMap((r) => inputOf(r).content)
      .filter((h): h is Json => typeof h === "object" && h !== null)
      .map((h) => ({ title: pyStr(h.title ?? ""), url: pyStr(h.url ?? "") }))
      .slice(0, 8);
    return { fields: { sources } };
  }
  if ("stdout" in meta && "interrupted" in meta) {
    return {
      fields: {
        ...(meta.interrupted ? { interrupted: true } : {}),
        timed_out_ms: meta.timedOutAfterMs,
        background_id: meta.backgroundTaskId,
        exit_note: meta.returnCodeInterpretation,
      },
    };
  }
  if ("totalToolUseCount" in meta || "resolvedModel" in meta) {
    return {
      fields: {
        tool_uses: meta.totalToolUseCount,
        total_tokens: meta.totalTokens,
        ...(meta.totalDurationMs === undefined ? {} : { duration_ms: meta.totalDurationMs }), // a background launch has none: keep the call's time
        model: meta.resolvedModel,
      },
    };
  }
  return { fields: {} };
}

function traceUser(
  message: Of<"user">,
  trace: Trace,
  parent: string | null,
  hidden: Set<string>,
  run: RunTrace,
): void {
  const blocks = message.message.content;
  if (!Array.isArray(blocks)) return;
  const meta = inputOf(message.tool_use_result);
  const patch = diff(meta);
  if (patch !== null) {
    let call: string | null = null;
    for (const block of blocks) if (block.type === "tool_result") call ??= block.tool_use_id;
    const { tool, duration_ms } = finished(run, call);
    const { text, ...cut } = clipText(patch.text, "head", DIFF_LINES, DIFF_BYTES);
    const { file, add, del, create } = patch;
    const input = defined({
      file,
      add,
      del,
      create: create ? true : undefined,
      ...cut,
      duration_ms,
    });
    trace(newTraceEvent({ kind: "diff", text, input, call, parent, tool: tool ?? null }));
    return;
  }
  // An Agent call launched in the background returns at once; its real end is a `task`.
  const launched = truthy(meta.isAsync) ? { async: true } : {};
  for (const block of blocks) {
    if (block.type === "tool_result" && !hidden.has(block.tool_use_id)) {
      const call = block.tool_use_id;
      const c = block.content;
      const said =
        typeof c === "string"
          ? c
          : (c ?? [])
              .map((p) => ("text" in p ? p.text : ""))
              .filter(Boolean)
              .join("\n");
      const { tool, command, duration_ms } = finished(run, call);
      const own = fieldsOf(meta);
      const whole = own.text ?? said;
      const cut = clipText(whole, tool !== undefined && TAILED.has(tool) ? "tail" : "head");
      const failed = block.is_error ? { is_error: true } : {};
      const { text, ...clip } = cut;
      // what a known CLI's output says, read from all of it, not the part the log keeps
      const view = tool === "Bash" && command !== undefined ? viewOf(command, whole) : null;
      const input = defined({
        ...launched,
        ...failed,
        duration_ms,
        ...own.fields,
        ...agentStats(run, call),
        ...clip,
        view: view ?? undefined,
      });
      trace(
        newTraceEvent({
          kind: "tool_result",
          text,
          tool: tool ?? null,
          input: Object.keys(input).length > 0 ? input : null,
          call,
          parent,
        }),
      );
    }
  }
}

/** Subagent lifecycle: id = the Agent tool call it belongs to. */
function traceTask(message: Of<"system">, trace: Trace, run: RunTrace): void {
  if (message.subtype === "task_updated") {
    // names the task only; a killed or paused one has no other word
    const known = run.tasks.get(message.task_id);
    const call = known?.call ?? null;
    const { status, description } = message.patch;
    if (call === null || !status) return;
    trace(
      newTraceEvent({
        kind: "task",
        text: description ?? "",
        input: { status, task_id: message.task_id, ...known?.kind, ...agentStats(run, call) },
        call,
      }),
    );
    return;
  }
  if (
    message.subtype !== "task_started" &&
    message.subtype !== "task_progress" &&
    message.subtype !== "task_notification"
  ) {
    return;
  }
  const call = message.tool_use_id ?? null;
  if (call !== null) {
    const said =
      message.subtype === "task_started" ? defined({ task_type: message.task_type }) : undefined;
    run.tasks.set(message.task_id, { call, kind: said ?? run.tasks.get(message.task_id)?.kind });
  }
  const kind = run.tasks.get(message.task_id)?.kind;
  const notification = message.subtype === "task_notification";
  const status = notification ? message.status : "running";
  // The notification's and a progress line's own summary, else what the task is for.
  const text =
    message.subtype === "task_notification"
      ? message.summary
      : message.subtype === "task_progress"
        ? (message.summary ?? message.description)
        : message.description;
  const last_tool = message.subtype === "task_progress" ? (message.last_tool_name ?? null) : null;
  let info: Json = { status, task_id: message.task_id, last_tool, ...kind };
  if ("usage" in message && message.usage) info = { ...info, ...message.usage }; // tokens/tool_uses/duration_ms per subagent
  trace(newTraceEvent({ kind: "task", text, input: { ...info, ...agentStats(run, call) }, call }));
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
    Math.max(0, ...Object.values(m.modelUsage ?? {}).map((u) => u.contextWindow)),
  );
  const structured = m.subtype === "success" ? m.structured_output : undefined;
  let shown: string | null = null;
  if (truthy(structured)) shown = describe(structured);
  else if (m.is_error) shown = (m.subtype === "success" ? m.result : "") || m.subtype;
  trace(resultEvent(cost, shown));
}

/** camelCase in the TS SDK; the trace keeps its own snake_case field names. */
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
  if (Array.isArray(toolInput.todos)) return `${toolInput.todos.length} todos`;
  for (const key of [
    "file_path",
    "filePath",
    "pattern", // Grep and Glob: what they look for, before where
    "path",
    "url",
    "query",
    "command",
    "notebook_path",
  ]) {
    if (key in toolInput) return pyStr(toolInput[key]);
  }
  return pyStr(toolInput).slice(0, SNIPPET);
}

/**
 * The change of a file tool's result as a unified diff, and what it counts: Claude Code's
 * Edit/Write (`structuredPatch` hunks; a fresh Write has none, so its whole content shows as
 * added lines) or NotebookEdit (a cell's old and new source).
 */
function diff(
  meta: Json,
): { file: string; text: string; add: number; del: number; create: boolean } | null {
  if ("structuredPatch" in meta) {
    const result = meta as unknown as FileEditOutput | FileWriteOutput; // boundary: `tool_use_result` is unknown
    const file = result.filePath;
    let hunks = result.structuredPatch;
    const create = result.originalFile === null;
    if (hunks.length === 0 && create && "content" in result) {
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
    let add = 0;
    let del = 0;
    for (const h of hunks) {
      out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
      out.push(...h.lines);
      for (const line of h.lines) {
        if (line.startsWith("+")) add++;
        else if (line.startsWith("-")) del++;
      }
    }
    return { file, text: out.join("\n"), add, del, create };
  }
  if (typeof meta.notebook_path === "string" && "new_source" in meta && !meta.error) {
    const file = meta.notebook_path;
    const old = typeof meta.old_source === "string" ? splitLines(meta.old_source) : [];
    const now = splitLines(pyStr(meta.new_source));
    const text = [
      `--- ${file}`,
      `+++ ${file}`,
      `@@ -${old.length > 0 ? 1 : 0},${old.length} +${now.length > 0 ? 1 : 0},${now.length} @@`,
      ...old.map((line) => `-${line}`),
      ...now.map((line) => `+${line}`),
    ].join("\n");
    return { file, text, add: now.length, del: old.length, create: false };
  }
  return null;
}
