import type { ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { type FileHandle, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import {
  type BrainRequest,
  type BrainRequestFields,
  type BrainResult,
  describeForHumans,
  newBrainRequest,
  newBrainResult,
  PDF,
  type TraceListener,
  type Usage,
  writesOrRuns,
} from "../core/domain.ts";
import { abortError, untilAborted } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { launch, stopProcessTree } from "../std/proc.ts";
import {
  Brain,
  BrainError,
  type ProviderRoute,
  resultEvent,
  runCost,
  UnsupportedRequestError,
} from "./brain.ts";

const STDERR_TAIL_CHARS = 800;
const MAX_UTF8_BYTES_PER_CHAR = 4;

export const NO_USAGE: Usage = {
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  output: 0,
  context: 0,
};

const PLAIN_REQUEST: BrainRequest = newBrainRequest({
  systemPrompt: "",
  instruction: "",
  cwd: "",
});

export type FieldNote = ((request: BrainRequest) => string | null) | null;

export type Notes = Readonly<Record<keyof BrainRequestFields, FieldNote>>;

export const noteIfSet = (name: string, isSet: boolean): string | null => (isSet ? name : null);

export const READ_ONLY_NOTES: Notes = {
  functions: (request: BrainRequest): string | null =>
    request.access.functions.length > 0
      ? `tools ${request.access.functions.map((tool) => tool.name).join(", ")}`
      : null,
  subagents: (request: BrainRequest): string | null =>
    request.access.subagents.length > 0
      ? `subagents ${request.access.subagents.map((subagent) => subagent.name).join(", ")}`
      : null,
  afterEdits: (request: BrainRequest): string | null =>
    noteIfSet("afterEdits", request.hooks.afterEdits.length > 0),
  maxCalls: (request: BrainRequest): string | null =>
    noteIfSet("maxCalls", request.limits.maxCalls !== PLAIN_REQUEST.limits.maxCalls),
  maxBudgetUsd: (request: BrainRequest): string | null =>
    noteIfSet("maxBudgetUsd", request.limits.maxBudgetUsd !== PLAIN_REQUEST.limits.maxBudgetUsd),
  sandbox: (request: BrainRequest): string | null =>
    noteIfSet(
      "sandbox",
      JSON.stringify(request.access.sandbox) !== JSON.stringify(PLAIN_REQUEST.access.sandbox),
    ),
  stateless: null,
  liveText: null,
  cacheTtl: (request: BrainRequest): string | null =>
    noteIfSet("cacheTtl", request.session.cacheTtl !== null),
  steers: (request: BrainRequest): string | null =>
    noteIfSet("steers", request.live.steers !== null),
  onDelivered: null,
  onControl: null,
  beforeWrite: (request: BrainRequest): string | null =>
    noteIfSet("beforeWrite", request.hooks.beforeWrite !== null),
  readRoot: null,
  web: null,
  watchShell: null,
  beforeStop: (request: BrainRequest): string | null =>
    noteIfSet("beforeStop", request.hooks.beforeStop !== null),
  approval: (request: BrainRequest): string | null =>
    noteIfSet("approval", request.access.approval !== PLAIN_REQUEST.access.approval),
  canUseTool: null,
  mcp: null,
  systemPrompt: null,
  instruction: null,
  cwd: null,
  model: null,
  effort: null,
  sessionId: null,
  fork: null,
  tools: null,
  outputSchema: null,
  images: (request: BrainRequest): string | null =>
    noteIfSet(
      "PDFs",
      request.images.some((attachment) => attachment.mediaType === PDF),
    ),
  claudeCode: null,
  trusted: null,
};

export type CliFamily = "openai" | "google";

export function isFamilyModel(family: CliFamily, model: string): boolean {
  return model === family || model.startsWith(`${family}/`);
}

export function namedModel(family: CliFamily, model: string): string | null {
  return model.startsWith(`${family}/`) ? model.slice(family.length + 1) : null;
}

export interface CliRouteOptions {
  readonly name: string;
  readonly family: CliFamily;
  readonly brain: Brain | null;
}

export function cliRoute({ name, family, brain }: CliRouteOptions): ProviderRoute {
  return {
    name,
    owns: (model: string): boolean => isFamilyModel(family, model),
    prefix: `${family}:`,
    brain,
  };
}

export interface Engine {
  readonly name: string;
  readonly prefix: string;
  readonly notInstalled: string;
  readonly untrusted: string;
  readonly notes: Notes;
}

export interface ProcessPlan {
  readonly argv: string[];
  readonly env: NodeJS.ProcessEnv;
  readonly stdin: string;
  readonly scrub: (text: string) => string;
  readonly fold: Fold;
}

export interface ProcessEnd {
  readonly exitCode: number | null;
  readonly stderrTail: string;
  readonly durationMs: number;
}

export interface Fold {
  feed(line: string): void;
  finish(end: ProcessEnd): BrainResult;
}

export interface Launch {
  readonly request: BrainRequest;
  readonly resumeId: string | null;
  readonly prompt: string;
  readonly scratchDirectory: string;
  readonly trace: TraceListener | undefined;
}

export const keyScrubber =
  (key: string | null): ((text: string) => string) =>
  (text: string): string =>
    key === null ? text : text.replaceAll(key, "[key]");

export function parseEvent<T extends object>(line: string): T | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  return typeof event === "object" && event !== null && !Array.isArray(event) ? (event as T) : null;
}

export interface Outcome {
  readonly trace: TraceListener;
  readonly sessionId: string;
  readonly text: string;
  readonly structured: unknown;
  readonly error: string | null;
  readonly usage: Usage | null;
  readonly costUsd: number;
  readonly durationMs: number;
}

export function conclude(outcome: Outcome): BrainResult {
  const { error, structured, usage } = outcome;
  const cost: ReturnType<typeof runCost> = runCost(
    usage ?? NO_USAGE,
    outcome.costUsd,
    outcome.durationMs,
    error !== null,
  );
  let shown: string | null = null;
  if (error) shown = error;
  else if (structured !== null) shown = describeForHumans(structured);
  outcome.trace(resultEvent(cost, shown));
  return newBrainResult({
    sessionId: outcome.sessionId,
    text: outcome.text,
    structured,
    costUsd: cost.costUsd,
    isError: error !== null,
    error,
    usage: usage ?? {},
  });
}

async function readTail(file: string): Promise<string> {
  const handle: FileHandle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length: number = Math.min(size, STDERR_TAIL_CHARS * MAX_UTF8_BYTES_PER_CHAR);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead).trim().slice(-STDERR_TAIL_CHARS);
  } finally {
    await handle.close();
  }
}

