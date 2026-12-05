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
import type { ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type BrainRequest,
  type BrainResult,
  describe,
  FILE_WRITERS,
  newBrainRequest,
  newBrainResult,
  newTraceEvent,
  type Trace,
  type Usage,
} from "../core/domain.ts";
import type { Secrets } from "../core/secrets.ts";
import { abortable, abortError } from "../std/aio.ts";
import { errorText, which } from "../std/compat.ts";
import { launch, stop } from "../std/proc.ts";
import {
  Brain,
  BrainError,
  clipText,
  type Route,
  resultEvent,
  runCost,
  SNIPPET,
  Unsupported,
} from "./brain.ts";

const PREFIX = "google:";
const TAIL = 800;
const NO_USAGE: Usage = {
  input: 0,
  cache_read: 0,
  cache_write: 0,
  cache_write_1h: 0,
  output: 0,
  context: 0,
};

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
export const googleRoute = (brain: Brain | null): Route => ({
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
  return ((usage.input + usage.cache_read) * input + usage.output * output) / 1_000_000;
}

/** What a request without any special ask looks like: the baseline for "was this field set". */
const PLAIN = newBrainRequest({ system_prompt: "", instruction: "", cwd: "" });

/** The note a request field earns in the prompt when the caller set it; null: agy honours the field, or it needs none. */
type Note = ((request: BrainRequest) => string | null) | null;

const named = (name: string, set: boolean): string | null => (set ? name : null);

/**
 * What the request asks of its engine that agy cannot do here, field by field, as the prompt
 * names it, so the model does not plan with a team or a limit it does not have. The table
 * names every `BrainRequest` field: a new one does not compile until it is given a note or
 * null. The keys' order is the note's order. A field counts when the caller set it:
 * `max_calls`, `max_budget_usd` and `sandbox` when they differ from `newBrainRequest`'s.
 */
const NOTES = {
  functions: (r) =>
    r.functions.length > 0 ? `tools ${r.functions.map((f) => f.name).join(", ")}` : null, // agy is lent none here
  subagents: (r) =>
    r.subagents.length > 0 ? `subagents ${r.subagents.map((s) => s.name).join(", ")}` : null,
  after_edits: (r) => named("after_edits", r.after_edits.length > 0),
  max_calls: (r) => named("max_calls", r.max_calls !== PLAIN.max_calls),
  max_budget_usd: (r) => named("max_budget_usd", r.max_budget_usd !== PLAIN.max_budget_usd),
  sandbox: (r) => named("sandbox", JSON.stringify(r.sandbox) !== JSON.stringify(PLAIN.sandbox)),
  cache_ttl: (r) => named("cache_ttl", r.cache_ttl !== null),
  steers: (r) => named("steers", r.steers !== null),
  on_delivered: null, // named with `steers`: agy reads no message typed meanwhile
  on_control: null, // named with `subagents`: it has none to stop
  before_write: (r) => named("before_write", r.before_write !== null),
  read_root: null, // refused in `run`: agy reads the whole machine
  web: (r) => named("web", r.web !== null), // every URL tool is denied
  watch_shell: null, // agy only reads: none of its commands changes a file
  before_stop: (r) => named("before_stop", r.before_stop !== null),
  approval: (r) => named("approval", r.approval !== PLAIN.approval),
  can_use_tool: null,
  mcp: null, // the owner's MCP servers are for Claude's agents only (`/mcp` says so)
  system_prompt: null,
  instruction: null,
  cwd: null,
  model: null,
  effort: null,
  session_id: null,
  fork: null, // only Claude Code copies a session; a Claude session id sent here is dropped by `ByModel`
  tools: null, // read-only by its deny rules, and `run` refuses the writers
  output_schema: null,
  images: (r) => named("images", r.images.length > 0), // agy's stream input takes text only
  claude_code: null, // Claude Code's repo settings: no meaning here
  trusted: null, // refused in `run` when false: agy reads the repo's rules and files
} satisfies Record<keyof BrainRequest, Note>;

function unavailable(request: BrainRequest): string[] {
  return Object.values(NOTES).flatMap((note) => (note === null ? [] : (note(request) ?? [])));
}

export class AntigravityBrain extends Brain {
  private readonly home: string;
  private readonly secrets: Secrets;
  private readonly command: string[];

  constructor(home: string, secrets: Secrets, command?: string[]) {
    super();
    this.home = home;
    this.secrets = secrets;
    this.command = command ?? [which("agy") ?? ""];
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (this.command[0] === "")
      throw new Unsupported("google: the Antigravity CLI (agy) is not installed (not on PATH)");
    const writing = request.tools
      .filter((t) => FILE_WRITERS.has(t) || t === "Bash" || t === "PowerShell")
      .sort();
    if (writing.length > 0) {
      throw new Unsupported(
        `google runs read-only roles here; the role needs ${writing.join(", ")}`,
      );
    }
    if (request.read_root !== null) {
      throw new Unsupported("google cannot keep its reads inside the repo, as this chat needs");
    }
    if (!request.trusted) {
      throw new Unsupported(
        "google reads the repo's rules and files: /trust this folder first, or put the role on a Claude model",
      );
    }
    const sid = request.session_id ?? "";
    const resume = sid.startsWith(PREFIX) ? sid.slice(PREFIX.length) : null;
    let prompt = request.instruction;
    if (resume === null) prompt = `${request.system_prompt}\n\n${prompt}`;
    const missing = unavailable(request);
    if (missing.length > 0) prompt += `\n\n(Unavailable on this engine: ${missing.join("; ")}.)`;
    const key = this.secrets.get(GOOGLE_KEY);
    const tmp = mkdtempSync(path.join(tmpdir(), "luxebots-google-"));
    try {
      return await this.exec(request, resume, prompt, key, tmp, trace, signal);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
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
      request.effort,
    ];
    if (resume !== null) argv.push("--conversation", resume);
    if (request.output_schema !== null) {
      const schema = path.join(tmp, "schema.json");
      writeFileSync(schema, JSON.stringify(request.output_schema), "utf8");
      argv.push("--json-schema", schema);
    }
    return argv;
  }

  private async exec(
    request: BrainRequest,
    resume: string | null,
    prompt: string,
    key: string | null,
    tmp: string,
    trace: Trace | undefined,
    signal: AbortSignal | undefined,
  ): Promise<BrainResult> {
    if (signal?.aborted) throw abortError(signal);
    const model = modelOf(request.model);
    const argv = this.argv(request, model, resume, key, tmp);
    // The key reaches agy through its environment for this run only; the plan's login is agy's own.
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) if (/^GEMINI_API_KEY$/i.test(name)) delete env[name];
    if (key !== null) env.GEMINI_API_KEY = key;
    const redact = (text: string): string => (key === null ? text : text.replaceAll(key, "[key]"));
    const started = performance.now();
    const saidFile = path.join(tmp, "said.txt");
    const said = openSync(saidFile, "w");
    let proc: ChildProcess;
    try {
      proc = await launch(argv[0], argv.slice(1), {
        cwd: request.cwd,
        env,
        stdio: ["pipe", "pipe", said],
      });
    } catch (e) {
      throw new BrainError(`google: cannot start ${argv[0]}: ${redact(errorText(e))}`);
    } finally {
      closeSync(said);
    }
    const run = new Run(request.output_schema !== null, trace, redact);
    try {
      const out = proc.stdout as NodeJS.ReadableStream;
      const stdin = proc.stdin as NodeJS.WritableStream;
      stdin.on("error", () => undefined); // agy ended before reading all of it: its exit says why
      stdin.end(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`, "utf8");
      const lines = createInterface({ input: out, crlfDelay: Number.POSITIVE_INFINITY });
      await abortable(
        (async () => {
          for await (const line of lines) run.feed(line);
          if (proc.exitCode === null && proc.signalCode === null) {
            await new Promise((r) => proc.once("exit", r));
          }
        })(),
        signal,
      );
    } catch (e) {
      // the human pressed Stop (or we are being torn down)
      await stop(proc);
      throw e;
    }
    const tail = redact(readFileSync(saidFile, "utf8").trim().slice(-TAIL));
    return run.finish(
      proc.exitCode,
      tail,
      Math.trunc(performance.now() - started),
      key === null ? null : model,
    );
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

const asText = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** Folds the events of one run into a result, tracing the visible ones. */
class Run {
  private conversation: string | null = null;
  private result: AgyResult | null = null;
  private readonly said = new Map<number, string>(); // step -> the answer so far
  private readonly opened = new Set<number>(); // tool steps whose `tool_use` is traced
  private readonly trace: Trace;
  private readonly structured: boolean;
  private readonly redact: (text: string) => string;

  constructor(structured: boolean, trace: Trace | undefined, redact: (text: string) => string) {
    this.structured = structured;
    this.trace = trace ?? (() => undefined);
    this.redact = redact;
  }

  feed(line: string): void {
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      return; // a log line among the events
    }
    if (typeof ev !== "object" || ev === null || Array.isArray(ev)) return;
    const e = ev as AgyEvent; // the one cast: the boundary with the agy CLI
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
            text: JSON.stringify(input).slice(0, SNIPPET),
            tool: s.tool_name ?? "",
            input,
            call,
          }),
        );
      } else if (s.state === "DONE" || s.state === "ERROR") {
        const failed = s.state === "ERROR";
        const shown = failed ? info.error?.message : info.output;
        const { text, ...clip } = clipText(shown == null ? "" : asText(shown), "head");
        const input = {
          ...(failed ? { is_error: true } : {}),
          ...(s.duration_seconds === undefined
            ? {}
            : { duration_ms: Math.round(s.duration_seconds * 1000) }),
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

  finish(code: number | null, tail: string, ms: number, priceModel: string | null): BrainResult {
    const r = this.result;
    if (this.conversation === null) {
      throw new BrainError(`google failed to start (exit ${code}): ${tail}`);
    }
    let error: string | null = null;
    if (r === null) error = tail || `agy exited with code ${code} without a result`;
    else if (r.status !== "SUCCESS")
      error = this.redact(r.error ? asText(r.error) : String(r.status));
    const response = r?.response ?? "";
    let structured: unknown = null;
    if (error === null && this.structured) {
      structured = r?.structured_output ?? null;
      if (structured === null) {
        try {
          structured = JSON.parse(response);
        } catch {
          error = `google returned no JSON: ${response.slice(0, SNIPPET)}`;
        }
      }
    }
    const u = r?.usage ?? {};
    const usage: Usage = r?.usage
      ? {
          ...NO_USAGE,
          input: u.input_tokens || 0,
          cache_read: u.cache_read_tokens || 0,
          output: u.output_tokens || 0,
        }
      : NO_USAGE;
    // the plan reports no price: only a key's run is priced
    const cost = runCost(
      usage,
      priceModel === null ? 0.0 : priced(priceModel, usage),
      ms,
      error !== null,
    );
    let shown: string | null = null;
    if (error) shown = error;
    else if (structured !== null) shown = describe(structured);
    this.trace(resultEvent(cost, shown));
    return newBrainResult({
      session_id: PREFIX + this.conversation,
      text: response,
      structured,
      cost_usd: cost.cost_usd,
      is_error: error !== null,
      error,
      usage,
    });
  }
}
