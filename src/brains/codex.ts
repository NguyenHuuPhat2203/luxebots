/**
 * The `openai` provider: OpenAI's models through the Codex CLI, `codex exec --json`, one process
 * per request. Read-only roles only (it reviews, Claude writes): it runs in Codex's read-only
 * sandbox and refuses a request that needs to write files or run commands. Signed in one of two
 * ways: `openai.api_key` in the home's `Secrets` (`/login openai api-key <key>`), handed to the
 * child as `CODEX_API_KEY`; without one, the ChatGPT subscription the Codex CLI itself signed
 * in (`~/.codex`), which luxebots never reads.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  PDF,
  type TraceListener,
  type Usage,
} from "../core/domain.ts";
import type { Secrets } from "../core/secrets.ts";
import { viewOf } from "../repo/widgets.ts";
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
  type ProcessPlan,
  parseEvent,
  READ_ONLY_NOTES,
  scrubbing,
} from "./cli.ts";

/** Its sessions' prefix (`openai:<thread>`) and its models' (`openai/<name>`). */
const PREFIX = "openai:";
const MODEL = "openai/";
/** The store's name for the key. */
export const OPENAI_KEY = "openai.api_key";

/** `openai` = Codex's default model; `openai/<name>` picks the model `<name>`. */
export function isOpenAI(model: string): boolean {
  return model === "openai" || model.startsWith(MODEL);
}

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

const ENGINE: Engine = {
  name: "codex",
  prefix: PREFIX,
  notInstalled: "codex: the codex CLI is not installed (not on PATH)",
  untrusted: "codex reads the whole machine and does what a repo's files say",
  notes: READ_ONLY_NOTES,
};

export class CodexBrain extends CliBrain {
  private readonly secrets: Secrets;

  /** `secrets`: where `openai.api_key` is kept (none kept: the Codex CLI's own sign-in). */
  constructor(secrets: Secrets, command?: string[]) {
    super(ENGINE, command ?? [which("codex") ?? ""]);
    this.secrets = secrets;
  }

  protected override plan({ request, resume, prompt, tmp, trace }: Launch): ProcessPlan {
    // the key, when one is kept, wins over the CLI's own sign-in; without one, never a stray env key
    const { CODEX_API_KEY: _, ...env } = process.env;
    const key = this.secrets.get(OPENAI_KEY);
    const scrub = scrubbing(key);
    return {
      argv: this.argv(request, resume, tmp),
      env: key === null ? env : { ...env, CODEX_API_KEY: key },
      stdin: prompt,
      scrub,
      run: new CodexFold(request.outputSchema !== null, trace, scrub),
    };
  }

