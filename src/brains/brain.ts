/**
 * Brain = the model provider behind an agent (Strategy pattern).
 *
 * One implementation per provider: `ClaudeBrain` (claude.ts), `CodexBrain` (codex.ts),
 * `AntigravityBrain` (antigravity.ts; the last two share `CliBrain` of cli.ts) and the scripted
 * `FakeBrain` here; `ByModel` sends each request to the provider its model names. Agents depend only on `Brain`, so a provider's SDK is
 * loaded by the module that needs it, never by the tests that only script a brain.
 */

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

/** Provider failed to produce any result (crash, auth, no CLI). */
export class BrainError extends Error {
  override name = "BrainError";
}

/** Why a request is not served: the provider's CLI is missing or too old, the role writes, the reads must stay in the repo, the repo is not trusted, the provider is not on this server, or the day's budget is used. */
export type UnsupportedReason =
  | "not_installed"
  | "too_old"
  | "writes"
  | "read_root"
  | "untrusted"
  | "not_served"
  | "over_budget";

/** A request this provider can never serve here (no CLI, a role it may not run): retrying changes nothing. */
export class UnsupportedRequestError extends Error {
  override name = "Unsupported";
  readonly reason: UnsupportedReason;

  constructor(reason: UnsupportedReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export abstract class Brain {
  /**
   * Execute one turn; may resume `request.session_id`. Must return a session id.
   * `trace` receives each visible step as it happens. `signal` aborts the turn: the run
   * rejects with an abort error (`isAbort`).
   */
  abstract run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult>;
}

/**
 * A brain whose every request passes `shape` first: what a project decides for all of its
 * agents, whoever built them (a repo its human has not trusted). `explain` words a refusal
 * for the people it is shown to (the brain only says why: `Unsupported.reason`).
 */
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
    } catch (e) {
      throw e instanceof UnsupportedRequestError ? this.explain(e) : e;
    }
  }
}

/** A provider besides the main one: which models are its, its session ids' prefix, and the brain (null: not on this server). */
export interface ProviderRoute {
  readonly name: string;
  readonly owns: (model: string) => boolean;
  readonly prefix: string;
  readonly brain: Brain | null;
}

/**
 * Routes by model: a request to the provider whose `Route` owns its model, the rest to
 * `main`. A conversation never crosses providers: a session id of another one is dropped.
 */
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
    const route = this.routes.find((r) => r.owns(request.model)) ?? null;
    const sid = request.sessionId ?? "";
    const owner = this.routes.find((r) => sid.startsWith(r.prefix)) ?? null;
    const req = sid !== "" && owner !== route ? { ...request, sessionId: null } : request;
    if (route === null) return await this.main.run(req, trace, signal);
    if (route.brain === null)
      throw new UnsupportedRequestError(
        "not_served",
        `${route.name} is not available on this server`,
      );
    return await route.brain.run(req, trace, signal);
  }
}

/** How much of a tool's output or input a trace line carries. */
export const TRACE_SNIPPET_CHARS = 400;

/** What the log keeps of one tool result, unless its kind says otherwise: 40 lines or 8 KB. */
export const KEEP_LINES = 40;
export const KEEP_BYTES = 8 * 1024;

/**
 * `text` cut to `lines` lines and `bytes` characters, from its `head` or its `tail` end. `total_lines`
 * and `clip` are set only when something was cut; a single line longer than `bytes` is cut inside.
 */
export function clipText(
  text: string,
  clip: "head" | "tail",
  lines = KEEP_LINES,
  bytes = KEEP_BYTES,
): { text: string; totalLines?: number; clip?: "head" | "tail" } {
  const all = text.split("\n");
  if (all[all.length - 1] === "") all.pop();
  if (all.length <= lines && text.length <= bytes) return { text };
  const kept: string[] = [];
  let size = 0;
  for (let i = 0; i < all.length && kept.length < lines; i++) {
    const line = clip === "head" ? all[i] : all[all.length - 1 - i];
    if (line === undefined) break;
    const room = bytes - size - (kept.length > 0 ? 1 : 0);
    if (line.length > room) {
      if (kept.length === 0) kept.push(clip === "head" ? line.slice(0, bytes) : line.slice(-bytes));
      break;
    }
    kept.push(line);
    size += line.length + (kept.length > 1 ? 1 : 0);
  }
  if (clip === "tail") kept.reverse();
  return { text: kept.join("\n"), totalLines: all.length, clip };
}

/** Scripted brain for tests: returns results in order, records every request. */
export class FakeBrain extends Brain {
  private readonly results: BrainResult[];
  readonly requests: BrainRequest[] = [];

  constructor(...results: BrainResult[]) {
    super();
    this.results = results;
  }

  /** Script more results after the ones it was built with. */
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
    const result = this.results.shift();
    if (result === undefined) throw new BrainError("FakeBrain: no scripted result left");
    if (trace) {
      trace(
        newTraceEvent({
          kind: "result",
          text: result.text || textOf(result.structured),
        }),
      );
    }
    return result;
  }
}

/**
 * `$0.040  1.2k tok  3s`: Python's `:.3f`, `:.1f` and `//`. An exact binary tie ($0.0625,
 * 1250 tokens) goes to the even digit, as `fixed` does everywhere.
 */
export function costLine(c: Pick<RunCost, "costUsd" | "tokens" | "durationMs">): string {
  const cost = decimals(c.costUsd, 3);
  const tokens = decimals(c.tokens / 1000, 1);
  return `$${cost}  ${tokens}k tok  ${Math.floor(c.durationMs / 1000)}s`;
}

/**
 * A run's result line with `extra` USD added to its cost and its cost line: what a reader beside the run cost. Any
 * other line, or nothing to add: `ev` itself.
 */
export function billed(ev: TraceEvent, extra: number): TraceEvent {
  if (ev.kind !== "result" || ev.parent !== null || ev.input === null || extra === 0) return ev;
  const was = ev.input;
  if (typeof was.costUsd !== "number") return ev;
  const input = { ...was, costUsd: was.costUsd + extra };
  const line = (i: Record<string, unknown>) =>
    costLine({
      costUsd: Number(i.costUsd),
      tokens: Number(i.tokens),
      durationMs: Number(i.durationMs),
    });
  return { ...ev, input, text: ev.text === line(was) ? line(input) : ev.text };
}

/** The cost record of a run, for Claude and Codex alike, from the tokens it used. */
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
    contextTokens: usage.context, // the last call's prompt: what an editor shows as used
    outputTokens: usage.output,
    isError,
    ...(contextWindow ? { contextWindow } : {}),
  };
}

/**
 * The `result` line of a run, for Claude and Codex alike: `shown` (its structured output or
 * its error) when it has something to show, else the cost line.
 */
export function resultEvent(cost: RunCost, shown: string | null): TraceEvent {
  return newTraceEvent({ kind: "result", text: shown ?? costLine(cost), input: { ...cost } });
}
