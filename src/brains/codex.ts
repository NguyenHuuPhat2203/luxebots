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
  namedModel,
  type ProcessEnd,
  type ProcessPlan,
  parseEvent,
  READ_ONLY_NOTES,
} from "./cli.ts";

const SESSION_PREFIX = "openai:";
export const OPENAI_KEY: string = "openai.api_key";
const PROMPT_FROM_STDIN = "-";

export function isOpenAI(model: string): boolean {
  return isFamilyModel("openai", model);
}

function mcpArgumentsOf(rawArguments: unknown): Record<string, unknown> | null {
  let parsed: unknown = rawArguments;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? { ...parsed }
    : null;
}

const ENGINE: Engine = {
  name: "codex",
  prefix: SESSION_PREFIX,
  notInstalled: "codex: the codex CLI is not installed (not on PATH)",
  untrusted: "codex reads the whole machine and does what a repo's files say",
  notes: READ_ONLY_NOTES,
};

export class CodexBrain extends CliBrain {
  private readonly secrets: Secrets;

  constructor(secrets: Secrets, command?: string[]) {
    super(ENGINE, command ?? [which("codex") ?? ""]);
    this.secrets = secrets;
  }

  protected override plan(launch: Launch): ProcessPlan {
    const { CODEX_API_KEY: _ambientKey, ...env } = process.env;
    const key: string | null = this.secrets.get(OPENAI_KEY);
    return {
      argv: this.argv(launch),
      env: key === null ? env : { ...env, CODEX_API_KEY: key },
      stdin: launch.prompt,
      scrub: keyScrubber(key),
      fold: new CodexFold(launch.request.outputSchema !== null, launch.trace),
    };
  }

  private argv({ request, resumeId, scratchDirectory }: Launch): string[] {
    const argv: string[] = [...this.command, "exec"];
    if (resumeId) argv.push("resume");
    argv.push("--json", "--skip-git-repo-check", "--ignore-user-config");
    argv.push(...(resumeId ? ["-c", 'sandbox_mode="read-only"'] : ["-s", "read-only"]));
    if (!resumeId) argv.push("-C", request.cwd);
    const model: string | null = namedModel("openai", request.model);
    if (model !== null) argv.push("-m", model);
    const effort: string = request.effort === "max" ? "xhigh" : request.effort;
    argv.push("-c", `model_reasoning_effort="${effort}"`);
    argv.push(...schemaArguments(request, scratchDirectory));
    argv.push(...imageArguments(request, scratchDirectory));
    if (resumeId) argv.push(resumeId);
    return [...argv, PROMPT_FROM_STDIN];
  }
}

function schemaArguments(request: BrainRequest, scratchDirectory: string): string[] {
  if (request.outputSchema === null) return [];
  const schema: string = path.join(scratchDirectory, "schema.json");
  writeFileSync(schema, JSON.stringify(request.outputSchema), "utf8");
  return ["--output-schema", schema];
}

function imageArguments(request: BrainRequest, scratchDirectory: string): string[] {
  const pictures: BrainRequest["images"] = request.images.filter(
    (attachment) => attachment.mediaType !== PDF,
  );
  return pictures.flatMap((picture, index) => {
    const extension: string =
      picture.mediaType.slice(picture.mediaType.lastIndexOf("/") + 1) || "png";
    const file: string = path.join(scratchDirectory, `image${index}.${extension}`);
    writeFileSync(file, Buffer.from(picture.data, "base64"));
    return ["-i", file];
  });
}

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

interface ItemSeen {
  readonly item: CodexItem;
  readonly call: string | null;
  readonly durationMs: number | undefined;
}

type Show = (seen: ItemSeen) => void;

interface ToolUse {
  readonly tool: string;
  readonly call: string | null;
  readonly text: string;
  readonly input: Record<string, unknown> | null;
}

function usageOf(usage: NonNullable<CodexEvent["usage"]>): Usage {
  const cached: number = usage.cached_input_tokens || 0;
  return {
    input: (usage.input_tokens || 0) - cached,
    cacheRead: cached,
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: usage.output_tokens || 0,
    context: 0,
  };
}

class CodexFold implements Fold {
  private thread: string | null = null;
  private text: string = "";
  private failed: string | null = null;
  private lastTransientError: string = "";
  private isTurnCompleted: boolean = false;
  private usage: Usage | null = null;
  private readonly trace: TraceListener;
  private readonly startedAt: Map<string, number> = new Map();
  private readonly isStructured: boolean;

  constructor(isStructured: boolean, trace: TraceListener | undefined) {
    this.isStructured = isStructured;
    this.trace = trace ?? ((): void => {});
  }

  feed(line: string): void {
    const event: CodexEvent | null = parseEvent<CodexEvent>(line);
    if (event === null) return;
    const kind: string | undefined = event.type;
    if (kind === "thread.started") {
      this.thread = event.thread_id ?? null;
    } else if (kind === "error") {
      this.lastTransientError = event.message || "";
    } else if (kind === "turn.failed") {
      this.failed = event.error?.message || this.lastTransientError || "failed";
    } else if (kind === "turn.completed") {
      this.isTurnCompleted = true;
      this.usage = usageOf(event.usage ?? {});
    } else if (kind === "item.started") {
      this.showItem("started", event.item ?? {});
    } else if (kind === "item.completed") {
      this.showItem("completed", event.item ?? {});
    }
  }

