import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  type RunCost,
  type TraceEvent,
  type TraceListener,
  type Usage,
} from "../core/domain.ts";
import { abortError } from "../std/aio.ts";
import { decimals, textOf } from "../std/compat.ts";

export class BrainError extends Error {
  override name: string = "BrainError";
}

export type UnsupportedReason =
  | "not_installed"
  | "too_old"
  | "writes"
  | "read_root"
  | "untrusted"
  | "not_served"
  | "over_budget";

export class UnsupportedRequestError extends Error {
  override name: string = "Unsupported";
  readonly reason: UnsupportedReason;

  constructor(reason: UnsupportedReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export abstract class Brain {
  abstract run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult>;
}

export class Shaped extends Brain {
  private readonly inner: Brain;
  private readonly shape: (request: BrainRequest) => BrainRequest;
  private readonly explain: (refusal: UnsupportedRequestError) => UnsupportedRequestError;

  constructor(
    inner: Brain,
    shape: (request: BrainRequest) => BrainRequest,
    explain: (refusal: UnsupportedRequestError) => UnsupportedRequestError,
  ) {
    super();
    this.inner = inner;
    this.shape = shape;
    this.explain = explain;
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    try {
      return await this.inner.run(this.shape(request), trace, signal);
    } catch (error) {
      throw error instanceof UnsupportedRequestError ? this.explain(error) : error;
    }
  }
}

export interface ProviderRoute {
  readonly name: string;
  readonly owns: (model: string) => boolean;
  readonly prefix: string;
  readonly brain: Brain | null;
}

export class ByModel extends Brain {
  private readonly main: Brain;
  private readonly routes: readonly ProviderRoute[];

  constructor(main: Brain, routes: readonly ProviderRoute[]) {
    super();
    this.main = main;
    this.routes = routes;
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const route: ProviderRoute | null =
      this.routes.find((candidate) => candidate.owns(request.model)) ?? null;
    const routed: BrainRequest = this.withOwnSession(request, route);
    if (route === null) return await this.main.run(routed, trace, signal);
    if (route.brain === null)
      throw new UnsupportedRequestError(
        "not_served",
        `${route.name} is not available on this server`,
      );
    return await route.brain.run(routed, trace, signal);
  }

  private withOwnSession(request: BrainRequest, route: ProviderRoute | null): BrainRequest {
    const sessionId: string = request.session.sessionId ?? "";
    const owner: ProviderRoute | null =
      this.routes.find((candidate) => sessionId.startsWith(candidate.prefix)) ?? null;
    return sessionId !== "" && owner !== route
      ? { ...request, session: { ...request.session, sessionId: null } }
      : request;
  }
}

export const TRACE_SNIPPET_CHARS: number = 400;

export const KEEP_LINES: number = 40;
export const KEEP_BYTES: number = 8 * 1024;

export interface ClippedText {
  text: string;
  totalLines?: number;
  clip?: "head" | "tail";
}

export function clipText(
  text: string,
  clip: "head" | "tail",
  lines: number = KEEP_LINES,
  bytes: number = KEEP_BYTES,
): ClippedText {
  const totalLines: number = countLines(text);
  if (totalLines <= lines && text.length <= bytes) return { text };
  const wanted: number = Math.min(lines, totalLines);
  const source: Iterable<string> =
    clip === "head" ? linesFromStart(text, wanted) : linesFromEnd(text, wanted);
  const kept: string[] = linesThatFit(source, clip, bytes);
  if (clip === "tail") kept.reverse();
  return { text: kept.join("\n"), totalLines, clip };
}

function countLines(text: string): number {
  let breaks: number = 0;
  for (let found = text.indexOf("\n"); found !== -1; found = text.indexOf("\n", found + 1))
    breaks++;
  return text === "" || text.endsWith("\n") ? breaks : breaks + 1;
}

function* linesFromStart(text: string, count: number): Generator<string> {
  let start: number = 0;
  for (let i = 0; i < count; i++) {
    const found: number = text.indexOf("\n", start);
    const end: number = found === -1 ? text.length : found;
    yield text.slice(start, end);
    start = end + 1;
  }
}

function* linesFromEnd(text: string, count: number): Generator<string> {
  let end: number = text.endsWith("\n") ? text.length - 1 : text.length;
  for (let i = 0; i < count; i++) {
    const found: number = end > 0 ? text.lastIndexOf("\n", end - 1) : -1;
    yield text.slice(found + 1, end);
    end = found;
  }
}

function linesThatFit(source: Iterable<string>, clip: "head" | "tail", bytes: number): string[] {
  const kept: string[] = [];
  let size: number = 0;
  for (const line of source) {
    const separator: number = kept.length > 0 ? 1 : 0;
    if (line.length > bytes - size - separator) {
      if (kept.length === 0) kept.push(clip === "head" ? line.slice(0, bytes) : line.slice(-bytes));
      break;
    }
    kept.push(line);
    size += line.length + separator;
  }
  return kept;
}

export interface ToolOutcome {
  readonly isFailed: boolean;
  readonly durationMs: number | undefined;
  readonly clipped: Omit<ClippedText, "text">;
}

export function toolResultInput({
  isFailed,
  durationMs,
  clipped,
}: ToolOutcome): Record<string, unknown> {
  return {
    ...(isFailed ? { isError: true } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...clipped,
  };
}

export class FakeBrain extends Brain {
  private readonly results: BrainResult[];
  readonly requests: BrainRequest[] = [];

  constructor(...results: BrainResult[]) {
    super();
    this.results = results;
  }

  queue(...results: BrainResult[]): void {
    this.results.push(...results);
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (signal?.aborted) throw abortError(signal);
    this.requests.push(request);
    const result: BrainResult | undefined = this.results.shift();
    if (result === undefined) throw new BrainError("FakeBrain: no scripted result left");
    if (trace) {
      trace(newTraceEvent({ kind: "result", text: result.text || textOf(result.structured) }));
    }
    return result;
  }
}

export function costLine(run: Pick<RunCost, "costUsd" | "tokens" | "durationMs">): string {
  const cost: string = decimals(run.costUsd, 3);
  const tokens: string = decimals(run.tokens / 1000, 1);
  return `$${cost}  ${tokens}k tok  ${Math.floor(run.durationMs / 1000)}s`;
}

function costLineOfInput(input: Record<string, unknown>): string {
  return costLine({
    costUsd: Number(input.costUsd),
    tokens: Number(input.tokens),
    durationMs: Number(input.durationMs),
  });
}

export function billed(event: TraceEvent, extraUsd: number): TraceEvent {
  if (event.kind !== "result" || event.parent !== null || event.input === null || extraUsd === 0)
    return event;
  const before: typeof event.input = event.input;
  if (typeof before.costUsd !== "number") return event;
  const input: typeof event.input = { ...before, costUsd: before.costUsd + extraUsd };
  const text: string = event.text === costLineOfInput(before) ? costLineOfInput(input) : event.text;
  return { ...event, input, text };
}

export function runCost(
  usage: Usage,
  costUsd: number,
  durationMs: number,
  isError: boolean,
  contextWindow?: number,
): RunCost {
  return {
    costUsd,
    tokens: usage.input + usage.cacheRead + usage.cacheWrite + usage.output,
    durationMs,
    contextTokens: usage.context,
    outputTokens: usage.output,
    isError,
    ...(contextWindow ? { contextWindow } : {}),
  };
}

export function resultEvent(cost: RunCost, shown: string | null): TraceEvent {
  return newTraceEvent({ kind: "result", text: shown ?? costLine(cost), input: { ...cost } });
}
