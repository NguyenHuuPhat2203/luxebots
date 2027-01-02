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
import {
  type BrainRequest,
  type BrainResult,
  BUILTIN_WRITERS,
  type CacheTtl,
  needsApproval,
  type RequestAccess,
  type TraceListener,
} from "../core/domain.ts";
import { memoryDir } from "../core/home.ts";
import { type McpConfig, RESERVED } from "../core/mcp.ts";
import { abortError } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { readJson, writeJson } from "../std/files.ts";
import { Brain, BrainError, UnsupportedRequestError } from "./brain.ts";
import { type ClaudeCli, hostEnv } from "./claude_cli.ts";
import {
  Budget,
  Crew,
  claudeHooks,
  lentWriterNames,
  permissionHandler,
  type RunCounters,
  sealedStateRules,
} from "./claude_hooks.ts";
import { FollowUps } from "./claude_prompt.ts";
import { sdkServer } from "./claude_sdk.ts";
import { RunTrace, traceMessage } from "./claude_trace.ts";
import {
  holdsAnything,
  MCP_PREFIX,
  objectOf,
  promptTokens,
  runCostSince,
  SHELL_TOOL,
  usageOf,
} from "./claude_values.ts";

type QueryStream = AsyncIterable<SDKMessage> & {
  close?(): void;
  stopTask?(taskId: string): Promise<void>;
};

export type QueryFunction = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: Options;
}) => QueryStream;

interface ClaudeBrainOptions {
  sandbox?: boolean;
  env?: () => Record<string, string>;
  disk?: boolean;
  ledger?: string | null;
  query?: QueryFunction;
  mcp?: McpConfig;
  cli?: ClaudeCli;
}

export const MAX_LEDGER_SESSIONS: number = 2000;

class CostLedger {
  private readonly file: string | null;
  private readonly totals: Map<string, number>;

  constructor(file: string | null) {
    this.file = file;
    const kept = file === null ? {} : objectOf(readJson<unknown>(file, {}));
    this.totals = new Map(
      Object.entries(kept).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      ),
    );
  }

  spentBy(sessionId: string | null): number {
    return this.totals.get(sessionId ?? "") ?? 0;
  }

  record(sessionId: string, totalUsd: number): void {
    this.totals.delete(sessionId);
    this.totals.set(sessionId, totalUsd);
    for (const leastRecent of this.totals.keys()) {
      if (this.totals.size <= MAX_LEDGER_SESSIONS) break;
      this.totals.delete(leastRecent);
    }
    if (this.file !== null) writeJson(this.file, Object.fromEntries(this.totals));
  }
}

const SIGNED_OUT_MESSAGE: string =
  "Claude did not accept the sign-in luxebots uses (it ran out, or the API key is wrong): sign in again in Settings, Account, or with /login";

const MACHINE_TOOLS: readonly string[] = [
  "Read",
  ...BUILTIN_WRITERS,
  "Glob",
  "Grep",
  SHELL_TOOL,
  "WebFetch",
];
const SPAWN_LIMIT_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1",
};
const CREDENTIAL_SCRUB_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
};
const SECRETS_OFF_ARGV: NonNullable<Options["mcpServersDelivery"]> = "initialize";
const HARD_STOP_EXTRA_SHARE: number = 0.5;
const STRUCTURED_ANSWER_EXTRA_TURNS: number = 2;
const LOADABLE_SKILL_NAME: RegExp = /^[\p{L}\p{N}_.-]+$/u;

interface RunSetup {
  readonly trace: TraceListener | undefined;
  readonly spentBeforeUsd: number;
  readonly counters: RunCounters;
  readonly controller: AbortController;
}

interface ToolAccess {
  readonly ask: RequestAccess["canUseTool"];
  readonly writers: ReadonlySet<string>;
  readonly servers: readonly string[];
}

export class ClaudeBrain extends Brain {
  private readonly sandbox: boolean;
  private readonly env: () => Record<string, string>;
  private readonly deniedMachineTools: readonly string[];
  private readonly ledger: CostLedger;
  private readonly query: QueryFunction;
  private readonly mcp: McpConfig | null;
  private readonly cli: ClaudeCli | null;

