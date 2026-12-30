/**
 * Google as a model provider: the Antigravity CLI (`agy`) run headless, one process per request
 * (`--input-format stream-json --output-format stream-json`). It is the unmodified agy harness
 * driven through its own headless interface: luxebots never reads agy's OAuth token and never
 * proxies a model call. Read-only roles only (Google reviews, Claude writes): the run is given
 * deny rules for every write, command, URL and MCP tool, and for luxebots' own home, and a
 * request that needs to write files or run commands is refused.
 *
 * Two sign-ins, one at a time: `google.api_key` in the home's `Secrets` (a Gemini API key,
 * handed to agy in its environment for this run, priced by token), else agy's own login (the
 * plan; its token lives in the OS keyring, no price is reported).
 */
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
  clipText,
  type ProviderRoute,
  TRACE_SNIPPET_CHARS,
} from "./brain.ts";
import {
  CliBrain,
  conclude,
  type Engine,
  type Fold,
  type Launch,
  NO_USAGE,
  type Notes,
  named,
  type ProcessPlan,
  parseEvent,
  READ_ONLY_NOTES,
  scrubbing,
} from "./cli.ts";

const PREFIX = "google:";
/** The store's name for the key. */
export const GOOGLE_KEY = "google.api_key";

/** The models offered, USD per 1M tokens (input, output), from Google's model list of 2026-12. */
export const GOOGLE_MODELS: Readonly<Record<string, readonly [number, number]>> = {
  "gemini-4-hydrogen": [1.5, 7.5],
  "gemini-4-neon": [3, 15],
  "gemini-4-carbon": [4, 20],
};
const DEFAULT_MODEL = "gemini-4-hydrogen";

/** `google` = Google's default model; `google/<name>` picks the model `<name>`. */
export function isGoogle(model: string): boolean {
  return model === "google" || model.startsWith("google/");
}

/** The model a `google[/<name>]` choice stands for. */
const modelOf = (model: string): string =>
  model.startsWith("google/") ? model.slice("google/".length) : DEFAULT_MODEL;

/** Google as `ByModel` routes to it: `google[/<model>]`, its sessions `google:<conversation>`; null: not on this server. */
export const googleRoute = (brain: Brain | null): ProviderRoute => ({
  name: "Google",
  owns: isGoogle,
  prefix: PREFIX,
  brain,
});

/**
 * What `usage` costs on `model`. ponytail: cached prompt tokens are priced as input, so a
 * cached run is overcounted; add the cache price per model if Google's caching starts to matter.
 */
function priced(model: string, usage: Usage): number {
  const [input, output] = GOOGLE_MODELS[model] ?? [0, 0];
  return ((usage.input + usage.cacheRead) * input + usage.output * output) / 1_000_000;
}

/** agy's notes: the read-only table, but it has a web tool to name (every URL tool is denied) and its stream input takes text only. */
const NOTES = {
  ...READ_ONLY_NOTES,
  web: (r) => named("web", r.web !== null),
  images: (r) => named("images", r.images.length > 0),
} satisfies Notes;

const ENGINE: Engine = {
  name: "google",
  prefix: PREFIX,
  notInstalled: "google: the Antigravity CLI (agy) is not installed (not on PATH)",
  untrusted: "google reads the repo's rules and files",
  notes: NOTES,
};

export class AntigravityBrain extends CliBrain {
  private readonly home: string;
  private readonly secrets: Secrets;

  constructor(home: string, secrets: Secrets, command?: string[]) {
    super(ENGINE, command ?? [which("agy") ?? ""]);
    this.home = home;
    this.secrets = secrets;
  }

  protected override plan({ request, resume, prompt, tmp, trace }: Launch): ProcessPlan {
    const key = this.secrets.get(GOOGLE_KEY);
    const model = modelOf(request.model);
    // The key reaches agy through its environment for this run only; the plan's login is agy's own.
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) if (/^GEMINI_API_KEY$/i.test(name)) delete env[name];
    if (key !== null) env.GEMINI_API_KEY = key;
    const scrub = scrubbing(key);
    return {
      argv: this.argv(request, model, resume, key, tmp),
      env,
      stdin: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      scrub,
      run: new AgyFold(request.outputSchema !== null, trace, scrub, key === null ? null : model),
    };
  }

  private argv(
    request: BrainRequest,
    model: string,
    resume: string | null,
    key: string | null,
    tmp: string,
  ): string[] {
    // Per run, never saved to the user's settings.json: nothing may write, run, fetch or reach luxebots' home.
    const settings = {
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
      ...(key === null ? {} : { modelProvider: "gemini" }),
    };
    const argv = [
      ...this.command,
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--settings",
      JSON.stringify(settings),
      "--model",
      model,
      "--effort",
      request.effort === "xhigh" || request.effort === "max" ? "high" : request.effort, // its most
    ];
    if (resume !== null) argv.push("--conversation", resume);
    if (request.outputSchema !== null) {
      const schema = path.join(tmp, "schema.json");
      writeFileSync(schema, JSON.stringify(request.outputSchema), "utf8");
      argv.push("--json-schema", schema);
    }
    return argv;
  }
}

