/** The SDK's messages of a Claude run as trace lines. */

import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FileEditOutput, FileWriteOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import type { TraceListener } from "../core/domain.ts";
import { describe, newTraceEvent } from "../core/domain.ts";
import { viewOf } from "../repo/widgets.ts";
import { type Json, splitLines, textOf } from "../std/compat.ts";
import { clipText, resultEvent, runCost, TRACE_SNIPPET_CHARS } from "./brain.ts";
import { inputOf, promptTokens, since, truthy, unprefixed, usage } from "./claude_values.ts";

// --- The SDK's messages as trace lines ----------------------------------------------------

type SdkMessageOf<T extends SDKMessage["type"]> = Extract<SDKMessage, { type: T }>;
type StreamEvent = SdkMessageOf<"stream_event">["event"];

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
  agents: Map<string, { requests: Set<string>; contextTokens: number }>;
  /** where a thinking block began, by the agent that thinks (`""`: the main one) */
  thinking: Map<string, number>;
  /** ids of the SDK's own StructuredOutput calls: their result is not shown */
  hidden: Set<string>;
  now: () => number;
}

export function newRunTrace(now: () => number = () => performance.now()): RunTrace {
  return {
    calls: new Map(),
    tasks: new Map(),
    agents: new Map(),
    thinking: new Map(),
    hidden: new Set(),
    now,
  };
}

const TAIL_CLIPPED_TOOLS = new Set(["Bash", "BashOutput", "TaskOutput"]); // what these print last matters most
const INPUT_STRING_CAP_CHARS = 8 * 1024; // a string of a tool call's input
const DIFF_LINES = 200;
const DIFF_BYTES = 16 * 1024;

/** `x` with every string in it cut to `STRING_CAP`; a cut one ends in `…`. */
function capStrings(x: unknown): unknown {
  if (typeof x === "string")
    return x.length > INPUT_STRING_CAP_CHARS ? `${x.slice(0, INPUT_STRING_CAP_CHARS - 1)}…` : x;
  if (Array.isArray(x)) return x.map(capStrings);
  if (typeof x === "object" && x !== null) {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, capStrings(v)]));
  }
  return x;
}

