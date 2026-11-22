/**
 * Brain = the model provider behind an agent (Strategy pattern).
 *
 * One implementation per provider: `ClaudeBrain` (claude.ts), `CodexBrain` (codex.ts) and
 * the scripted `FakeBrain` here. Agents depend only on `Brain`, so a provider's SDK is
 * loaded by the module that needs it, never by the tests that only script a brain.
 */
import { pyRound, pyStr } from "./compat.ts";
import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  type RunCost,
  type Trace,
  type TraceEvent,
  type Usage,
} from "./domain.ts";
import { EFFORTS } from "./settings.ts";

/** Provider failed to produce any result (crash, auth, no CLI). */
export class BrainError extends Error {
  override name = "BrainError";
}

/** A request this provider can never serve here (no CLI, a role it may not run): retrying changes nothing. */
export class Unsupported extends Error {
  override name = "Unsupported";
}

/** The reasoning effort a request names, if it is one both providers take; else none. */
export function effortOf(effort: string | null): (typeof EFFORTS)[number] | undefined {
  return EFFORTS.find((e) => e === effort);
}

export abstract class Brain {
  /**
   * Execute one turn; may resume `request.session_id`. Must return a session id.
   * `trace` receives each visible step as it happens. `signal` aborts the turn: the run
   * rejects with an abort error (`isAbort`).
   */
  abstract run(request: BrainRequest, trace?: Trace, signal?: AbortSignal): Promise<BrainResult>;
}

/** How much of a tool's output or input a trace line carries. */
export const SNIPPET = 400;

/** Scripted brain for tests: returns results in order, records every request. */
export class FakeBrain extends Brain {
  private readonly results: BrainResult[];
  readonly requests: BrainRequest[] = [];

  constructor(...results: BrainResult[]) {
    super();
    this.results = results;
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    signal?.throwIfAborted();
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

/**
 * `$0.040  1.2k tok  3s`: Python's `:.3f`, `:.1f` and `//`. `pyRound` stays here: an exact
 * binary tie ($0.0625, 1250 tokens) goes to the even digit as Python's does, and `toFixed`
 * would round it up.
 */
export function costLine(c: Pick<RunCost, "cost_usd" | "tokens" | "duration_ms">): string {
  const cost = pyRound(c.cost_usd, 3).toFixed(3);
  const tokens = pyRound(c.tokens / 1000, 1).toFixed(1);
  return `$${cost}  ${tokens}k tok  ${Math.floor(c.duration_ms / 1000)}s`;
}

/** The cost record of a run, for Claude and Codex alike, from the tokens it used. */
export function runCost(
  usage: Usage,
  cost_usd: number,
  duration_ms: number,
  is_error: boolean,
): RunCost {
  return {
    cost_usd,
    tokens: usage.input + usage.cache_read + usage.cache_write + usage.output,
    duration_ms,
    context_tokens: usage.context, // the last call's prompt: what an editor shows as used
    output_tokens: usage.output,
    is_error,
  };
}

/**
 * The `result` line of a run, for Claude and Codex alike: `shown` (its structured output or
 * its error) when it has something to show, else the cost line.
 */
export function resultEvent(cost: RunCost, shown: string | null): TraceEvent {
  return newTraceEvent({ kind: "result", text: shown ?? costLine(cost), input: { ...cost } });
}
