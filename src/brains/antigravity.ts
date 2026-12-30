import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  type TraceListener,
  type Usage,
} from "../core/domain.ts";
import type { Secrets } from "../core/secrets.ts";
import { which } from "../std/compat.ts";
import {
  type Brain,
  BrainError,
  type ClippedText,
  clipText,
  type ProviderRoute,
  TRACE_SNIPPET_CHARS,
  toolResultInput,
} from "./brain.ts";
import {
  CliBrain,
  cliRoute,
  conclude,
  type Engine,
  type Fold,
  isFamilyModel,
  keyScrubber,
  type Launch,
  NO_USAGE,
  type Notes,
  namedModel,
  noteIfSet,
  type ProcessEnd,
  type ProcessPlan,
  parseEvent,
  READ_ONLY_NOTES,
} from "./cli.ts";

const SESSION_PREFIX = "google:";
export const GOOGLE_KEY: string = "google.api_key";

export const GOOGLE_MODELS: Readonly<Record<string, readonly [number, number]>> = {
  "gemini-4-hydrogen": [1.5, 7.5],
  "gemini-4-neon": [3, 15],
  "gemini-4-carbon": [4, 20],
};
const DEFAULT_MODEL = "gemini-4-hydrogen";
const TOKENS_PER_PRICE_UNIT = 1_000_000;

export function isGoogle(model: string): boolean {
  return isFamilyModel("google", model);
}

export const googleRoute = (brain: Brain | null): ProviderRoute =>
  cliRoute({ name: "Google", family: "google", brain });

function costUsdOf(model: string, usage: Usage): number {
  const [inputRate, outputRate] = GOOGLE_MODELS[model] ?? [0, 0];
  return (
    ((usage.input + usage.cacheRead) * inputRate + usage.output * outputRate) /
    TOKENS_PER_PRICE_UNIT
  );
}

const NOTES: Notes = {
  ...READ_ONLY_NOTES,
  web: (request: BrainRequest): string | null => noteIfSet("web", request.hooks.web !== null),
  images: (request: BrainRequest): string | null => noteIfSet("images", request.images.length > 0),
};

const ENGINE: Engine = {
  name: "google",
  prefix: SESSION_PREFIX,
  notInstalled: "google: the Antigravity CLI (agy) is not installed (not on PATH)",
  untrusted: "google reads the repo's rules and files",
  notes: NOTES,
};

function agyEffort(effort: BrainRequest["effort"]): string {
  return effort === "xhigh" || effort === "max" ? "high" : effort;
}

function envWithKey(key: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) if (/^GEMINI_API_KEY$/i.test(name)) delete env[name];
  if (key !== null) env.GEMINI_API_KEY = key;
  return env;
}

export class AntigravityBrain extends CliBrain {
  private readonly home: string;
  private readonly secrets: Secrets;

  constructor(home: string, secrets: Secrets, command?: string[]) {
    super(ENGINE, command ?? [which("agy") ?? ""]);
    this.home = home;
    this.secrets = secrets;
  }

  protected override plan(launch: Launch): ProcessPlan {
    const { request, prompt, trace } = launch;
    const key: string | null = this.secrets.get(GOOGLE_KEY);
    const model: string = namedModel("google", request.model) ?? DEFAULT_MODEL;
    return {
      argv: this.argv(launch, model, key !== null),
      env: envWithKey(key),
      stdin: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      scrub: keyScrubber(key),
      fold: new AgyFold({
        isStructured: request.outputSchema !== null,
        trace,
        priceModel: key === null ? null : model,
      }),
    };
  }

  private settings(hasKey: boolean): Record<string, unknown> {
    return {
      toolPermission: "request-review",
      agentMode: "",
      artifactReviewPolicy: "always-proceed",
      permissions: {
        deny: [
          "write_file(*)",
          "command(*)",
          "read_url(*)",
          "execute_url(*)",
          "download_url(*)",
          "mcp(*)",
          `read_file(${this.home.replaceAll("\\", "/")})`,
        ],
      },
      ...(hasKey ? { modelProvider: "gemini" } : {}),
    };
  }

  private argv(
    { request, resumeId, scratchDirectory }: Launch,
    model: string,
    hasKey: boolean,
  ): string[] {
    const argv: string[] = [
      ...this.command,
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--settings",
      JSON.stringify(this.settings(hasKey)),
      "--model",
      model,
      "--effort",
      agyEffort(request.effort),
    ];
    if (resumeId !== null) argv.push("--conversation", resumeId);
    if (request.outputSchema !== null) {
      const schema: string = path.join(scratchDirectory, "schema.json");
      writeFileSync(schema, JSON.stringify(request.outputSchema), "utf8");
      argv.push("--json-schema", schema);
    }
    return argv;
  }
}

interface AgyEvent {
  event?: string;
  conversation_id?: string;
  step_update?: AgyStep;
  result?: AgyResult;
}

interface AgyStep {
  conversation_id?: string;
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  text_delta?: string;
  duration_seconds?: number;
  tool_info?: {
    parameters?: Record<string, unknown>;
    output?: unknown;
    error?: { message?: string };
  };
}

