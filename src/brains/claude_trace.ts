import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FileEditOutput, FileWriteOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import type { TraceListener } from "../core/domain.ts";
import { describeForHumans, newTraceEvent } from "../core/domain.ts";
import { viewOf } from "../repo/widgets.ts";
import { splitLines, textOf } from "../std/text.ts";
import type { Json } from "../std/values.ts";
import { clipText, resultEvent, runCost, TRACE_SNIPPET_CHARS, toolResultInput } from "./brain.ts";
import {
  holdsAnything,
  objectOf,
  promptTokens,
  runCostSince,
  SHELL_TOOL,
  STRUCTURED_OUTPUT_TOOL,
  unprefixed,
  usageOf,
} from "./claude_values.ts";

type SdkMessageOf<Type extends SDKMessage["type"]> = Extract<SDKMessage, { type: Type }>;
type StreamEvent = SdkMessageOf<"stream_event">["event"];
type BlockStart = Extract<StreamEvent, { type: "content_block_start" }>;
type BlockDelta = Extract<StreamEvent, { type: "content_block_delta" }>;
type ContentBlock = SdkMessageOf<"assistant">["message"]["content"][number];
type ToolUseBlock = Extract<ContentBlock, { type: "tool_use" }>;
type ThinkingBlock = Extract<ContentBlock, { type: "thinking" | "redacted_thinking" }>;
type UserBlock = Exclude<SdkMessageOf<"user">["message"]["content"], string>[number];
type ToolResultBlock = Extract<UserBlock, { type: "tool_result" }>;
type TaskReport = Extract<
  SdkMessageOf<"system">,
  { subtype: "task_started" | "task_progress" | "task_notification" }
>;

interface OpenCall {
  readonly tool: string;
  readonly startedAtMs: number;
  readonly command: string | undefined;
}

interface FinishedCall {
  readonly tool?: string;
  readonly command?: string;
  readonly durationMs?: number;
}

interface SubagentStats {
  readonly requestIds: Set<string>;
  contextTokens: number;
}

interface KnownTask {
  readonly callId: string;
  readonly kind: Json | undefined;
}

export class RunTrace {
  private readonly openCalls: Map<string, OpenCall> = new Map();
  private readonly tasks: Map<string, KnownTask> = new Map();
  private readonly subagents: Map<string, SubagentStats> = new Map();
  private readonly thinkingStartedAtMs: Map<string, number> = new Map();
  private readonly hiddenCallIds: Set<string> = new Set();
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  startThinking(parent: string | null): void {
    this.thinkingStartedAtMs.set(parent ?? "", this.now());
  }

  takeThinkingMs(parent: string | null): number | undefined {
    const startedAtMs = this.thinkingStartedAtMs.get(parent ?? "");
    this.thinkingStartedAtMs.delete(parent ?? "");
    return startedAtMs === undefined ? undefined : Math.round(this.now() - startedAtMs);
  }

  hideCall(callId: string): void {
    this.hiddenCallIds.add(callId);
  }

  isHidden(callId: string): boolean {
    return this.hiddenCallIds.has(callId);
  }

  startCall(callId: string, tool: string, command: string | undefined): void {
    this.openCalls.set(callId, { tool, startedAtMs: this.now(), command });
  }

  takeFinishedCall(callId: string | null): FinishedCall {
    const call = callId === null ? undefined : this.openCalls.get(callId);
    if (callId === null || call === undefined) return {};
    this.openCalls.delete(callId);
    const durationMs = Math.round(this.now() - call.startedAtMs);
    return { tool: call.tool, command: call.command, durationMs };
  }

  countSubagentRequest(callId: string, message: SdkMessageOf<"assistant">["message"]): void {
    const subagent = this.subagents.get(callId) ?? { requestIds: new Set(), contextTokens: 0 };
    subagent.requestIds.add(message.id);
    if (message.usage) subagent.contextTokens = promptTokens(message.usage);
    this.subagents.set(callId, subagent);
  }

  subagentStats(callId: string | null): Json {
    const subagent = callId === null ? undefined : this.subagents.get(callId);
    return subagent
      ? { requests: subagent.requestIds.size, contextTokens: subagent.contextTokens }
      : {};
  }

  rememberTask(taskId: string, { callId, kind }: KnownTask): void {
    this.tasks.set(taskId, { callId, kind: kind ?? this.tasks.get(taskId)?.kind });
  }

  taskOf(taskId: string): KnownTask | undefined {
    return this.tasks.get(taskId);
  }
}

