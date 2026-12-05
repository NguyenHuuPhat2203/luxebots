/**
 * The `openai` provider: OpenAI's models through the Codex CLI, `codex exec --json`, one process
 * per request. Read-only roles only (it reviews, Claude writes): it runs in Codex's read-only
 * sandbox and refuses a request that needs to write files or run commands. Signed in one of two
 * ways: `openai.api_key` in the home's `Secrets` (`/login openai api-key <key>`), handed to the
 * child as `CODEX_API_KEY`; without one, the ChatGPT subscription the Codex CLI itself signed
 * in (`~/.codex`), which luxebots never reads.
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
import { viewOf } from "../repo/widgets.ts";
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

/** Its sessions' prefix (`openai:<thread>`) and its models' (`openai/<name>`). */
const PREFIX = "openai:";
const MODEL = "openai/";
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
export const OPENAI_KEY = "openai.api_key";

/** `openai` = Codex's default model; `openai/<name>` picks the model `<name>`. */
export function isOpenAI(model: string): boolean {
  return model === "openai" || model.startsWith(MODEL);
}

/** What a request without any special ask looks like: the baseline for "was this field set". */
const PLAIN = newBrainRequest({ system_prompt: "", instruction: "", cwd: "" });

/** The note a request field earns in the prompt when the caller set it; null: Codex honours the field, or it needs none. */
type Note = ((request: BrainRequest) => string | null) | null;

const named = (name: string, set: boolean): string | null => (set ? name : null);