/** The JSON lines of `agy --output-format stream-json`, as far as a run reads them. */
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

const jsonText = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** Folds the events of one run into a result, tracing the visible ones. */
class AgyFold implements Fold {
  private conversation: string | null = null;
  private result: AgyResult | null = null;
  private readonly said = new Map<number, string>(); // step -> the answer so far
  private readonly opened = new Set<number>(); // tool steps whose `tool_use` is traced
  private readonly trace: TraceListener;
  private readonly structured: boolean;
  private readonly redact: (text: string) => string;
  private readonly priceModel: string | null; // null: the plan reports no price

  constructor(
    structured: boolean,
    trace: TraceListener | undefined,
    redact: (text: string) => string,
    priceModel: string | null,
  ) {
    this.structured = structured;
    this.trace = trace ?? (() => undefined);
    this.redact = redact;
    this.priceModel = priceModel;
  }

  feed(line: string): void {
    const e = parseEvent<AgyEvent>(line);
    if (e === null) return; // a log line among the events
    this.conversation ??= e.conversation_id ?? e.step_update?.conversation_id ?? null;
    if (e.event === "step_update" && e.step_update) this.step(e.step_update);
    else if (e.event === "result" && e.result) {
      this.result = e.result;
      this.conversation ??= e.result.conversation_id ?? null;
    }
  }

  private step(s: AgyStep): void {
    const index = s.step_index ?? -1;
    const call = String(index);
    if (s.step_type === "tool") {
      const info = s.tool_info ?? {};
      if (s.state === "ACTIVE") {
        if (this.opened.has(index)) return;
        this.opened.add(index);
        const input = info.parameters ?? {};
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: JSON.stringify(input).slice(0, TRACE_SNIPPET_CHARS),
            tool: s.tool_name ?? "",
            input,
            call,
          }),
        );
      } else if (s.state === "DONE" || s.state === "ERROR") {
        const failed = s.state === "ERROR";
        const shown = failed ? info.error?.message : info.output;
        const { text, ...clip } = clipText(shown == null ? "" : jsonText(shown), "head");
        const input = {
          ...(failed ? { isError: true } : {}),
          ...(s.duration_seconds === undefined
            ? {}
            : { durationMs: Math.round(s.duration_seconds * 1000) }),
          ...clip,
        };
        this.trace(
          newTraceEvent({ kind: "tool_result", text, tool: s.tool_name ?? "", input, call }),
        );
      }
    } else if (s.step_type === "agent_response") {
      const said = (this.said.get(index) ?? "") + (s.text_delta ?? "");
      this.said.set(index, said);
      if (s.state === "DONE") {
        this.said.delete(index);
        if (!this.structured && said.trim() !== "") {
          this.trace(newTraceEvent({ kind: "text", text: said }));
        }
      }
    }
  }

  finish(code: number | null, tail: string, ms: number): BrainResult {
    const r = this.result;
    if (this.conversation === null) {
      throw new BrainError(`google failed to start (exit ${code}): ${tail}`);
    }
    let error: string | null = null;
    if (r === null) error = tail || `agy exited with code ${code} without a result`;
    else if (r.status !== "SUCCESS")
      error = this.redact(r.error ? jsonText(r.error) : String(r.status));
    const response = r?.response ?? "";
    let structured: unknown = null;
    if (error === null && this.structured) {
      structured = r?.structured_output ?? null;
      if (structured === null) {
        try {
          structured = JSON.parse(response);
        } catch {
          error = `google returned no JSON: ${response.slice(0, TRACE_SNIPPET_CHARS)}`;
        }
      }
    }
    const u = r?.usage ?? {};
    const usage: Usage = r?.usage
      ? {
          ...NO_USAGE,
          input: u.input_tokens || 0,
          cacheRead: u.cache_read_tokens || 0,
          output: u.output_tokens || 0,
        }
      : NO_USAGE;
    // the plan reports no price: only a key's run is priced
    return conclude({
      trace: this.trace,
      sessionId: PREFIX + this.conversation,
      text: response,
      structured,
      error,
      usage,
      costUsd: this.priceModel === null ? 0.0 : priced(this.priceModel, usage),
      ms,
    });
  }
}