  private argv(request: BrainRequest, resume: string | null, tmp: string): string[] {
    const argv = [...this.command, "exec"];
    if (resume) argv.push("resume"); // resume takes no -s / -C: sandbox by -c, directory by cwd
    // Never the user's own config.toml (its MCP servers, its sandbox): login stays theirs.
    argv.push("--json", "--skip-git-repo-check", "--ignore-user-config");
    argv.push(...(resume ? ["-c", 'sandbox_mode="read-only"'] : ["-s", "read-only"]));
    if (!resume) argv.push("-C", request.cwd);
    if (request.model.startsWith(MODEL)) argv.push("-m", request.model.slice(MODEL.length));
    argv.push(
      "-c",
      `model_reasoning_effort="${request.effort === "max" ? "xhigh" : request.effort}"`,
    );
    if (request.outputSchema !== null) {
      const schema = path.join(tmp, "schema.json");
      writeFileSync(schema, JSON.stringify(request.outputSchema), "utf8");
      argv.push("--output-schema", schema);
    }
    const pictures = request.images.filter((i) => i.mediaType !== PDF); // `notes` says that a PDF is not read
    pictures.forEach((img, i) => {
      const ext = img.mediaType.slice(img.mediaType.lastIndexOf("/") + 1) || "png";
      const file = path.join(tmp, `image${i}.${ext}`);
      writeFileSync(file, Buffer.from(img.data, "base64"));
      argv.push("-i", file);
    });
    if (resume) argv.push(resume);
    return [...argv, "-"]; // the prompt on stdin: argv is short on Windows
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

type Phase = "started" | "completed";
type Took = () => { durationMs?: number };
/** What an item of one kind shows in one phase: `took` is how long since it started (once). */
type Show = (item: CodexItem, call: string | null, took: Took) => void;

/** Folds the JSONL events of one run into a result, tracing the visible ones. */
class CodexFold implements Fold {
  private thread: string | null = null;
  private text = "";
  private failed: string | null = null;
  private lastError = "";
  private done = false;
  private usage: Usage | null = null; // null: no turn completed
  private readonly trace: TraceListener;
  private readonly began = new Map<string, number>(); // call -> when its item started (no clock in the item)
  private readonly structured: boolean;
  private readonly scrub: (text: string) => string;

  constructor(
    structured: boolean,
    trace: TraceListener | undefined,
    scrub: (text: string) => string,
  ) {
    this.structured = structured;
    this.trace = trace ?? (() => undefined);
    this.scrub = scrub;
  }

  feed(line: string): void {
    const e = parseEvent<CodexEvent>(line);
    if (e === null) return; // a log line among the events
    const kind = e.type;
    if (kind === "thread.started") {
      this.thread = e.thread_id ?? null;
    } else if (kind === "error") {
      this.lastError = this.scrub(e.message || ""); // "Reconnecting..." is not a failure
    } else if (kind === "turn.failed") {
      this.failed = this.scrub(e.error?.message || "") || this.lastError || "failed";
    } else if (kind === "turn.completed") {
      this.done = true;
      const u = e.usage ?? {};
      const cached = u.cached_input_tokens || 0;
      this.usage = {
        input: (u.input_tokens || 0) - cached,
        cacheRead: cached,
        cacheWrite: 0,
        cacheWrite1h: 0,
        output: u.output_tokens || 0,
        context: 0,
      };
    } else if (kind === "item.started" || kind === "item.completed") {
      this.item(kind === "item.completed", e.item ?? {});
    }
  }

  /** What each kind of item shows when it starts and when it completes; a kind or a phase not here shows nothing. */
  private readonly items: Readonly<Record<string, Partial<Record<Phase, Show>>>> = {
    agent_message: { completed: (item) => this.say(item) },
    reasoning: { completed: (item) => this.think(item) },
    command_execution: {
      started: (item, call) => this.commandStarted(item, call),
      completed: (item, call, took) => this.commandDone(item, call, took),
    },
    mcp_tool_call: {
      started: (item, call) =>
        this.use(`${item.server}.${item.tool}`, call, {
          text: String(item.arguments || "").slice(0, TRACE_SNIPPET_CHARS),
          input: argsOf(item.arguments),
        }),
      completed: (item, call, took) => this.mcpDone(item, call, took),
    },
    web_search: {
      started: (item, call) =>
        this.use("WebSearch", call, {
          text: item.query || "",
          input: { query: item.query || "" },
        }),
      completed: (_item, call, took) => this.resulted("WebSearch", call, took),
    },
    file_change: {
      started: (item, call) => {
        const files = (item.changes ?? []).map((c) => c.path ?? "").join(", ");
        this.use("FileChange", call, { text: files, input: { path: files } });
      },
      completed: (_item, call, took) => this.resulted("FileChange", call, took),
    },
  };

  private item(completed: boolean, item: CodexItem): void {
    const call = item.id ?? null;
    const took = (): { durationMs?: number } => {
      const t0 = call === null ? undefined : this.began.get(call);
      if (call !== null) this.began.delete(call);
      return t0 === undefined ? {} : { durationMs: Math.round(performance.now() - t0) };
    };
    if (!completed && call !== null) this.began.set(call, performance.now());
    this.items[item.type ?? ""]?.[completed ? "completed" : "started"]?.(item, call, took);
  }

  private say(item: CodexItem): void {
    this.text = item.text || "";
    if (!this.structured && this.text.trim() !== "") {
      this.trace(newTraceEvent({ kind: "text", text: this.text }));
    }
  }

  private think(item: CodexItem): void {
    if ((item.text || "").trim() === "") return;
    this.trace(newTraceEvent({ kind: "text", text: item.text || "", input: { thinking: true } }));
  }

  /** A `tool_use` line for `tool`. */
  private use(
    tool: string,
    call: string | null,
    shown: { text: string; input: Record<string, unknown> | null },
  ): void {
    this.trace(newTraceEvent({ kind: "tool_use", tool, call, ...shown }));
  }

  /** The `tool_result` line of a tool with nothing to show but how long it took. */
  private resulted(tool: string, call: string | null, took: Took): void {
    this.trace(newTraceEvent({ kind: "tool_result", text: "", input: took(), call, tool }));
  }

  private commandStarted(item: CodexItem, call: string | null): void {
    this.use("Bash", call, {
      text: item.command || "",
      input: { command: item.command || "" },
    });
  }

  private commandDone(item: CodexItem, call: string | null, took: Took): void {
    const whole = String(item.aggregated_output || "").trim();
    const { text, ...clip } = clipText(whole, "tail");
    const view = viewOf(item.command || "", whole);
    const input = {
      ...(item.exit_code != null && item.exit_code !== 0 ? { isError: true } : {}),
      ...(item.exit_code != null ? { exitCode: item.exit_code } : {}),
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

  private mcpDone(item: CodexItem, call: string | null, took: Took): void {
    const said = (item.result?.content ?? [])
      .map((p) => p.text ?? "")
      .filter(Boolean)
      .join("\n");
    const failed = item.error != null;
    const { text, ...clip } = clipText(failed ? (item.error?.message ?? "") : said, "head");
    const input = { ...(failed ? { isError: true } : {}), ...took(), ...clip };
    const tool = `${item.server}.${item.tool}`;
    this.trace(newTraceEvent({ kind: "tool_result", text, input, call, tool }));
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
        error = `codex returned no JSON: ${this.text.slice(0, TRACE_SNIPPET_CHARS)}`;
      }
    }
    // a ChatGPT plan reports no price. ponytail: an API key's run is not priced either; a price
    // table per model (as `antigravity.ts` has) once the key is used for more than a review
    return conclude({
      trace: this.trace,
      sessionId: PREFIX + this.thread,
      text: this.text,
      structured,
      error,
      usage: this.usage,
      costUsd: 0.0,
      ms,
    });
  }
}

/** OpenAI as `ByModel` routes to it: `openai[/<model>]`, its sessions `openai:<thread>`; null: not on this server. */
export const openaiRoute = (brain: Brain | null): ProviderRoute => ({
  name: "OpenAI",
  owns: isOpenAI,
  prefix: PREFIX,
  brain,
});