  constructor(options: ClaudeBrainOptions = {}) {
    super();
    this.sandbox = options.sandbox ?? false;
    this.env = options.env ?? ((): Record<string, string> => ({}));
    this.deniedMachineTools = options.disk === false ? MACHINE_TOOLS : [];
    this.ledger = new CostLedger(options.ledger ?? null);
    this.query = options.query ?? sdkQuery;
    this.mcp = options.disk === false ? null : (options.mcp ?? null);
    this.cli = options.cli ?? null;
  }

  private processEnv(request: BrainRequest): Record<string, string | undefined> {
    return {
      ...hostEnv(),
      ...this.env(),
      ...SPAWN_LIMIT_ENV,
      ...CREDENTIAL_SCRUB_ENV,
      ...cacheTtlEnv(request.session.cacheTtl),
    };
  }

  private options(request: BrainRequest, setup: RunSetup): Options {
    const ownerServers =
      request.access.mcp !== null && this.mcp !== null ? this.mcp.forRun(request.access.mcp) : {};
    const access: ToolAccess = {
      ask: request.access.approval !== "yolo" ? request.access.canUseTool : null,
      writers: lentWriterNames(request, request.access.canUseTool),
      servers: Object.keys(ownerServers),
    };
    const repo = repoOptions(request);
    const subagents = sdkAgents(request);
    const hooks = claudeHooks(request, {
      ...setup.counters,
      notes: repo.notes,
      servers: access.servers,
    });
    const hasTools =
      request.access.tools.length > 0 ||
      request.access.functions.length > 0 ||
      access.servers.length > 0;
    return {
      ...repo.options,
      ...limitOptions(request, setup),
      ...this.permissionOptions(request, access, repo.notes),
      ...mcpOptions(request, ownerServers),
      pathToClaudeCodeExecutable: this.cli?.programPath(),
      env: this.processEnv(request),
      cwd: request.cwd,
      resume: request.session.sessionId ?? undefined,
      persistSession: !request.session.stateless,
      ...(resumesACopy(request)
        ? { forkSession: true, resumeSessionAt: request.session.fork?.messageId ?? undefined }
        : {}),
      agents: Object.keys(subagents).length > 0 ? subagents : undefined,
      hooks: hasTools ? hooks : undefined,
      model: request.model,
      effort: request.effort,
      abortController: setup.controller,
    };
  }

  private permissionOptions(
    request: BrainRequest,
    access: ToolAccess,
    notes: string | null,
  ): Partial<Options> {
    const { ask, writers } = access;
    const isAsking = ask !== null;
    return {
      allowedTools: preallowedTools(request, access),
      permissionMode:
        isAsking && request.access.approval === "always-ask" ? "default" : "acceptEdits",
      canUseTool:
        ask === null
          ? undefined
          : permissionHandler({ ask, watch: request.hooks.watchShell, lentWriters: writers }),
      disallowedTools: [
        ...request.access.sandbox.deniedCommands,
        ...this.deniedMachineTools,
        ...sealedStateRules(request.cwd, notes),
      ],
      sandbox: this.sandbox ? sandboxOf(request, isAsking) : undefined,
    };
  }

  private async requireClaudeCode(): Promise<void> {
    const problem = this.cli && (await this.cli.problem());
    if (problem) throw new UnsupportedRequestError(problem.reason, problem.text);
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    await this.requireClaudeCode();
    const spentBeforeUsd = resumesACopy(request)
      ? 0
      : this.ledger.spentBy(request.session.sessionId);
    const reading = new RunReading(request, trace, { ledger: this.ledger, spentBeforeUsd });
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (signal?.aborted) throw abortError(signal);
    signal?.addEventListener("abort", abort, { once: true });
    const stream = this.query({
      prompt: reading.followUps.prompt(request),
      options: this.options(request, {
        trace,
        spentBeforeUsd,
        counters: reading.counters,
        controller,
      }),
    });
    lendControl(request, stream);
    try {
      await drain(stream, reading, signal);
    } finally {
      reading.followUps.end();
      request.live.onControl?.(null);
      signal?.removeEventListener("abort", abort);
      stream.close?.();
    }
    if (signal?.aborted) throw abortError(signal);
    if (reading.result === null) throw new BrainError("claude exited without a ResultMessage");
    return reading.result;
  }
}

