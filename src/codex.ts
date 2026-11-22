/**
 * Codex as a second model provider: `codex exec --json`, one process per request.
 * Read-only roles only (Codex reviews, Claude writes): it runs in Codex's read-only sandbox
 * and refuses a request that needs to write files or run commands.
 */
import type { ChildProcess } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { abortable } from "./aio.ts";
import { Brain, BrainError, effortOf, resultEvent, SNIPPET } from "./brain.ts";
import { errorText, which } from "./compat.ts";
import {
  type BrainRequest,
  type BrainResult,
  describe,
  FILE_WRITERS,
  newBrainRequest,
  newBrainResult,
  newTraceEvent,
  type RunCost,
  type Trace,
  type Usage,
} from "./domain.ts";
import { launch, stop } from "./proc.ts";

const PREFIX = "codex:";
const TAIL = 800;

/** `codex` = Codex's default model; `codex:<name>` picks the model `<name>`. */
export function isCodex(model: string): boolean {
  return model === "codex" || model.startsWith(PREFIX);
}

/** What a request without any special ask looks like: the baseline for "was this field set". */
const PLAIN = newBrainRequest({ system_prompt: "", instruction: "", cwd: "" });

/**
 * What the request asks of its engine that Codex cannot do here, as the prompt names it, so
 * the model does not plan with a team or a limit it does not have. A field counts when the
 * caller set it: `max_turns`, `max_budget_usd` and `sandbox` when they differ from
 * `newBrainRequest`'s. Not listed: `tools` (the read-only sandbox is the limit, and `run`
 * refuses the writers) and `claude_code` (Claude Code's repo settings: no meaning here).
 */
function unavailable(request: BrainRequest): string[] {
  const asked: [string, boolean][] = [
    [`tools ${request.functions.map((f) => f.name).join(", ")}`, request.functions.length > 0],
    [`subagents ${request.subagents.map((s) => s.name).join(", ")}`, request.subagents.length > 0],
    ["after_edits", request.after_edits.length > 0],
    ["max_turns", request.max_turns !== PLAIN.max_turns],
    ["max_budget_usd", request.max_budget_usd !== PLAIN.max_budget_usd],
    ["sandbox", JSON.stringify(request.sandbox) !== JSON.stringify(PLAIN.sandbox)],
    ["cache_ttl", request.cache_ttl !== null],
    ["follow_ups", request.follow_ups !== null],
    ["before_write", request.before_write !== null],
    ["before_stop", request.before_stop !== null],
  ];
  return asked.filter(([, set]) => set).map(([what]) => what);
}

export class CodexBrain extends Brain {
  private readonly command: string[];

  constructor(command?: string[]) {
    super();
    this.command = command ?? [which("codex") ?? ""];
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (this.command[0] === "")
      throw new BrainError("codex: the codex CLI is not installed (not on PATH)");
    const writing = request.tools.filter((t) => FILE_WRITERS.has(t) || t === "Bash").sort();
    if (writing.length > 0) {
      throw new BrainError(`codex runs read-only roles here; the role needs ${writing.join(", ")}`);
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
    if (!resume) argv.push("-C", String(request.cwd));
    if (request.model.startsWith(PREFIX)) argv.push("-m", request.model.slice(PREFIX.length));
    const effort = effortOf(request.effort);
    if (effort !== undefined) argv.push("-c", `model_reasoning_effort="${effort}"`);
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
    signal?.throwIfAborted();
    const started = performance.now();
    mkdirSync(tmp, { recursive: true });
    const saidFile = path.join(tmp, "said.txt");
    const said = openSync(saidFile, "w");
    let proc: ChildProcess;
    try {
      proc = await launch(argv[0], argv.slice(1), {
        cwd: request.cwd,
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
}

/** Folds the JSONL events of one run into a result, tracing the visible ones. */
class Run {
  private thread: string | null = null;
  private text = "";
  private failed: string | null = null;
  private lastError = "";
  private done = false;
  private usage: Partial<Usage> = {};
  private readonly trace: Trace;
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
    if (kind === "agent_message" && completed) {
      this.text = item.text || "";
      if (!this.structured && this.text.trim() !== "") {
        this.trace(newTraceEvent({ kind: "text", text: this.text }));
      }
    } else if (kind === "command_execution") {
      if (!completed) {
        this.trace(
          newTraceEvent({ kind: "tool_use", text: item.command || "", tool: "Bash", call }),
        );
      } else {
        const bad = item.exit_code !== 0 && item.exit_code !== null && item.exit_code !== undefined;
        const out = String(item.aggregated_output || "")
          .trim()
          .slice(0, SNIPPET);
        this.trace(
          newTraceEvent({
            kind: "tool_result",
            text: out,
            input: bad ? { is_error: true } : null,
            call,
          }),
        );
      }
    } else if (!completed) {
      if (kind === "mcp_tool_call") {
        const tool = `${item.server}.${item.tool}`;
        this.trace(
          newTraceEvent({
            kind: "tool_use",
            text: String(item.arguments || "").slice(0, SNIPPET),
            tool,
            call,
          }),
        );
      } else if (kind === "web_search") {
        this.trace(
          newTraceEvent({ kind: "tool_use", text: item.query || "", tool: "WebSearch", call }),
        );
      } else if (kind === "file_change") {
        const files = (item.changes ?? []).map((c) => c.path ?? "").join(", ");
        this.trace(newTraceEvent({ kind: "tool_use", text: files, tool: "FileChange", call }));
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
    const tokens =
      (this.usage.input ?? 0) + (this.usage.cache_read ?? 0) + (this.usage.output ?? 0);
    const cost: RunCost = {
      cost_usd: 0.0, // a ChatGPT plan reports no price
      tokens,
      duration_ms: ms,
      context_tokens: 0,
      output_tokens: this.usage.output ?? 0,
      is_error: error !== null,
    };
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
      usage: this.usage,
    });
  }
}

/**
 * Routes by model: Codex requests to `codex`, the rest to `main`. A conversation never
 * crosses providers: a session id of the other one is dropped.
 */
export class WithCodex extends Brain {
  private readonly main: Brain;
  private readonly codex: Brain | null;

  constructor(main: Brain, codex: Brain | null) {
    super();
    this.main = main;
    this.codex = codex;
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const use = isCodex(request.model);
    const sid = request.session_id ?? "";
    let req = request;
    if (sid !== "" && sid.startsWith(PREFIX) !== use) {
      // the other provider's conversation
      req = { ...request, session_id: null };
    }
    if (!use) return await this.main.run(req, trace, signal);
    if (this.codex === null) throw new BrainError("Codex is not available on this server");
    return await this.codex.run(req, trace, signal);
  }
}
