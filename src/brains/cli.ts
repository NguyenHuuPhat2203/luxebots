/**
 * A model provider that is a command-line program run once per request (Template Method):
 * check what it cannot serve, build its prompt, start it, feed its JSON lines to a fold, stop it
 * on abort, and let the fold finish into a result. `CodexBrain` and `AntigravityBrain` say only
 * what differs: their command line, their environment, their fold, and which request fields they
 * cannot honour (`notes`).
 */
import type { ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type BrainRequest,
  type BrainResult,
  describe,
  newBrainRequest,
  newBrainResult,
  PDF,
  type TraceListener,
  type Usage,
  writesOrRuns,
} from "../core/domain.ts";
import { abortError, untilAborted } from "../std/aio.ts";
import { errorText } from "../std/compat.ts";
import { launch, stopProcessTree } from "../std/proc.ts";
import { Brain, BrainError, resultEvent, runCost, UnsupportedRequestError } from "./brain.ts";

const TAIL = 800;

export const NO_USAGE: Usage = {
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  output: 0,
  context: 0,
};

/** What a request without any special ask looks like: the baseline for "was this field set". */
export const PLAIN = newBrainRequest({ systemPrompt: "", instruction: "", cwd: "" });

/** The note a request field earns in the prompt when the caller set it; null: the engine honours the field, or it needs none. */
export type FieldNote = ((request: BrainRequest) => string | null) | null;

/** One note or null for every `BrainRequest` field: a new field does not compile until each engine says what it does with it. */
export type Notes = Readonly<Record<keyof BrainRequest, FieldNote>>;

export const named = (name: string, set: boolean): string | null => (set ? name : null);

/**
 * What the request asks that a read-only CLI engine cannot do, field by field, as the prompt
 * names it, so the model does not plan with a team or a limit it does not have. The table names
 * every `BrainRequest` field: a new one does not compile until it is given a note or null. The
 * keys' order is the note's order; an engine spreads the table and overrides what it differs in
 * (`web`, `images`). A field counts when the caller set it: `max_calls`, `max_budget_usd` and
 * `sandbox` when they differ from `newBrainRequest`'s. `tools` is null (the engine's own sandbox
 * is the limit, and `refuse` takes the writers) and so is `claude_code` (Claude Code's repo
 * settings: no meaning here). `approval` is named when it asks (not `yolo`); `can_use_tool` is
 * its handler, so it is null.
 */
export const READ_ONLY_NOTES = {
  functions: (r) =>
    r.functions.length > 0 ? `tools ${r.functions.map((f) => f.name).join(", ")}` : null,
  subagents: (r) =>
    r.subagents.length > 0 ? `subagents ${r.subagents.map((s) => s.name).join(", ")}` : null,
  afterEdits: (r) => named("afterEdits", r.afterEdits.length > 0),
  maxCalls: (r) => named("maxCalls", r.maxCalls !== PLAIN.maxCalls),
  maxBudgetUsd: (r) => named("maxBudgetUsd", r.maxBudgetUsd !== PLAIN.maxBudgetUsd),
  sandbox: (r) => named("sandbox", JSON.stringify(r.sandbox) !== JSON.stringify(PLAIN.sandbox)),
  cacheTtl: (r) => named("cacheTtl", r.cacheTtl !== null),
  steers: (r) => named("steers", r.steers !== null),
  onDelivered: null, // named with `steers`: the engine reads no message typed meanwhile, so a steer waits for the next turn
  onControl: null, // named with `subagents`: it has none to stop
  beforeWrite: (r) => named("beforeWrite", r.beforeWrite !== null),
  readRoot: null, // refused in `refuse`: the engine reads the whole machine, so it cannot honour it
  web: null, // no web tool here
  watchShell: null, // it only reads: none of its commands changes a file
  beforeStop: (r) => named("beforeStop", r.beforeStop !== null),
  approval: (r) => named("approval", r.approval !== PLAIN.approval),
  canUseTool: null,
  mcp: null, // the owner's MCP servers are for Claude's agents only (`/mcp` says so)
  systemPrompt: null,
  instruction: null,
  cwd: null,
  model: null,
  effort: null,
  sessionId: null,
  fork: null, // only Claude Code copies a session; a Claude session id sent here is dropped by `ByModel`
  tools: null,
  outputSchema: null,
  images: (r) =>
    named(
      "PDFs",
      r.images.some((i) => i.mediaType === PDF),
    ),
  claudeCode: null,
  trusted: null, // refused in `refuse` when false: the engine reads the repo's rules and files
} satisfies Notes;

/** What distinguishes one CLI engine from another, as words and a table. */
export interface Engine {
  /** how its messages name it: `codex`, `google` */
  readonly name: string;
  /** its sessions' prefix (`openai:<thread>`) */
  readonly prefix: string;
  /** what `Unsupported` says when its program is not on PATH */
  readonly notInstalled: string;
  /** why it will not run in a repo that is not trusted (the UI adds the command to type) */
  readonly untrusted: string;
  readonly notes: Notes;
}

/** What `plan` hands the template: the process to start and the fold of its lines. */
export interface ProcessPlan {
  readonly argv: string[];
  readonly env: NodeJS.ProcessEnv;
  /** what goes to its stdin, then it is closed */
  readonly stdin: string;
  /** takes the run's credential out of text that may be shown */
  readonly scrub: (text: string) => string;
  readonly run: Fold;
}

/** Folds the JSON lines of one run into a result, tracing the visible ones. */
export interface Fold {
  feed(line: string): void;
  finish(code: number | null, tail: string, ms: number): BrainResult;
}