function ignoreEarlyExit(): void {}

async function feedOutput(child: ChildProcess, plan: ProcessPlan): Promise<void> {
  const { stdout } = child;
  if (stdout === null) throw new BrainError("the program was started without a stdout pipe");
  const lines: Interface = createInterface({
    input: stdout,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of lines) plan.fold.feed(plan.scrub(line));
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise((exited) => child.once("exit", exited));
  }
}

export abstract class CliBrain extends Brain {
  protected readonly engine: Engine;
  protected readonly command: string[];

  constructor(engine: Engine, command: string[]) {
    super();
    this.engine = engine;
    this.command = command;
  }

  protected abstract plan(launchPlan: Launch): ProcessPlan;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    this.refuse(request);
    const sessionId: string = request.session.sessionId ?? "";
    const { prefix, name } = this.engine;
    const resumeId: string | null = sessionId.startsWith(prefix)
      ? sessionId.slice(prefix.length)
      : null;
    const prompt: string = this.promptFor(request, resumeId);
    const scratchDirectory: string = await mkdtemp(path.join(tmpdir(), `luxebots-${name}-`));
    try {
      const plan: ProcessPlan = this.plan({
        request,
        resumeId,
        prompt,
        scratchDirectory,
        trace,
      });
      return await this.execute(plan, { cwd: request.cwd, scratchDirectory, signal });
    } finally {
      await rm(scratchDirectory, { recursive: true, force: true });
    }
  }

  private promptFor(request: BrainRequest, resumeId: string | null): string {
    const prompt: string =
      resumeId === null ? `${request.systemPrompt}\n\n${request.instruction}` : request.instruction;
    const unavailable: string[] = Object.values(this.engine.notes).flatMap((note) =>
      note === null ? [] : (note(request) ?? []),
    );
    if (unavailable.length === 0) return prompt;
    return `${prompt}\n\n(Unavailable on this engine: ${unavailable.join("; ")}.)`;
  }

  private refuse(request: BrainRequest): void {
    const { name, untrusted, notInstalled } = this.engine;
    if (this.command[0] === "") throw new UnsupportedRequestError("not_installed", notInstalled);
    const writing: string[] = request.access.tools.filter(writesOrRuns).sort();
    if (writing.length > 0) {
      throw new UnsupportedRequestError(
        "writes",
        `${name} runs read-only roles here; the role needs ${writing.join(", ")}`,
      );
    }
    if (request.access.readRoot !== null) {
      throw new UnsupportedRequestError(
        "read_root",
        `${name} cannot keep its reads inside the repo, as this chat needs`,
      );
    }
    if (!request.access.trusted) throw new UnsupportedRequestError("untrusted", untrusted);
  }

  private async execute(
    plan: ProcessPlan,
    run: { cwd: string; scratchDirectory: string; signal: AbortSignal | undefined },
  ): Promise<BrainResult> {
    const { cwd, scratchDirectory, signal } = run;
    if (signal?.aborted) throw abortError(signal);
    const startedAt: number = performance.now();
    const stderrFile: string = path.join(scratchDirectory, "stderr.txt");
    const child: ChildProcess = await this.start(plan, cwd, stderrFile);
    try {
      child.stdin?.on("error", ignoreEarlyExit);
      child.stdin?.end(plan.stdin, "utf8");
      await untilAborted(feedOutput(child, plan), signal);
    } catch (error) {
      await stopProcessTree(child);
      throw error;
    }
    const stderrTail: string = plan.scrub(await readTail(stderrFile));
    return plan.fold.finish({
      exitCode: child.exitCode,
      stderrTail,
      durationMs: Math.trunc(performance.now() - startedAt),
    });
  }

  private async start(plan: ProcessPlan, cwd: string, stderrFile: string): Promise<ChildProcess> {
    const stderr: number = openSync(stderrFile, "w");
    try {
      return await launch(plan.argv[0], plan.argv.slice(1), {
        cwd,
        env: plan.env,
        stdio: ["pipe", "pipe", stderr],
      });
    } catch (error) {
      throw new BrainError(
        `${this.engine.name}: cannot start ${plan.argv[0]}: ${plan.scrub(errorText(error))}`,
      );
    } finally {
      closeSync(stderr);
    }
  }
}
