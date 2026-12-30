/**
 * Claude as a model provider: an adapter over @anthropic-ai/claude-agent-sdk. It builds a run's
 * options and reads its messages; the hooks (`claude_hooks.ts`), the in-process MCP server
 * (`claude_sdk.ts`), the prompt (`claude_prompt.ts`) and the trace lines (`claude_trace.ts`) are
 * modules of their own.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type {
  AgentDefinition,
  Options,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { BrainRequest, BrainResult, TraceListener, Ttl } from "../core/domain.ts";
import { needsApproval } from "../core/domain.ts";
import { memoryDir } from "../core/home.ts";
import { type McpConfig, RESERVED } from "../core/mcp.ts";
import { abortError } from "../std/aio.ts";
import { errorText, readJson, writeJson } from "../std/compat.ts";
import { Brain, BrainError, UnsupportedRequestError } from "./brain.ts";
import type { ClaudeCli } from "./claude_cli.ts";
import { Budget, Crew, claudeHooks, lentWriters, permit, sealed } from "./claude_hooks.ts";
import { FollowUps } from "./claude_prompt.ts";
import { sdkServer } from "./claude_sdk.ts";
import { newRunTrace, traceMessage } from "./claude_trace.ts";
import { MCP_PREFIX, promptTokens, since, truthy, usage } from "./claude_values.ts";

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
  env?: () => Record<string, string>;
  disk?: boolean;
  ledger?: string | null;
  query?: QueryFn;
  mcp?: McpConfig;
  cli?: ClaudeCli;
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
    writeJson(this.file, this.totals);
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
  private readonly env: () => Record<string, string>;
  private readonly denied: readonly string[];
  private readonly ledger: Ledger;
  private readonly query: QueryFn;
  private readonly mcp: McpConfig | null;
  private readonly cli: ClaudeCli | null;

  /**
   * `sandbox: false` while testing features on native Windows (Claude Code's
   * sandbox needs bubblewrap/seatbelt). Flip to true on the Linux/WSL2 host.
   * `env` is merged into the `claude` subprocess env, e.g. `CLAUDE_CONFIG_DIR`. Called at each run: `ClaudeAuth.runEnv`
   * changes (API key set/cleared) apply to the next run.
   * `disk: false` (company server): no run, whatever it asks for, gets a tool that reads,
   * writes or runs on this machine; agents work through the tools an editor lends.
   * `ledger`: file keeping what each session has cost so far (null: this process only).
   * `query`: the SDK's `query`; a test passes its own. `mcp`: the owner's MCP servers, handed
   * to the runs that ask for them (`BrainRequest.mcp`); never on a company server.
   * `cli`: the machine's Claude Code, which every run is started with; none in a test that
   * passes its own `query`.
   */
  constructor(init: ClaudeBrainOptions = {}) {
    super();
    this.sandbox = init.sandbox ?? false;
    this.env = init.env ?? (() => ({}));
    this.denied = init.disk === false ? MACHINE_TOOLS : [];
    this.ledger = new Ledger(init.ledger ?? null);
    this.query = init.query ?? sdkQuery;
    this.mcp = init.disk === false ? null : (init.mcp ?? null);
    this.cli = init.cli ?? null;
  }

  /** The environment of the `claude` process: the host's, then ours (blanks kept). */
  private processEnv(request: BrainRequest): Record<string, string | undefined> {
    const { CLAUDECODE: _nested, ...host } = process.env; // a run inside Claude Code is not nested
    return { ...host, ...this.env(), ...SPAWN_LIMIT_ENV, ...cacheTtlEnv(request.cacheTtl) };
  }

  private options(
    request: BrainRequest,
    trace: TraceListener | undefined,
    spent: number,
    around: Pick<Parameters<typeof claudeHooks>[1], "budget" | "crew">,
    controller: AbortController,
  ): Options {
    const cc = request.claudeCode;
    // the owner's MCP servers of this run: their tools execute, as `isOwnerMcp` says
    const owned = request.mcp !== null && this.mcp !== null ? this.mcp.forRun(request.mcp) : {};
    const servers = Object.keys(owned);
    // What the repo itself says (CLAUDE.md, `.claude/` settings, hooks, agents, skills) counts
    // only in a repo its human trusts.
    const own = cc && request.trusted;
    const skills = own ? repoSkills(request.cwd) : []; // [] hides the CLI's bundled ones
    // Claude Code's auto memory is the notes of the owner's own turns: a turn someone else
    // asked for (`read_root`) neither reads nor writes them.
    const notes = cc && request.readRoot === null ? memoryDir(request.cwd) : null;
    const subagents = sdkAgents(request);
    const hooks = claudeHooks(request, { ...around, notes, servers });
    // Asked calls are the ones the mode does not allow ahead of time: they reach `canUseTool`.
    // `always-ask` also leaves file edits to it (`default` mode); `exec` keeps `acceptEdits`.
    const ask = request.approval !== "yolo" ? request.canUseTool : null;
    const writers = lentWriters(request, ask);
    return {
      pathToClaudeCodeExecutable: this.cli?.bin(),
      env: this.processEnv(request),
      // Claude Code's own prompt (tool use, scope, verifying work) with ours after it.
      systemPrompt: cc
        ? { type: "preset", preset: "claude_code", append: request.systemPrompt }
        : request.systemPrompt,
      cwd: request.cwd,
      resume: request.sessionId ?? undefined,
      ...(resumesACopy(request)
        ? { forkSession: true, resumeSessionAt: request.fork?.at ?? undefined }
        : {}),
      tools: [...request.tools, ...(skills.length > 0 ? ["Skill"] : [])],
      allowedTools: preallowedTools(request, ask !== null, writers, servers),
      agents: Object.keys(subagents).length > 0 ? subagents : undefined,
      mcpServers: {
        ...owned,
        ...(request.functions.length > 0
          ? {
              [RESERVED]: sdkServer(
                request.functions,
                request.beforeWrite,
                request.watchShell,
                request.canUseTool,
              ),
            }
          : {}),
      },
      // env and headers stay off the command line, where other accounts could read them
      mcpServersDelivery: servers.length > 0 ? "initialize" : undefined,
      permissionMode: ask !== null && request.approval === "always-ask" ? "default" : "acceptEdits",
      canUseTool: ask === null ? undefined : permit(ask, request.watchShell, writers),
      // hard stop: 1.5x the budget; an answer in a shape is a tool call, which may come after words or be asked for again
      maxTurns:
        request.maxCalls +
        Math.floor(request.maxCalls / 2) +
        (request.outputSchema !== null && truthy(request.outputSchema) ? 2 : 0),
      hooks:
        request.tools.length > 0 || request.functions.length > 0 || servers.length > 0
          ? hooks
          : undefined,
      includePartialMessages: trace !== undefined,
      maxBudgetUsd: spent + request.maxBudgetUsd,
      outputFormat:
        request.outputSchema !== null && truthy(request.outputSchema)
          ? { type: "json_schema", schema: request.outputSchema }
          : undefined,
      model: request.model,
      effort: request.effort,
      // The repo's CLAUDE.md and .claude/ (rules, hooks, agents, skills); never the
      // user's own ~/.claude (the isolated CLAUDE_CONFIG_DIR is luxebots's).
      settingSources: own ? ["project"] : [],
      skills,
      settings: settingsOf(cc, notes),
      disallowedTools: [
        ...request.sandbox.deniedCommands,
        ...this.denied,
        ...(request.readRoot !== null ? sealed(request.cwd) : []),
      ],
      sandbox: this.sandbox ? sandboxOf(request, ask !== null) : undefined,
      abortController: controller,
    };
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const problem = this.cli && (await this.cli.problem());
    if (problem) throw new UnsupportedRequestError(problem.reason, problem.text);
    const budget = new Budget(request.maxCalls);
    const crew = new Crew(request.afterEdits);
    // a copy is a session of its own: Claude Code counts its cost from nothing (unlike a resumed one)
    const start = resumesACopy(request) ? 0 : this.ledger.get(request.sessionId);
    let spent = start;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw abortError(signal);
    signal?.addEventListener("abort", abort, { once: true });
    const followUps = new FollowUps();
    let result: BrainResult | null = null;
    let context = 0; // input tokens of the latest top-level model call = the context in use
    let tail: string | null = null; // the main conversation's last message: where a copy of the session can be taken
    const calls = newRunTrace(); // what the trace remembers between this run's messages
    const stream = this.query({
      prompt: followUps.prompt(request),
      options: this.options(request, trace, spent, { budget, crew }, controller),
    });
    // the caller may stop one subagent while the run is live; a fake query without it refuses
    request.onControl?.({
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
        if (message.type === "assistant" && message.error === "authentication_failed")
          throw new BrainError(SIGNED_OUT);
        budget.count(message);
        if (message.type === "stream_event" && !message.parent_tool_use_id) {
          const event = message.event;
          if (event.type === "message_start") context = promptTokens(event.message.usage);
        }
        if (trace) traceMessage(message, trace, context, spent, calls);
        if (message.type === "assistant") {
          if (message.parent_tool_use_id === null && message.error === undefined)
            tail = message.uuid;
          followUps.seen(message, request);
        }
        if (message.type === "result") {
          followUps.end();
          result = { ...toResult(message, start, context), tail };
          spent = message.total_cost_usd;
          this.ledger.set(message.session_id, spent);
        }
      }
    } finally {
      followUps.end(); // the follow-up stream ends with the run
      request.onControl?.(null);
      signal?.removeEventListener("abort", abort);
      stream.close?.();
    }
    if (signal?.aborted) throw abortError(signal);
    if (result === null) throw new BrainError("claude exited without a ResultMessage");
    return result;
  }
}