interface AgyResult {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: unknown;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_tokens?: number;
  };
  structured_output?: unknown;
}

const jsonText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function usageOf(usage: AgyResult["usage"]): Usage {
  if (!usage) return NO_USAGE;
  return {
    ...NO_USAGE,
    input: usage.input_tokens || 0,
    cacheRead: usage.cache_read_tokens || 0,
    output: usage.output_tokens || 0,
  };
}

interface AgyFoldOptions {
  readonly isStructured: boolean;
  readonly trace: TraceListener | undefined;
  readonly priceModel: string | null;
}

interface Answer {
  readonly structured: unknown;
  readonly error: string | null;
}

class AgyFold implements Fold {
  private conversation: string | null = null;
  private result: AgyResult | null = null;
  private readonly answers: Map<number, string> = new Map();
  private readonly tracedToolSteps: Set<number> = new Set();
  private readonly trace: TraceListener;
  private readonly isStructured: boolean;
  private readonly priceModel: string | null;

  constructor({ isStructured, trace, priceModel }: AgyFoldOptions) {
    this.isStructured = isStructured;
    this.trace = trace ?? ((): void => {});
    this.priceModel = priceModel;
  }

  feed(line: string): void {
    const event: AgyEvent | null = parseEvent<AgyEvent>(line);
    if (event === null) return;
    this.conversation ??= event.conversation_id ?? event.step_update?.conversation_id ?? null;
    if (event.event === "step_update" && event.step_update) this.step(event.step_update);
    else if (event.event === "result" && event.result) {
      this.result = event.result;
      this.conversation ??= event.result.conversation_id ?? null;
    }
  }

  private step(step: AgyStep): void {
    const index: number = step.step_index ?? -1;
    if (step.step_type === "agent_response") this.answerStep(step, index);
    if (step.step_type !== "tool") return;
    if (step.state === "ACTIVE") this.toolStarted(step, index);
    else if (step.state === "DONE" || step.state === "ERROR") this.toolEnded(step, index);
  }

  private toolStarted(step: AgyStep, index: number): void {
    if (this.tracedToolSteps.has(index)) return;
    this.tracedToolSteps.add(index);
    const input: Record<string, unknown> = step.tool_info?.parameters ?? {};
    this.trace(
      newTraceEvent({
        kind: "tool_use",
        text: JSON.stringify(input).slice(0, TRACE_SNIPPET_CHARS),
        tool: step.tool_name ?? "",
        input,
        call: String(index),
      }),
    );
  }

  private toolEnded(step: AgyStep, index: number): void {
    const isFailed: boolean = step.state === "ERROR";
    const shown: unknown = isFailed ? step.tool_info?.error?.message : step.tool_info?.output;
    const { text, ...clipped }: ClippedText = clipText(
      shown == null ? "" : jsonText(shown),
      "head",
    );
    const durationMs: number | undefined =
      step.duration_seconds === undefined ? undefined : Math.round(step.duration_seconds * 1000);
    const input: Record<string, unknown> = toolResultInput({ isFailed, durationMs, clipped });
    this.trace(
      newTraceEvent({
        kind: "tool_result",
        text,
        tool: step.tool_name ?? "",
        input,
        call: String(index),
      }),
    );
  }

  private answerStep(step: AgyStep, index: number): void {
    const answer: string = (this.answers.get(index) ?? "") + (step.text_delta ?? "");
    this.answers.set(index, answer);
    if (step.state !== "DONE") return;
    this.answers.delete(index);
    if (!this.isStructured && answer.trim() !== "") {
      this.trace(newTraceEvent({ kind: "text", text: answer }));
    }
  }

  private errorOf({ exitCode, stderrTail }: ProcessEnd): string | null {
    const result: AgyResult | null = this.result;
    if (result === null) return stderrTail || `agy exited with code ${exitCode} without a result`;
    if (result.status === "SUCCESS") return null;
    return result.error ? jsonText(result.error) : String(result.status);
  }

  private answerOf(response: string, failure: string | null): Answer {
    if (failure !== null || !this.isStructured) return { structured: null, error: failure };
    const structured: unknown = this.result?.structured_output ?? null;
    if (structured !== null) return { structured, error: null };
    try {
      return { structured: JSON.parse(response), error: null };
    } catch {
      const error: string = `google returned no JSON: ${response.slice(0, TRACE_SNIPPET_CHARS)}`;
      return { structured: null, error };
    }
  }

  finish(end: ProcessEnd): BrainResult {
    if (this.conversation === null) {
      throw new BrainError(`google failed to start (exit ${end.exitCode}): ${end.stderrTail}`);
    }
    const response: string = this.result?.response ?? "";
    const { structured, error } = this.answerOf(response, this.errorOf(end));
    const usage: Usage = usageOf(this.result?.usage);
    return conclude({
      trace: this.trace,
      sessionId: SESSION_PREFIX + this.conversation,
      text: response,
      structured,
      error,
      usage,
      costUsd: this.priceModel === null ? 0.0 : costUsdOf(this.priceModel, usage),
      durationMs: end.durationMs,
    });
  }
}