const TAIL_CLIPPED_TOOLS: ReadonlySet<string> = new Set([SHELL_TOOL, "BashOutput", "TaskOutput"]);
const INPUT_STRING_CAP_CHARS: number = 8 * 1024;
const DIFF_LINES: number = 200;
const DIFF_BYTES: number = 16 * 1024;
const MAX_SOURCES: number = 8;

function capStrings(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > INPUT_STRING_CAP_CHARS
      ? `${value.slice(0, INPUT_STRING_CAP_CHARS - 1)}…`
      : value;
  }
  if (typeof value !== "object" || value === null) return value;
  let copy: object | null = null;
  for (const [key, item] of Object.entries(value)) {
    const capped = capStrings(item);
    if (capped === item) continue;
    copy ??= Array.isArray(value) ? [...value] : { ...value };
    (copy as Json)[key] = capped;
  }
  return copy ?? value;
}

function withoutUndefined(source: Json): Json {
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined));
}

export interface RunTotals {
  readonly contextTokens: number;
  readonly spentBeforeUsd: number;
}

export interface TraceRunContext {
  readonly totals?: RunTotals;
  readonly run?: RunTrace;
}

const NO_TOTALS: RunTotals = { contextTokens: 0, spentBeforeUsd: 0 };

export function traceMessage(
  message: SDKMessage,
  trace: TraceListener,
  { totals = NO_TOTALS, run = new RunTrace() }: TraceRunContext = {},
): void {
  const parent = "parent_tool_use_id" in message ? (message.parent_tool_use_id ?? null) : null;
  const sink: Sink = { trace, parent, run };
  switch (message.type) {
    case "stream_event":
      traceStream(message.event, sink);
      break;
    case "assistant":
      traceAssistant(message, sink);
      break;
    case "user":
      traceUser(message, sink);
      break;
    case "system":
      traceTask(message, sink);
      break;
    case "result":
      traceResult(message, trace, totals);
      break;
    case "rate_limit_event":
      traceRateLimit(message, trace);
      break;
  }
}

interface Sink {
  readonly trace: TraceListener;
  readonly parent: string | null;
  readonly run: RunTrace;
}

function traceStream(event: StreamEvent, sink: Sink): void {
  if (event.type === "content_block_start") traceBlockStart(event, sink);
  else if (event.type === "content_block_delta") traceBlockDelta(event, sink);
}

function traceBlockStart(event: BlockStart, { trace, parent, run }: Sink): void {
  const contentBlock = event.content_block;
  const tool = contentBlock.type === "tool_use" ? unprefixed(contentBlock.name) : null;
  const isThinking = contentBlock.type === "thinking";
  if (isThinking) run.startThinking(parent);
  trace(
    newTraceEvent({
      kind: "delta",
      text: "",
      tool,
      input: isThinking ? { start: true, thinking: true } : { start: true },
      call: "id" in contentBlock ? contentBlock.id : null,
      parent,
    }),
  );
}

function traceBlockDelta(event: BlockDelta, { trace, parent }: Sink): void {
  const delta = event.delta;
  if (delta.type === "text_delta" && delta.text) {
    trace(newTraceEvent({ kind: "delta", text: delta.text, parent }));
  } else if (delta.type === "input_json_delta" && delta.partial_json) {
    trace(
      newTraceEvent({ kind: "delta", text: delta.partial_json, input: { json: true }, parent }),
    );
  } else if (delta.type === "thinking_delta" && delta.thinking) {
    trace(
      newTraceEvent({ kind: "delta", text: delta.thinking, input: { thinking: true }, parent }),
    );
  }
}

function traceAssistant(message: SdkMessageOf<"assistant">, sink: Sink): void {
  if (sink.parent !== null) sink.run.countSubagentRequest(sink.parent, message.message);
  for (const block of message.message.content) {
    if (block.type === "text" && block.text.trim()) {
      sink.trace(newTraceEvent({ kind: "text", text: block.text, parent: sink.parent }));
    } else if (block.type === "thinking" || block.type === "redacted_thinking") {
      traceThinking(block, sink);
    } else if (block.type === "tool_use") {
      traceToolUse(block, sink);
    }
  }
}

function traceThinking(block: ThinkingBlock, { trace, parent, run }: Sink): void {
  const durationMs = run.takeThinkingMs(parent);
  const isRedacted = block.type === "redacted_thinking";
  const input = isRedacted
    ? { thinking: true, redacted: true }
    : withoutUndefined({ thinking: true, durationMs });
  const text = block.type === "thinking" ? String(capStrings(block.thinking)) : "";
  trace(newTraceEvent({ kind: "text", text, input, parent }));
}