/** Instead of Claude Code's own words: a `claude auth login` typed in a terminal signs in the host's Claude Code, not luxebots'. */
const SIGNED_OUT =
  "Claude did not accept the sign-in luxebots uses (it ran out, or the API key is wrong): sign in again in Settings, Account, or with /login";

/** What a run may use without being asked: its tools the mode does not hold back, the lent tools that do not write, the owner's MCP servers when nobody is asked. */
function preallowedTools(
  request: BrainRequest,
  asking: boolean,
  writers: ReadonlySet<string>,
  servers: readonly string[],
): string[] {
  return [
    ...request.tools.filter((t) => !asking || !needsApproval(request.approval, t)),
    ...request.functions.map((f) => `${MCP_PREFIX}${f.name}`).filter((t) => !writers.has(t)),
    // asked ones reach `canUseTool`; without it nothing could allow them
    ...(asking ? [] : servers.map((n) => `mcp__${n}`)),
  ];
}

/**
 * Agents never commit: Claude Code's commit/PR instructions and git snapshot are out. Their auto
 * memory goes to the project's state folder, where the human reads it (`notes`; none: off). The
 * login's claude.ai connectors (its meetings, docs, stores) never reach an agent: it has only the
 * tools it is given, and a guest in a chat app is a stranger.
 */