/** What `plan` knows of the request: the session to resume, the prompt, a folder of the run's own, where its trace goes. */
export interface Launch {
  readonly request: BrainRequest;
  readonly resume: string | null;
  readonly prompt: string;
  readonly tmp: string;
  readonly trace: TraceListener | undefined;
}

/** `text` with `key` replaced; unchanged when the run has no key. */
export const scrubbing =
  (key: string | null) =>
  (text: string): string =>
    key === null ? text : text.replaceAll(key, "[key]");

/** One JSON object a program printed, or null for a log line among the events. */
export function parseEvent<T extends object>(line: string): T | null {
  let ev: unknown;
  try {
    ev = JSON.parse(line);
  } catch {
    return null;
  }
  return typeof ev === "object" && ev !== null && !Array.isArray(ev) ? (ev as T) : null; // the one cast: the boundary with the program
}

/** What a finished run has to say, before it becomes a result. */
export interface Outcome {
  readonly trace: TraceListener;
  readonly sessionId: string;
  readonly text: string;
  readonly structured: unknown;
  readonly error: string | null;
  /** null: no turn completed */
  readonly usage: Usage | null;
  readonly costUsd: number;
  readonly ms: number;
}

/** The last step of every fold: the cost and the `result` line, then the result. */
export function conclude(o: Outcome): BrainResult {
  const cost = runCost(o.usage ?? NO_USAGE, o.costUsd, o.ms, o.error !== null);
  let shown: string | null = null;
  if (o.error) shown = o.error;
  else if (o.structured !== null) shown = describe(o.structured);
  o.trace(resultEvent(cost, shown));
  return newBrainResult({
    sessionId: o.sessionId,
    text: o.text,
    structured: o.structured,
    costUsd: cost.costUsd,
    isError: o.error !== null,
    error: o.error,
    usage: o.usage ?? {},
  });
}

export abstract class CliBrain extends Brain {
  protected readonly engine: Engine;
  protected readonly command: string[];

  constructor(engine: Engine, command: string[]) {
    super();
    this.engine = engine;
    this.command = command;
  }

  /** The process and the fold for this request; reads its credential here, at the point of use. */
  protected abstract plan(launch: Launch): ProcessPlan;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    this.refuse(request);
    const sid = request.sessionId ?? "";
    const resume = sid.startsWith(this.engine.prefix) ? sid.slice(this.engine.prefix.length) : null;
    let prompt = request.instruction;
    if (resume === null) prompt = `${request.systemPrompt}\n\n${prompt}`;
    const missing = Object.values(this.engine.notes).flatMap((note) =>
      note === null ? [] : (note(request) ?? []),
    );
    if (missing.length > 0) prompt += `\n\n(Unavailable on this engine: ${missing.join("; ")}.)`;
    const tmp = mkdtempSync(path.join(tmpdir(), `luxebots-${this.engine.name}-`));
    try {
      return await this.exec(
        this.plan({ request, resume, prompt, tmp, trace }),
        request,
        tmp,
        signal,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** Throws `Unsupported` for what these engines never serve: they only read, inside a trusted repo. */
  private refuse(request: BrainRequest): void {
    const { name, untrusted, notInstalled } = this.engine;
    if (this.command[0] === "") throw new UnsupportedRequestError("not_installed", notInstalled);
    const writing = request.tools.filter(writesOrRuns).sort();
    if (writing.length > 0) {
      throw new UnsupportedRequestError(
        "writes",
        `${name} runs read-only roles here; the role needs ${writing.join(", ")}`,
      );
    }
    if (request.readRoot !== null) {
      throw new UnsupportedRequestError(
        "read_root",
        `${name} cannot keep its reads inside the repo, as this chat needs`,
      );
    }
    if (!request.trusted) throw new UnsupportedRequestError("untrusted", untrusted);
  }

  private async exec(
    plan: ProcessPlan,
    request: BrainRequest,
    tmp: string,
    signal: AbortSignal | undefined,
  ): Promise<BrainResult> {
    if (signal?.aborted) throw abortError(signal);
    const started = performance.now();
    const saidFile = path.join(tmp, "said.txt");
    const said = openSync(saidFile, "w");
    let proc: ChildProcess;
    try {
      proc = await launch(plan.argv[0], plan.argv.slice(1), {
        cwd: request.cwd,
        env: plan.env,
        stdio: ["pipe", "pipe", said],
      });
    } catch (e) {
      throw new BrainError(
        `${this.engine.name}: cannot start ${plan.argv[0]}: ${plan.scrub(errorText(e))}`,
      );
    } finally {
      closeSync(said);
    }
    try {
      const out = proc.stdout as NodeJS.ReadableStream;
      const stdin = proc.stdin as NodeJS.WritableStream;
      stdin.on("error", () => undefined); // it ended before reading all of it: its exit says why
      stdin.end(plan.stdin, "utf8");
      const lines = createInterface({ input: out, crlfDelay: Number.POSITIVE_INFINITY });
      await untilAborted(
        (async () => {
          for await (const line of lines) plan.run.feed(line);
          if (proc.exitCode === null && proc.signalCode === null) {
            await new Promise((r) => proc.once("exit", r));
          }
        })(),
        signal,
      );
    } catch (e) {
      // the human pressed Stop (or we are being torn down)
      await stopProcessTree(proc);
      throw e;
    }
    const tail = plan.scrub(readFileSync(saidFile, "utf8").trim().slice(-TAIL));
    return plan.run.finish(proc.exitCode, tail, Math.trunc(performance.now() - started));
  }
}