interface SessionCosts {
  readonly ledger: CostLedger;
  readonly spentBeforeUsd: number;
}

class RunReading {
  readonly counters: RunCounters;
  readonly followUps: FollowUps = new FollowUps();
  result: BrainResult | null = null;
  private readonly request: BrainRequest;
  private readonly trace: TraceListener | undefined;
  private readonly costs: SessionCosts;
  private readonly runTrace: RunTrace = new RunTrace();
  private sessionTotalUsd: number;
  private contextTokens: number = 0;
  private tail: string | null = null;

  constructor(request: BrainRequest, trace: TraceListener | undefined, costs: SessionCosts) {
    this.request = request;
    this.trace = trace;
    this.costs = costs;
    this.sessionTotalUsd = costs.spentBeforeUsd;
    this.counters = {
      budget: new Budget(request.limits.maxCalls),
      crew: new Crew(request.hooks.afterEdits),
    };
  }

  read(message: SDKMessage): void {
    if (message.type === "assistant" && message.error === "authentication_failed") {
      throw new BrainError(SIGNED_OUT_MESSAGE);
    }
    this.counters.budget.count(message);
    if (message.type === "stream_event" && !message.parent_tool_use_id) {
      const event = message.event;
      if (event.type === "message_start") this.contextTokens = promptTokens(event.message.usage);
    }
    if (this.trace) {
      const totals = {
        contextTokens: this.contextTokens,
        spentBeforeUsd: this.sessionTotalUsd,
      };
      traceMessage(message, this.trace, { totals, run: this.runTrace });
    }
    if (message.type === "assistant") {
      if (message.parent_tool_use_id === null && message.error === undefined) {
        this.tail = message.uuid;
      }
      this.followUps.markRead(message, this.request);
    }
    if (message.type === "result") this.finish(message);
  }

  private finish(message: SDKResultMessage): void {
    this.followUps.end();
    const { spentBeforeUsd, ledger } = this.costs;
    this.result = {
      ...toResult(message, spentBeforeUsd, this.contextTokens),
      tail: this.tail,
    };
    this.sessionTotalUsd = message.total_cost_usd;
    if (!this.request.session.stateless) ledger.record(message.session_id, this.sessionTotalUsd);
  }
}

async function nextMessage(
  messages: AsyncIterator<SDKMessage>,
  signal: AbortSignal | undefined,
): Promise<IteratorResult<SDKMessage>> {
  try {
    return await messages.next();
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    if (error instanceof BrainError) throw error;
    throw new BrainError(errorText(error), { cause: error });
  }
}

async function drain(
  stream: QueryStream,
  reading: RunReading,
  signal: AbortSignal | undefined,
): Promise<void> {
  const messages = stream[Symbol.asyncIterator]();
  while (true) {
    const next = await nextMessage(messages, signal);
    if (next.done) return;
    reading.read(next.value);
  }
}

function lendControl(request: BrainRequest, stream: QueryStream): void {
  request.live.onControl?.({
    stopTask: async (taskId: string): Promise<void> => {
      if (stream.stopTask === undefined) throw new BrainError("this query cannot stop a task");
      await stream.stopTask(taskId);
    },
  });
}

interface RepoSetup {
  readonly notes: string | null;
  readonly options: Partial<Options>;
}

function repoOptions(request: BrainRequest): RepoSetup {
  const isClaudeCode = request.claudeCode;
  const isRepoTrusted = isClaudeCode && request.access.trusted;
  const skills = isRepoTrusted ? repoSkills(request.cwd) : [];
  const isOwnersTurn = request.access.readRoot === null;
  const notes = isClaudeCode && isOwnersTurn ? memoryDir(request.cwd) : null;
  return {
    notes,
    options: {
      systemPrompt: isClaudeCode
        ? { type: "preset", preset: "claude_code", append: request.systemPrompt }
        : request.systemPrompt,
      tools: [...request.access.tools, ...(skills.length > 0 ? ["Skill"] : [])],
      settingSources: isRepoTrusted ? ["project"] : [],
      skills,
      settings: settingsOf(isClaudeCode, notes),
    },
  };
}