  private readonly shows: Readonly<Record<string, Partial<Record<Phase, Show>>>> = {
    agent_message: { completed: ({ item }: ItemSeen): void => this.say(item) },
    reasoning: { completed: ({ item }: ItemSeen): void => this.think(item) },
    command_execution: {
      started: ({ item, call }: ItemSeen): void => this.commandStarted(item, call),
      completed: (seen: ItemSeen): void => this.commandDone(seen),
    },
    mcp_tool_call: {
      started: ({ item, call }: ItemSeen): void =>
        this.use({
          tool: `${item.server}.${item.tool}`,
          call,
          text: String(item.arguments || "").slice(0, TRACE_SNIPPET_CHARS),
          input: mcpArgumentsOf(item.arguments),
        }),
      completed: (seen: ItemSeen): void => this.mcpDone(seen),
    },
    web_search: {
      started: ({ item, call }: ItemSeen): void => {
        const query: string = item.query || "";
        this.use({ tool: "WebSearch", call, text: query, input: { query } });
      },
      completed: (seen: ItemSeen): void => this.finished("WebSearch", seen),
    },
    file_change: {
      started: ({ item, call }: ItemSeen): void => {
        const files: string = (item.changes ?? []).map((change) => change.path ?? "").join(", ");
        this.use({ tool: "FileChange", call, text: files, input: { path: files } });
      },
      completed: (seen: ItemSeen): void => this.finished("FileChange", seen),
    },
  };

  private showItem(phase: Phase, item: CodexItem): void {
    const call: string | null = item.id ?? null;
    let durationMs: number | undefined;
    if (call !== null && phase === "started") this.startedAt.set(call, performance.now());
    if (call !== null && phase === "completed") {
      const started: number | undefined = this.startedAt.get(call);
      this.startedAt.delete(call);
      if (started !== undefined) durationMs = Math.round(performance.now() - started);
    }
    this.shows[item.type ?? ""]?.[phase]?.({ item, call, durationMs });
  }

  private say(item: CodexItem): void {
    this.text = item.text || "";
    if (!this.isStructured && this.text.trim() !== "") {
      this.trace(newTraceEvent({ kind: "text", text: this.text }));
    }
  }

  private think(item: CodexItem): void {
    if ((item.text || "").trim() === "") return;
    this.trace(newTraceEvent({ kind: "text", text: item.text || "", input: { thinking: true } }));
  }

  private use(toolUse: ToolUse): void {
    this.trace(newTraceEvent({ kind: "tool_use", ...toolUse }));
  }

  private finished(tool: string, { call, durationMs }: ItemSeen): void {
    const input: Record<string, unknown> = durationMs === undefined ? {} : { durationMs };
    this.trace(newTraceEvent({ kind: "tool_result", text: "", input, call, tool }));
  }

  private commandStarted(item: CodexItem, call: string | null): void {
    const command: string = item.command || "";
    this.use({ tool: "Bash", call, text: command, input: { command } });
  }

  private commandDone({ item, call, durationMs }: ItemSeen): void {
    const whole: string = String(item.aggregated_output || "").trim();
    const { text, ...clipped }: ClippedText = clipText(whole, "tail");
    const view: ReturnType<typeof viewOf> = viewOf(item.command || "", whole);
    const exitCode: number | null = item.exit_code ?? null;
    const input: Record<string, unknown> = {
      ...toolResultInput({
        isFailed: exitCode !== null && exitCode !== 0,
        durationMs,
        clipped,
      }),
      ...(exitCode === null ? {} : { exitCode }),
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

  private mcpDone({ item, call, durationMs }: ItemSeen): void {
    const said: string = (item.result?.content ?? [])
      .map((part) => part.text ?? "")
      .filter(Boolean)
      .join("\n");
    const isFailed: boolean = item.error != null;
    const { text, ...clipped }: ClippedText = clipText(
      isFailed ? (item.error?.message ?? "") : said,
      "head",
    );
    const input: Record<string, unknown> = toolResultInput({ isFailed, durationMs, clipped });
    const tool: string = `${item.server}.${item.tool}`;
    this.trace(newTraceEvent({ kind: "tool_result", text, input, call, tool }));
  }

  finish({ exitCode, stderrTail, durationMs }: ProcessEnd): BrainResult {
    if (this.thread === null) {
      throw new BrainError(
        `codex failed to start (exit ${exitCode}): ${this.lastTransientError || stderrTail}`,
      );
    }
    let error: string | null = this.failed;
    if (error === null && !this.isTurnCompleted) {
      error =
        this.lastTransientError ||
        stderrTail ||
        `codex exited with code ${exitCode} without a result`;
    }
    let structured: unknown = null;
    if (error === null && this.isStructured) {
      try {
        structured = JSON.parse(this.text);
      } catch {
        error = `codex returned no JSON: ${this.text.slice(0, TRACE_SNIPPET_CHARS)}`;
      }
    }
    return conclude({
      trace: this.trace,
      sessionId: SESSION_PREFIX + this.thread,
      text: this.text,
      structured,
      error,
      usage: this.usage,
      costUsd: 0.0,
      durationMs,
    });
  }
}

export const openaiRoute = (brain: Brain | null): ProviderRoute =>
  cliRoute({ name: "OpenAI", family: "openai", brain });
