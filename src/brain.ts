/**
 * Brain = the model provider behind an agent (Strategy pattern).
 *
 * One implementation per provider: `ClaudeBrain` (claude.ts), `CodexBrain` (codex.ts) and
 * the scripted `FakeBrain` here. Agents depend only on `Brain`, so a provider's SDK is
 * loaded by the module that needs it, never by the tests that only script a brain.
 */
import { pyRepr, pyRound } from "./compat.ts";
import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  type RunCost,
  type Trace,
  type TraceEvent,
} from "./domain.ts";
import { EFFORTS } from "./settings.ts";

/** Provider failed to produce any result (crash, auth, no CLI). */
export class BrainError extends Error {
  override name = "BrainError";
}

/** Python `repr(x)` of what JSON holds. */
function jsonRepr(x: unknown): string {
  if (x === null || x === undefined) return "None";
  if (x === true) return "True";
  if (x === false) return "False";
  if (typeof x === "number" || typeof x === "bigint") return String(x);
  if (typeof x === "string") return pyRepr(x);
  if (Array.isArray(x)) return `[${x.map(jsonRepr).join(", ")}]`;
  if (typeof x === "object") {
    const items = Object.entries(x).map(([k, v]) => `${pyRepr(k)}: ${jsonRepr(v)}`);
    return `{${items.join(", ")}}`;
  }
  return String(x);
}

/** Python `str(x)`, for the values a trace line shows (dicts, lists, scalars from JSON). */
export function jsonStr(x: unknown): string {
  return typeof x === "string" ? x : jsonRepr(x);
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
          text: result.text || jsonStr(result.structured),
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

/**
 * The `result` line of a run, for Claude and Codex alike: `shown` (its structured output or
 * its error) when it has something to show, else the cost line.
 */
export function resultEvent(cost: RunCost, shown: string | null): TraceEvent {
  return newTraceEvent({ kind: "result", text: shown ?? costLine(cost), input: { ...cost } });
}