function limitOptions(request: BrainRequest, setup: RunSetup): Partial<Options> {
  const schema = request.outputSchema;
  const structured = schema !== null && holdsAnything(schema) ? schema : null;
  return {
    maxTurns:
      request.limits.maxCalls +
      Math.floor(request.limits.maxCalls * HARD_STOP_EXTRA_SHARE) +
      (structured === null ? 0 : STRUCTURED_ANSWER_EXTRA_TURNS),
    includePartialMessages: request.live.liveText,
    maxBudgetUsd: setup.spentBeforeUsd + request.limits.maxBudgetUsd,
    outputFormat: structured === null ? undefined : { type: "json_schema", schema: structured },
  };
}

function mcpOptions(
  request: BrainRequest,
  ownerServers: NonNullable<Options["mcpServers"]>,
): Partial<Options> {
  const lentServer: NonNullable<Options["mcpServers"]> =
    request.access.functions.length > 0
      ? {
          [RESERVED]: sdkServer(request.access.functions, {
            beforeWrite: request.hooks.beforeWrite,
            watch: request.hooks.watchShell,
            ask: request.access.canUseTool,
          }),
        }
      : {};
  return {
    mcpServers: { ...ownerServers, ...lentServer },
    mcpServersDelivery: Object.keys(ownerServers).length > 0 ? SECRETS_OFF_ARGV : undefined,
  };
}

function preallowedTools(request: BrainRequest, access: ToolAccess): string[] {
  const { ask, writers, servers } = access;
  const isAsking = ask !== null;
  return [
    ...request.access.tools.filter(
      (tool) => !isAsking || !needsApproval(request.access.approval, tool),
    ),
    ...request.access.functions
      .map((tool) => `${MCP_PREFIX}${tool.name}`)
      .filter((tool) => !writers.has(tool)),
    ...(isAsking ? [] : servers.map((server) => `mcp__${server}`)),
  ];
}

function settingsOf(isClaudeCode: boolean, notes: string | null): Options["settings"] {
  return {
    disableClaudeAiConnectors: true,
    showThinkingSummaries: true,
    ...(isClaudeCode ? { includeGitInstructions: false } : {}),
    ...(notes !== null ? { autoMemoryDirectory: notes } : { autoMemoryEnabled: false }),
  };
}

function sandboxOf(request: BrainRequest, isAsking: boolean): Options["sandbox"] {
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: !isAsking,
    network: { allowedDomains: [...request.access.sandbox.allowedDomains] },
  };
}

function sdkAgents(request: BrainRequest): Record<string, AgentDefinition> {
  const lentToolNames = new Set(request.access.functions.map((tool) => tool.name));
  const agents: Record<string, AgentDefinition> = {};
  for (const subagent of request.access.subagents) {
    agents[subagent.name] = {
      description: subagent.description,
      prompt: subagent.prompt,
      ...(subagent.model !== null ? { model: subagent.model } : {}),
      ...(subagent.effort !== null ? { effort: subagent.effort } : {}),
      tools: subagent.tools.map((tool) =>
        lentToolNames.has(tool) ? `${MCP_PREFIX}${tool}` : tool,
      ),
    };
  }
  return agents;
}

function resumesACopy(request: BrainRequest): boolean {
  return request.session.fork !== null && request.session.sessionId !== null;
}

function toResult(
  message: SDKResultMessage,
  spentBeforeUsd: number,
  contextTokens: number,
): Omit<BrainResult, "tail"> {
  const success = message.subtype === "success" ? message : null;
  const text = success?.result ?? "";
  const errors = message.subtype === "success" ? "" : message.errors.join("; ");
  return {
    sessionId: message.session_id,
    text,
    structured: success?.structured_output ?? null,
    costUsd: runCostSince(message.total_cost_usd, spentBeforeUsd),
    isError: message.is_error,
    error: message.is_error ? errors || text || message.subtype : null,
    usage: usageOf(message.usage, contextTokens),
  };
}

function cacheTtlEnv(cacheTtl: CacheTtl | null): Record<string, string> {
  return cacheTtl ? { CLAUDE_CODE_PROMPT_CACHE_TTL: cacheTtl } : {};
}

function repoSkills(cwd: string): string[] {
  const folder = path.join(cwd, ".claude", "skills");
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .filter(
      (name) => existsSync(path.join(folder, name, "SKILL.md")) && LOADABLE_SKILL_NAME.test(name),
    )
    .sort();
}