/** `o` without its undefined values. */
function withoutUndefined(o: Json): Json {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/**
 * One SDK message as the trace lines it shows. `run` (kept across one run's messages) holds
 * what a later line needs of an earlier one: which tool calls' results are not shown, when a call
 * began, which task is whose, how a subagent is doing.
 */
export function traceMessage(
  message: SDKMessage,
  trace: TraceListener,
  context = 0,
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
      traceAssistant(message, trace, parent, run);
      break;
    case "user":
      traceUser(message, trace, parent, run);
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

function traceStream(
  ev: StreamEvent,
  trace: TraceListener,
  parent: string | null,
  run: RunTrace,
): void {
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
  message: SdkMessageOf<"assistant">,
  trace: TraceListener,
  parent: string | null,
  run: RunTrace,
): void {
  if (parent !== null) {
    // a subagent's model call (its blocks arrive as messages of one id): the Agent row counts them
    const seen = run.agents.get(parent) ?? { requests: new Set<string>(), contextTokens: 0 };
    seen.requests.add(message.message.id);
    const u = message.message.usage;
    if (u) seen.contextTokens = promptTokens(u);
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
        : withoutUndefined({
            thinking: true,
            durationMs: t0 === undefined ? undefined : Math.round(run.now() - t0),
          });
      const text = block.type === "thinking" ? String(capStrings(block.thinking)) : "";
      trace(newTraceEvent({ kind: "text", text, input, parent }));
    } else if (block.type === "tool_use" && block.name === "StructuredOutput") {
      run.hidden.add(block.id); // the SDK's own final-answer call; "result" covers it
    } else if (block.type === "tool_use") {
      const raw = inputOf(block.input);
      const input = inputOf(capStrings(raw));
      const tool = unprefixed(block.name);
      const command = typeof raw.command === "string" ? { command: raw.command } : {};
      run.calls.set(block.id, { tool, t0: run.now(), ...command });
      trace(
        newTraceEvent({
          kind: "tool_use",
          text: toolUseSummary(input),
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
function takeFinishedCall(
  run: RunTrace,
  call: string | null,
): { tool?: string; command?: string; durationMs?: number } {
  const c = call === null ? undefined : run.calls.get(call);
  if (call === null || c === undefined) return {};
  run.calls.delete(call);
  return { tool: c.tool, command: c.command, durationMs: Math.round(run.now() - c.t0) };
}

/** A subagent's request count and context, for the lines of its Agent call. */
function agentStats(run: RunTrace, call: string | null): Json {
  const a = call === null ? undefined : run.agents.get(call);
  return a ? { requests: a.requests.size, contextTokens: a.contextTokens } : {};
}

/** What a tool's own result (`tool_use_result`) says, by its shape: a body to show instead of the model's text, and fields. */
function toolResultFields(meta: Json): { text?: string; fields: Json } {
  const file = inputOf(meta.file);
  if (meta.type === "text" && typeof file.content === "string") {
    return {
      text: file.content, // no line numbers, unlike what the model reads
      fields: {
        fromLine: file.startLine,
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
    return { fields: { httpStatus: meta.code, bytes: meta.bytes, url: meta.url } };
  }
  if (Array.isArray(meta.results) && "durationSeconds" in meta) {
    const sources = meta.results
      .flatMap((r) => inputOf(r).content)
      .filter((h): h is Json => typeof h === "object" && h !== null)
      .map((h) => ({ title: textOf(h.title ?? ""), url: textOf(h.url ?? "") }))
      .slice(0, 8);
    return { fields: { sources } };
  }
  if ("stdout" in meta && "interrupted" in meta) {
    return {
      fields: {
        ...(meta.interrupted ? { interrupted: true } : {}),
        timedOutMs: meta.timedOutAfterMs,
        backgroundId: meta.backgroundTaskId,
        exitNote: meta.returnCodeInterpretation,
      },
    };
  }
  if ("totalToolUseCount" in meta || "resolvedModel" in meta) {
    return {
      fields: {
        toolUses: meta.totalToolUseCount,
        totalTokens: meta.totalTokens,
        ...(meta.totalDurationMs === undefined ? {} : { durationMs: meta.totalDurationMs }), // a background launch has none: keep the call's time
        model: meta.resolvedModel,
      },
    };
  }
  return { fields: {} };
}

function traceUser(
  message: SdkMessageOf<"user">,
  trace: TraceListener,
  parent: string | null,
  run: RunTrace,
): void {
  const blocks = message.message.content;
  if (!Array.isArray(blocks)) return;
  const meta = inputOf(message.tool_use_result);
  const patch = unifiedDiffOf(meta);
  if (patch !== null) {
    let call: string | null = null;
    for (const block of blocks) if (block.type === "tool_result") call ??= block.tool_use_id;
    const { tool, durationMs } = takeFinishedCall(run, call);
    const { text, ...cut } = clipText(patch.text, "head", DIFF_LINES, DIFF_BYTES);
    const { file, add, del, create } = patch;
    const input = withoutUndefined({
      file,
      add,
      del,
      create: create ? true : undefined,
      ...cut,
      durationMs,
    });
    trace(newTraceEvent({ kind: "diff", text, input, call, parent, tool: tool ?? null }));
    return;
  }
  // An Agent call launched in the background returns at once; its real end is a `task`.
  const launched = truthy(meta.isAsync) ? { async: true } : {};
  for (const block of blocks) {
    if (block.type === "tool_result" && !run.hidden.has(block.tool_use_id)) {
      const call = block.tool_use_id;
      const c = block.content;
      const said =
        typeof c === "string"
          ? c
          : (c ?? [])
              .map((p) => ("text" in p ? p.text : ""))
              .filter(Boolean)
              .join("\n");
      const { tool, command, durationMs } = takeFinishedCall(run, call);
      const own = toolResultFields(meta);
      const whole = own.text ?? said;
      const cut = clipText(
        whole,
        tool !== undefined && TAIL_CLIPPED_TOOLS.has(tool) ? "tail" : "head",
      );
      const failed = block.is_error ? { isError: true } : {};
      const { text, ...clip } = cut;
      // what a known CLI's output says, read from all of it, not the part the log keeps
      const view = tool === "Bash" && command !== undefined ? viewOf(command, whole) : null;
      const input = withoutUndefined({
        ...launched,
        ...failed,
        durationMs,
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
function traceTask(message: SdkMessageOf<"system">, trace: TraceListener, run: RunTrace): void {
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
        input: { status, taskId: message.task_id, ...known?.kind, ...agentStats(run, call) },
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
      message.subtype === "task_started"
        ? withoutUndefined({ taskType: message.task_type })
        : undefined;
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
  const lastTool = message.subtype === "task_progress" ? (message.last_tool_name ?? null) : null;
  let info: Json = { status, taskId: message.task_id, lastTool, ...kind };
  if ("usage" in message && message.usage) {
    const {
      tool_uses: toolUses,
      total_tokens: totalTokens,
      duration_ms: durationMs,
    } = message.usage;
    info = { ...info, toolUses, totalTokens, durationMs };
  }
  trace(newTraceEvent({ kind: "task", text, input: { ...info, ...agentStats(run, call) }, call }));
}

/**
 * Free-text replies were already streamed as `text`; structured output, an error, or
 * (chat/lobby) the turn's cost is what remains.
 */
function traceResult(
  m: SDKResultMessage,
  trace: TraceListener,
  context: number,
  spent: number,
): void {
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
function traceRateLimit(message: SdkMessageOf<"rate_limit_event">, trace: TraceListener): void {
  const i = message.rate_limit_info;
  const info = {
    status: i.status,
    type: i.rateLimitType ?? null,
    utilization: i.utilization ?? null,
    resetsAt: i.resetsAt ?? null,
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
function toolUseSummary(toolInput: Json): string {
  if ("subagent_type" in toolInput) {
    return `${textOf(toolInput.subagent_type)}: ${"description" in toolInput ? textOf(toolInput.description) : ""}`;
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
    if (key in toolInput) return textOf(toolInput[key]);
  }
  return textOf(toolInput).slice(0, TRACE_SNIPPET_CHARS);
}

/**
 * The change of a file tool's result as a unified diff, and what it counts: Claude Code's
 * Edit/Write (`structuredPatch` hunks; a fresh Write has none, so its whole content shows as
 * added lines) or NotebookEdit (a cell's old and new source).
 */
function unifiedDiffOf(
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
    const now = splitLines(textOf(meta.new_source));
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