/** An MCP call's arguments (an object, or JSON text of one) as the `input` of its `tool_use`; null when they are neither. */
function argsOf(arguments_: unknown): Record<string, unknown> | null {
  let a = arguments_;
  if (typeof a === "string") {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  return a !== null && typeof a === "object" && !Array.isArray(a)
    ? (a as Record<string, unknown>)
    : null;
}

/**
 * What the request asks of its engine that Codex cannot do here, field by field, as the
 * prompt names it, so the model does not plan with a team or a limit it does not have. The
 * table names every `BrainRequest` field: a new one does not compile until it is given a
 * note or null. The keys' order is the note's order. A field counts when the caller set
 * it: `max_calls`, `max_budget_usd` and `sandbox` when they differ from `newBrainRequest`'s.
 * `tools` is null (the read-only sandbox is the limit, and `run` refuses the writers) and
 * so is `claude_code` (Claude Code's repo settings: no meaning here). `approval` is named when
 * it asks (not `yolo`); `can_use_tool` is its handler, so it is null.
 */
const NOTES = {
  functions: (r) =>
    r.functions.length > 0 ? `tools ${r.functions.map((f) => f.name).join(", ")}` : null,
  subagents: (r) =>
    r.subagents.length > 0 ? `subagents ${r.subagents.map((s) => s.name).join(", ")}` : null,
  after_edits: (r) => named("after_edits", r.after_edits.length > 0),
  max_calls: (r) => named("max_calls", r.max_calls !== PLAIN.max_calls),
  max_budget_usd: (r) => named("max_budget_usd", r.max_budget_usd !== PLAIN.max_budget_usd),
  sandbox: (r) => named("sandbox", JSON.stringify(r.sandbox) !== JSON.stringify(PLAIN.sandbox)),
  cache_ttl: (r) => named("cache_ttl", r.cache_ttl !== null),
  steers: (r) => named("steers", r.steers !== null),
  on_delivered: null, // named with `steers`: Codex reads no message typed meanwhile, so a steer waits for the next turn
  on_control: null, // named with `subagents`: it has none to stop
  before_write: (r) => named("before_write", r.before_write !== null),
  read_root: null, // refused in `run`: Codex reads the whole machine, so it cannot honour it
  web: null, // Codex has no web tool here
  watch_shell: null, // Codex only reads: none of its commands changes a file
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
  tools: null,
  output_schema: null,
  images: null,
  claude_code: null,
  trusted: null, // refused in `run` when false: Codex reads the repo's AGENTS.md and the whole machine
} satisfies Record<keyof BrainRequest, Note>;

function unavailable(request: BrainRequest): string[] {
  return Object.values(NOTES).flatMap((note) => (note === null ? [] : (note(request) ?? [])));
}

export class CodexBrain extends Brain {
  private readonly command: string[];
  private readonly secrets: Secrets | null;

  /** `secrets`: where `openai.api_key` is kept (null: always the Codex CLI's own sign-in). */
  constructor(command?: string[], secrets: Secrets | null = null) {
    super();
    this.command = command ?? [which("codex") ?? ""];
    this.secrets = secrets;
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (this.command[0] === "")
      throw new Unsupported("codex: the codex CLI is not installed (not on PATH)");
    const writing = request.tools.filter((t) => FILE_WRITERS.has(t) || t === "Bash").sort();
    if (writing.length > 0) {
      throw new Unsupported(
        `codex runs read-only roles here; the role needs ${writing.join(", ")}`,
      );
    }
    if (request.read_root !== null) {
      throw new Unsupported("codex cannot keep its reads inside the repo, as this chat needs");
    }
    if (!request.trusted) {
      throw new Unsupported(
        "codex reads the whole machine and does what a repo's files say: /trust this folder first, or put the role on a Claude model",
      );
    }
    const sid = request.session_id ?? "";
    const resume = sid.startsWith(PREFIX) ? sid.slice(PREFIX.length) : null;
    let prompt = request.instruction;
    if (resume === null) prompt = `${request.system_prompt}\n\n${prompt}`;
    const missing = unavailable(request);
    if (missing.length > 0) prompt += `\n\n(Unavailable on this engine: ${missing.join("; ")}.)`;
    const tmp = mkdtempSync(path.join(tmpdir(), "luxebots-codex-"));
    try {
      const argv = this.argv(request, resume, tmp);
      return await this.exec(argv, prompt, request, tmp, trace, signal);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  private argv(request: BrainRequest, resume: string | null, tmp: string): string[] {
    const argv = [...this.command, "exec"];
    if (resume) argv.push("resume"); // resume takes no -s / -C: sandbox by -c, directory by cwd
    // Never the user's own config.toml (its MCP servers, its sandbox): login stays theirs.
    argv.push("--json", "--skip-git-repo-check", "--ignore-user-config");
    argv.push(...(resume ? ["-c", 'sandbox_mode="read-only"'] : ["-s", "read-only"]));
    if (!resume) argv.push("-C", request.cwd);
    if (request.model.startsWith(MODEL)) argv.push("-m", request.model.slice(MODEL.length));
    argv.push("-c", `model_reasoning_effort="${request.effort}"`);
    if (request.output_schema !== null) {
      const schema = path.join(tmp, "schema.json");
      writeFileSync(schema, JSON.stringify(request.output_schema), "utf8");
      argv.push("--output-schema", schema);
    }
    request.images.forEach((img, i) => {
      const ext = img.media_type.slice(img.media_type.lastIndexOf("/") + 1) || "png";
      const file = path.join(tmp, `image${i}.${ext}`);
      writeFileSync(file, Buffer.from(img.data, "base64"));
      argv.push("-i", file);
    });
    if (resume) argv.push(resume);
    return [...argv, "-"]; // the prompt on stdin: argv is short on Windows
  }

  private async exec(
    argv: string[],
    prompt: string,
    request: BrainRequest,
    tmp: string,
    trace: Trace | undefined,
    signal: AbortSignal | undefined,
  ): Promise<BrainResult> {
    if (signal?.aborted) throw abortError(signal);
    const started = performance.now();
    const saidFile = path.join(tmp, "said.txt");
    const said = openSync(saidFile, "w");
    let proc: ChildProcess;
    // the key, when one is kept, wins over the CLI's own sign-in; without one, never a stray env key
    const { CODEX_API_KEY: _, ...env } = process.env;
    const key = this.secrets?.get(OPENAI_KEY) ?? null;
    try {
      proc = await launch(argv[0], argv.slice(1), {
        cwd: request.cwd,
        env: key === null ? env : { ...env, CODEX_API_KEY: key },
        stdio: ["pipe", "pipe", said],
      });
    } catch (e) {
      throw new BrainError(`codex: cannot start ${argv[0]}: ${errorText(e)}`);
    } finally {
      closeSync(said);
    }
    const run = new Run(request.output_schema !== null, trace);
    try {
      const out = proc.stdout as NodeJS.ReadableStream;
      const stdin = proc.stdin as NodeJS.WritableStream;
      stdin.on("error", () => undefined); // codex ended before reading all of it: its exit says why
      stdin.end(prompt, "utf8");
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
    const tail = readFileSync(saidFile, "utf8").trim().slice(-TAIL);
    return run.finish(proc.exitCode, tail, Math.trunc(performance.now() - started));
  }
}

/** The JSONL events of `codex exec --json`, as far as a run reads them. */
interface CodexEvent {
  type?: string;
  thread_id?: string;
  message?: string;
  error?: { message?: string };
  usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  item?: CodexItem;
}

interface CodexItem {
  type?: string;
  id?: string;
  text?: string;
  command?: string;
  exit_code?: number | null;
  aggregated_output?: string;
  server?: string;
  tool?: string;
  arguments?: unknown;
  query?: string;
  changes?: { path?: string }[];
  result?: { content?: { text?: string }[] } | null;
  error?: { message?: string } | null;
}

/** Folds the JSONL events of one run into a result, tracing the visible ones. */
class Run {
  private thread: string | null = null;
  private text = "";
  private failed: string | null = null;
  private lastError = "";
  private done = false;
  private usage: Usage | null = null; // null: no turn completed
  private readonly trace: Trace;
  private readonly began = new Map<string, number>(); // call -> when its item started (no clock in the item)
  private readonly structured: boolean;

  constructor(structured: boolean, trace: Trace | undefined) {
    this.structured = structured;
    this.trace = trace ?? (() => undefined);
  }

  feed(line: string): void {
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      return; // a log line among the events
    }
    if (typeof ev !== "object" || ev === null || Array.isArray(ev)) return;
    const e = ev as CodexEvent; // the one cast: the boundary with the codex CLI
    const kind = e.type;
    if (kind === "thread.started") {
      this.thread = e.thread_id ?? null;
    } else if (kind === "error") {
      this.lastError = e.message || ""; // "Reconnecting..." is not a failure
    } else if (kind === "turn.failed") {
      this.failed = e.error?.message || this.lastError || "failed";
    } else if (kind === "turn.completed") {
      this.done = true;
      const u = e.usage ?? {};
      const cached = u.cached_input_tokens || 0;
      this.usage = {
        input: (u.input_tokens || 0) - cached,
        cache_read: cached,
        cache_write: 0,
        cache_write_1h: 0,
        output: u.output_tokens || 0,
        context: 0,
      };
    } else if (kind === "item.started" || kind === "item.completed") {
      this.item(kind === "item.completed", e.item ?? {});
    }
  }

  private item(completed: boolean, item: CodexItem): void {
    const kind = item.type;
    const call = item.id ?? null;
    const took = (): { duration_ms?: number } => {
      const t0 = call === null ? undefined : this.began.get(call);
      if (call !== null) this.began.delete(call);
      return t0 === undefined ? {} : { duration_ms: Math.round(performance.now() - t0) };
    };
    if (!completed && call !== null) this.began.set(call, performance.now());
    if (kind === "agent_message" && completed) {
      this.text = item.text || "";
      if (!this.structured && this.text.trim() !== "") {
        this.trace(newTraceEvent({ kind: "text", text: this.text }));
      }
    } else if (kind === "reasoning" && completed) {
      if ((item.text || "").trim() !== "") {
        this.trace(
          newTraceEvent({ kind: "text", text: item.text || "", input: { thinking: true } }),
        );
      }
    } else if (kind === "command_execution") {
      if (!completed) {
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: item.command || "",
            tool: "Bash",
            input: { command: item.command || "" },
            call,
          }),
        );
      } else {
        const whole = String(item.aggregated_output || "").trim();
        const { text, ...clip } = clipText(whole, "tail");
        const view = viewOf(item.command || "", whole);
        const input = {
          ...(item.exit_code != null && item.exit_code !== 0 ? { is_error: true } : {}),
          ...(item.exit_code != null ? { exit_code: item.exit_code } : {}),
          ...took(),
          ...clip,
          ...(view === null ? {} : { view }),
        };
        this.trace(
          newTraceEvent({
            kind: "tool_result",
            text,
            tool: "Bash",
            input: Object.keys(input).length > 0 ? input : null,
            call,
          }),
        );
      }
    } else if (kind === "mcp_tool_call" && completed) {
      const said = (item.result?.content ?? [])
        .map((p) => p.text ?? "")
        .filter(Boolean)
        .join("\n");
      const failed = item.error != null;
      const { text, ...clip } = clipText(failed ? (item.error?.message ?? "") : said, "head");
      const input = { ...(failed ? { is_error: true } : {}), ...took(), ...clip };
      const tool = `${item.server}.${item.tool}`;
      this.trace(newTraceEvent({ kind: "tool_result", text, input, call, tool }));
    } else if ((kind === "web_search" || kind === "file_change") && completed) {
      const tool = kind === "web_search" ? "WebSearch" : "FileChange";
      this.trace(newTraceEvent({ kind: "tool_result", text: "", input: took(), call, tool }));
    } else if (!completed) {
      if (kind === "mcp_tool_call") {
        const tool = `${item.server}.${item.tool}`;
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: String(item.arguments || "").slice(0, SNIPPET),
            tool,
            input: argsOf(item.arguments),
            call,
          }),
        );
      } else if (kind === "web_search") {
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: item.query || "",
            tool: "WebSearch",
            input: { query: item.query || "" },
            call,
          }),
        );
      } else if (kind === "file_change") {
        const files = (item.changes ?? []).map((c) => c.path ?? "").join(", ");
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: files,
            tool: "FileChange",
            input: { path: files },
            call,
          }),
        );
      }
    }
  }

  finish(code: number | null, tail: string, ms: number): BrainResult {
    if (this.thread === null) {
      throw new BrainError(`codex failed to start (exit ${code}): ${this.lastError || tail}`);
    }
    let error = this.failed;
    if (error === null && !this.done) {
      error = this.lastError || tail || `codex exited with code ${code} without a result`;
    }
    let structured: unknown = null;
    if (error === null && this.structured) {
      try {
        structured = JSON.parse(this.text);
      } catch {
        error = `codex returned no JSON: ${this.text.slice(0, SNIPPET)}`;
      }
    }
    // a ChatGPT plan reports no price. ponytail: an API key's run is not priced either; a price
    // table per model (as `antigravity.ts` has) once the key is used for more than a review
    const cost = runCost(this.usage ?? NO_USAGE, 0.0, ms, error !== null);
    let shown: string | null = null;
    if (error) shown = error;
    else if (structured !== null) shown = describe(structured);
    this.trace(resultEvent(cost, shown));
    return newBrainResult({
      session_id: PREFIX + this.thread,
      text: this.text,
      structured,
      is_error: error !== null,
      error,
      usage: this.usage ?? {},
    });
  }
}

/** OpenAI as `ByModel` routes to it: `openai[/<model>]`, its sessions `openai:<thread>`; null: not on this server. */
export const openaiRoute = (brain: Brain | null): Route => ({
  name: "OpenAI",
  owns: isOpenAI,
  prefix: PREFIX,
  brain,
});