function settingsOf(claudeCode: boolean, notes: string | null): Options["settings"] {
  return {
    disableClaudeAiConnectors: true,
    showThinkingSummaries: true, // unasked, the newer models send their thinking without its words
    ...(claudeCode ? { includeGitInstructions: false } : {}),
    ...(notes !== null ? { autoMemoryDirectory: notes } : { autoMemoryEnabled: false }),
  };
}

/** Claude Code's sandbox for a run; `asking`: a command is not allowed ahead of the human by the sandbox. */
function sandboxOf(request: BrainRequest, asking: boolean): Options["sandbox"] {
  return {
    enabled: true,
    failIfUnavailable: true, // never silently fall back to unsandboxed
    allowUnsandboxedCommands: false, // no dangerouslyDisableSandbox retry
    autoAllowBashIfSandboxed: !asking,
    network: { allowedDomains: [...request.sandbox.allowedDomains] },
  };
}

/** The request's subagents as the SDK defines them; a lent tool is named as the MCP server names it. */
function sdkAgents(request: BrainRequest): Record<string, AgentDefinition> {
  const fns = new Set(request.functions.map((f) => f.name));
  const out: Record<string, AgentDefinition> = {};
  for (const s of request.subagents) {
    out[s.name] = {
      description: s.description,
      prompt: s.prompt,
      ...(s.model !== null ? { model: s.model } : {}),
      ...(s.effort !== null ? { effort: s.effort } : {}),
      tools: s.tools.map((t) => (fns.has(t) ? `${MCP_PREFIX}${t}` : t)),
    };
  }
  return out;
}

/** The request resumes a copy of its session (`BrainRequest.fork`): it needs a session to copy. */
function resumesACopy(request: BrainRequest): boolean {
  return request.fork !== null && request.sessionId !== null;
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
    sessionId: message.session_id,
    text,
    structured: success?.structured_output ?? null,
    costUsd: since(message.total_cost_usd, spent),
    isError: message.is_error,
    error: message.is_error ? errors || text || message.subtype : null,
    usage: usage(message.usage, context),
  };
}

/** The conversation's cache lifetime, for Claude Code (2.1.242 and later). */
function cacheTtlEnv(value: Ttl | null): Record<string, string> {
  return value ? { CLAUDE_CODE_PROMPT_CACHE_TTL: value } : {};
}

// Claude Code's built-ins that touch the machine it runs on (`ClaudeBrain({disk: false})`); a
// page WebFetch opens is fetched from it too (WebSearch runs at the model's provider).
const MACHINE_TOOLS = [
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
const SPAWN_LIMIT_ENV = { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1" };

const LOADABLE_SKILL_NAME = /^[\p{L}\p{N}_.-]+$/u; // names the SDK accepts in its allow rules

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
    .filter((n) => existsSync(path.join(dir, n, "SKILL.md")) && LOADABLE_SKILL_NAME.test(n))
    .sort();
}