function traceToolUse(block: ToolUseBlock, { trace, parent, run }: Sink): void {
  if (block.name === STRUCTURED_OUTPUT_TOOL) {
    run.hideCall(block.id);
    return;
  }
  const rawInput = objectOf(block.input);
  const input = objectOf(capStrings(rawInput));
  const tool = unprefixed(block.name);
  run.startCall(
    block.id,
    tool,
    typeof rawInput.command === "string" ? rawInput.command : undefined,
  );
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

interface ToolResultView {
  readonly text?: string;
  readonly fields: Json;
}

interface ResultShape {
  readonly matches: (meta: Json, file: Json) => boolean;
  readonly read: (meta: Json, file: Json) => ToolResultView;
}

function fileTextView(_meta: Json, file: Json): ToolResultView {
  return {
    text: String(file.content),
    fields: {
      fromLine: file.startLine,
      lines: file.numLines,
      total: file.totalLines,
      ...(file.truncatedByTokenCap ? { truncated: true } : {}),
    },
  };
}

function fileSearchView(meta: Json): ToolResultView {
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

function webSearchView(meta: Json): ToolResultView {
  const results = Array.isArray(meta.results) ? meta.results : [];
  const sources = results
    .flatMap((result) => objectOf(result).content)
    .filter((hit): hit is Json => typeof hit === "object" && hit !== null)
    .map((hit) => ({ title: textOf(hit.title ?? ""), url: textOf(hit.url ?? "") }))
    .slice(0, MAX_SOURCES);
  return { fields: { sources } };
}

function shellView(meta: Json): ToolResultView {
  return {
    fields: {
      ...(meta.interrupted ? { interrupted: true } : {}),
      timedOutMs: meta.timedOutAfterMs,
      backgroundId: meta.backgroundTaskId,
      exitNote: meta.returnCodeInterpretation,
    },
  };
}

function subagentView(meta: Json): ToolResultView {
  const isBackgroundLaunch = meta.totalDurationMs === undefined;
  return {
    fields: {
      toolUses: meta.totalToolUseCount,
      totalTokens: meta.totalTokens,
      ...(isBackgroundLaunch ? {} : { durationMs: meta.totalDurationMs }),
      model: meta.resolvedModel,
    },
  };
}

const RESULT_SHAPES: readonly ResultShape[] = [
  {
    matches: (meta: Json, file: Json): boolean =>
      meta.type === "text" && typeof file.content === "string",
    read: fileTextView,
  },
  {
    matches: (meta: Json): boolean => meta.type === "image" && "file" in meta,
    read: (): ToolResultView => ({ text: "", fields: { image: true } }),
  },
  {
    matches: (meta: Json): boolean => "filenames" in meta && "numFiles" in meta,
    read: fileSearchView,
  },
  {
    matches: (meta: Json): boolean =>
      typeof meta.code === "number" && "bytes" in meta && "url" in meta,
    read: (meta: Json): ToolResultView => ({
      fields: { httpStatus: meta.code, bytes: meta.bytes, url: meta.url },
    }),
  },
  {
    matches: (meta: Json): boolean => Array.isArray(meta.results) && "durationSeconds" in meta,
    read: webSearchView,
  },
  { matches: (meta: Json): boolean => "stdout" in meta && "interrupted" in meta, read: shellView },
  {
    matches: (meta: Json): boolean => "totalToolUseCount" in meta || "resolvedModel" in meta,
    read: subagentView,
  },
];

function toolResultView(meta: Json): ToolResultView {
  const file = objectOf(meta.file);
  return (
    RESULT_SHAPES.find((shape) => shape.matches(meta, file))?.read(meta, file) ?? { fields: {} }
  );
}

function saidBy(content: ToolResultBlock["content"]): string {
  if (typeof content === "string") return content;
  return (content ?? [])
    .map((part) => ("text" in part ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

interface ResultContext {
  readonly view: ToolResultView;
  readonly isLaunchedAsync: boolean;
}

function traceUser(message: SdkMessageOf<"user">, sink: Sink): void {
  const blocks = message.message.content;
  if (!Array.isArray(blocks)) return;
  const meta = objectOf(message.tool_use_result);
  const change = fileChangeOf(meta);
  if (change !== null) {
    traceDiff(change, answeredCallId(blocks), sink);
    return;
  }
  const context: ResultContext = {
    view: toolResultView(meta),
    isLaunchedAsync: holdsAnything(meta.isAsync),
  };
  for (const block of blocks) {
    if (block.type === "tool_result" && !sink.run.isHidden(block.tool_use_id)) {
      traceToolResult(block, context, sink);
    }
  }
}

function answeredCallId(blocks: readonly UserBlock[]): string | null {
  for (const block of blocks) {
    if (block.type === "tool_result") return block.tool_use_id;
  }
  return null;
}

function traceDiff(change: FileChange, callId: string | null, { trace, parent, run }: Sink): void {
  const { tool, durationMs } = run.takeFinishedCall(callId);
  const { text, ...cut } = change.body.clipped();
  const { file, added, removed, isNewFile } = change;
  const input = withoutUndefined({
    file,
    add: added,
    del: removed,
    create: isNewFile ? true : undefined,
    ...cut,
    durationMs,
  });
  trace(newTraceEvent({ kind: "diff", text, input, call: callId, parent, tool: tool ?? null }));
}

function traceToolResult(
  block: ToolResultBlock,
  { view, isLaunchedAsync }: ResultContext,
  { trace, parent, run }: Sink,
): void {
  const callId = block.tool_use_id;
  const { tool, command, durationMs } = run.takeFinishedCall(callId);
  const whole = view.text ?? saidBy(block.content);
  const isTailClipped = tool !== undefined && TAIL_CLIPPED_TOOLS.has(tool);
  const { text, ...clip } = clipText(whole, isTailClipped ? "tail" : "head");
  const cliView = tool === SHELL_TOOL && command !== undefined ? viewOf(command, whole) : null;
  const input = withoutUndefined({
    ...(isLaunchedAsync ? { async: true } : {}),
    ...toolResultInput({ isFailed: block.is_error === true, durationMs, clipped: clip }),
    ...view.fields,
    ...run.subagentStats(callId),
    view: cliView ?? undefined,
  });
  trace(
    newTraceEvent({
      kind: "tool_result",
      text,
      tool: tool ?? null,
      input: Object.keys(input).length > 0 ? input : null,
      call: callId,
      parent,
    }),
  );
}

function traceTask(message: SdkMessageOf<"system">, sink: Sink): void {
  if (message.subtype === "task_updated") traceTaskUpdate(message, sink);
  else if (
    message.subtype === "task_started" ||
    message.subtype === "task_progress" ||
    message.subtype === "task_notification"
  ) {
    traceTaskReport(message, sink);
  }
}

function traceTaskUpdate(
  message: Extract<SdkMessageOf<"system">, { subtype: "task_updated" }>,
  { trace, run }: Sink,
): void {
  const known = run.taskOf(message.task_id);
  const { status, description } = message.patch;
  if (known === undefined || !status) return;
  const stats = run.subagentStats(known.callId);
  const input = { status, taskId: message.task_id, ...known.kind, ...stats };
  trace(newTraceEvent({ kind: "task", text: description ?? "", input, call: known.callId }));
}

function taskText(message: TaskReport): string {
  if (message.subtype === "task_notification") return message.summary;
  if (message.subtype === "task_progress") return message.summary ?? message.description;
  return message.description;
}

function taskUsage(message: TaskReport): Json {
  if (!("usage" in message) || !message.usage) return {};
  const { tool_uses: toolUses, total_tokens: totalTokens, duration_ms: durationMs } = message.usage;
  return { toolUses, totalTokens, durationMs };
}

function traceTaskReport(message: TaskReport, { trace, run }: Sink): void {
  const callId = message.tool_use_id ?? null;
  if (callId !== null) {
    const kind =
      message.subtype === "task_started"
        ? withoutUndefined({ taskType: message.task_type })
        : undefined;
    run.rememberTask(message.task_id, { callId, kind });
  }
  const input = {
    status: message.subtype === "task_notification" ? message.status : "running",
    taskId: message.task_id,
    lastTool: message.subtype === "task_progress" ? (message.last_tool_name ?? null) : null,
    ...run.taskOf(message.task_id)?.kind,
    ...taskUsage(message),
    ...run.subagentStats(callId),
  };
  trace(newTraceEvent({ kind: "task", text: taskText(message), input, call: callId }));
}

function shownResultOf(message: SDKResultMessage): string | null {
  const structured = message.subtype === "success" ? message.structured_output : undefined;
  if (holdsAnything(structured)) return describeForHumans(structured);
  if (!message.is_error) return null;
  return (message.subtype === "success" ? message.result : "") || message.subtype;
}

function traceResult(message: SDKResultMessage, trace: TraceListener, totals: RunTotals): void {
  const contextWindows = Object.values(message.modelUsage ?? {}).map((use) => use.contextWindow);
  const cost = runCost(
    usageOf(message.usage, totals.contextTokens),
    runCostSince(message.total_cost_usd, totals.spentBeforeUsd),
    message.duration_ms,
    message.is_error,
    Math.max(0, ...contextWindows),
  );
  trace(resultEvent(cost, shownResultOf(message)));
}

function traceRateLimit(message: SdkMessageOf<"rate_limit_event">, trace: TraceListener): void {
  const limit = message.rate_limit_info;
  const input = {
    status: limit.status,
    type: limit.rateLimitType ?? null,
    utilization: limit.utilization ?? null,
    resetsAt: limit.resetsAt ?? null,
  };
  const text = `${limit.status} (${limit.rateLimitType ?? "None"})`;
  trace(newTraceEvent({ kind: "rate_limit", text, input }));
}

const SUMMARY_KEYS: readonly string[] = [
  "file_path",
  "filePath",
  "pattern",
  "path",
  "url",
  "query",
  "command",
  "notebook_path",
];

function toolUseSummary(toolInput: Json): string {
  if ("subagent_type" in toolInput) {
    const description = "description" in toolInput ? textOf(toolInput.description) : "";
    return `${textOf(toolInput.subagent_type)}: ${description}`;
  }
  if (Array.isArray(toolInput.todos)) return `${toolInput.todos.length} todos`;
  const key = SUMMARY_KEYS.find((candidate) => candidate in toolInput);
  if (key !== undefined) return textOf(toolInput[key]);
  return textOf(toolInput).slice(0, TRACE_SNIPPET_CHARS);
}

interface ClippedText {
  readonly text: string;
  readonly totalLines?: number;
  readonly clip?: "head" | "tail";
}

class DiffBody {
  private readonly kept: string[] = [];
  private keptChars: number = 0;
  private totalLines: number = 0;

  add(line: string): void {
    this.totalLines++;
    if (this.kept.length > DIFF_LINES || this.keptChars > DIFF_BYTES + 1) return;
    this.kept.push(line);
    this.keptChars += line.length + 1;
  }

  clipped(): ClippedText {
    const cut = clipText(this.kept.join("\n"), "head", DIFF_LINES, DIFF_BYTES);
    return cut.clip === undefined ? cut : { ...cut, totalLines: this.totalLines };
  }
}

interface FileChange {
  readonly file: string;
  readonly body: DiffBody;
  readonly added: number;
  readonly removed: number;
  readonly isNewFile: boolean;
}

type PatchResult = FileEditOutput | FileWriteOutput;

function isPatchResult(meta: Json): meta is Json & PatchResult {
  return typeof meta.filePath === "string" && Array.isArray(meta.structuredPatch);
}

function diffBodyFor(file: string): DiffBody {
  const body = new DiffBody();
  body.add(`--- ${file}`);
  body.add(`+++ ${file}`);
  return body;
}

function addedFileChange(file: string, content: string): FileChange {
  const lines = splitLines(content);
  const body = diffBodyFor(file);
  body.add(`@@ -0,0 +1,${lines.length} @@`);
  for (const line of lines) body.add(`+${line}`);
  return { file, body, added: lines.length, removed: 0, isNewFile: true };
}

function patchChange(result: PatchResult): FileChange {
  const { filePath: file, structuredPatch: hunks } = result;
  const isNewFile = result.originalFile === null;
  if (hunks.length === 0 && isNewFile && "content" in result) {
    return addedFileChange(file, result.content);
  }
  const body = diffBodyFor(file);
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    body.add(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      body.add(line);
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { file, body, added, removed, isNewFile };
}

function hunkRange(lineCount: number): string {
  return `${lineCount > 0 ? 1 : 0},${lineCount}`;
}

function notebookChange(file: string, meta: Json): FileChange {
  const before = typeof meta.old_source === "string" ? splitLines(meta.old_source) : [];
  const after = splitLines(textOf(meta.new_source));
  const body = diffBodyFor(file);
  body.add(`@@ -${hunkRange(before.length)} +${hunkRange(after.length)} @@`);
  for (const line of before) body.add(`-${line}`);
  for (const line of after) body.add(`+${line}`);
  return { file, body, added: after.length, removed: before.length, isNewFile: false };
}

function fileChangeOf(meta: Json): FileChange | null {
  if (isPatchResult(meta)) return patchChange(meta);
  if (typeof meta.notebook_path === "string" && "new_source" in meta && !meta.error) {
    return notebookChange(meta.notebook_path, meta);
  }
  return null;
}
