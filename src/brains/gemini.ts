/**
 * Gemini as a model provider through the Gemini API's REST `generateContent`, with luxebots
 * running the tool loop itself: no SDK, no CLI. Read-only roles only: it has `Read`, `Glob` and
 * `Grep` of its own, kept inside the repo, plus the harness's tools a run is lent (QA's browser,
 * recall), and refuses a request that needs to write files or run commands. The key lives sealed
 * (`std/seal.ts`) in `<home>/gemini_api_key` (`/gemini key <key>`, typed in the web UI); a
 * conversation is kept in `<home>/gemini/<id>.json`, since the API keeps none.
 */
import { randomUUID } from "node:crypto";
import { globSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import {
  type BrainRequest,
  type BrainResult,
  describe,
  FILE_WRITERS,
  type HarnessTool,
  newBrainResult,
  newTraceEvent,
  type Trace,
  type Usage,
} from "../core/domain.ts";
import { abortError, isAbort } from "../std/aio.ts";
import { errorText, isFile, relativeTo, resolveReal, ValueError } from "../std/compat.ts";
import { type Sealer, seal, unseal } from "../std/seal.ts";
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

const PREFIX = "gemini:";
const API = "https://generativelanguage.googleapis.com/v1beta";
const HTTP_TIMEOUT_MS = 300_000;

/** The models offered, USD per 1M tokens (input, output), from Google's model list of 2026-12. */
export const GEMINI_MODELS: Readonly<Record<string, readonly [number, number]>> = {
  "gemini-4-hydrogen": [1.5, 7.5],
  "gemini-4-neon": [3, 15],
  "gemini-4-carbon": [4, 20],
  "gemini-3.5-flash-lite": [0.3, 2.5],
};
const DEFAULT_MODEL = "gemini-4-hydrogen";

/** `gemini` = Gemini's default model; `gemini:<name>` picks the model `<name>`. */
export function isGemini(model: string): boolean {
  return model === "gemini" || model.startsWith(PREFIX);
}

/** The model a `gemini[:<name>]` choice stands for. */
const modelOf = (model: string): string =>
  model.startsWith(PREFIX) ? model.slice(PREFIX.length) : DEFAULT_MODEL;

/** Gemini as `ByModel` routes to it: `gemini[:<model>]`, its sessions `gemini:<id>`; null: not on this server. */
export const geminiRoute = (brain: Brain | null): Route => ({
  name: "Gemini",
  owns: isGemini,
  prefix: PREFIX,
  brain,
});

/** Folders a search never walks: dependencies, builds, git's and luxebots' own. */
const SKIP = /^(\.git|\.luxebots|node_modules|\.venv|venv|dist|build|target|__pycache__)$/;
/** Folders no tool reads at all: git's and luxebots' own. */
const SEALED = /(^|\/)(\.git|\.luxebots)(\/|$)/;
/** How many files a search reads, and how many lines a `Grep` returns. */
const SEARCH_FILES = 5000;
const GREP_LINES = 200;
const READ_LINES = 2000;

/** One part of a Gemini message, as far as the run reads or writes it (the rest is kept as is). */
interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  inlineData?: { mimeType: string; data: string };
}

interface Content {
  role: "user" | "model";
  parts: Part[];
}

interface Answer {
  candidates?: { content?: Content; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

/** A tool the model may call: its declaration, and what it does. */
interface Tool {
  readonly name: string;
  readonly description: string;
  readonly schema: Record<string, unknown>;
  run(input: Record<string, unknown>): Promise<string>;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** `file` inside `root` as an absolute path; a `ValueError` when it is outside, or git's or luxebots' own. */
function inside(root: string, file: string): string {
  const real = resolveReal(path.resolve(root, file || "."));
  const rel = relativeTo(resolveReal(root), real);
  if (rel === null || SEALED.test(rel)) {
    throw new ValueError(`${file} is outside the repo: reads stay inside it`);
  }
  return real;
}

/** A folder a search does not walk into, whether `globSync` hands it as a path or a `Dirent`. */
const skipped = (p: unknown): boolean =>
  SKIP.test(path.basename(typeof p === "string" ? p : String((p as { name?: string }).name)));

/** The repo's files under `dir` matching `pattern` (a glob), relative to `root`, the usual folders skipped. */
function files(root: string, dir: string, pattern: string): string[] {
  const real = resolveReal(root);
  const out: string[] = [];
  for (const f of globSync(pattern, { cwd: dir, exclude: skipped })) {
    const abs = path.resolve(dir, f);
    const rel = relativeTo(real, abs);
    if (rel === null || SEALED.test(rel) || !isFile(abs)) continue;
    out.push(rel);
    if (out.length >= SEARCH_FILES) break;
  }
  return out.sort();
}

/** Claude Code's three readers, done here and kept inside `root`. */
function readers(root: string): Tool[] {
  const read: Tool = {
    name: "Read",
    description:
      "Read a file of the repo; lines come numbered. offset: first line (1-based), limit: how many.",
    schema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
        offset: { type: "integer" },
        limit: { type: "integer" },
      },
      required: ["file_path"],
    },
    async run(input) {
      const file = inside(root, str(input.file_path));
      if (statSync(file).size > 5_000_000)
        return "the file is over 5 MB: read a part of it with Grep";
      const lines = readFileSync(file, "utf-8").split(/\r?\n/);
      const from = Math.max(1, Number(input.offset) || 1);
      const count = Math.min(READ_LINES, Number(input.limit) || READ_LINES);
      return lines
        .slice(from - 1, from - 1 + count)
        .map((l, i) => `${from + i}\t${l}`)
        .join("\n");
    },
  };
  const glob: Tool = {
    name: "Glob",
    description:
      "List the repo's files matching a glob pattern (src/**/*.ts), under path when given.",
    schema: {
      type: "object",
      properties: { pattern: { type: "string" }, path: { type: "string" } },
      required: ["pattern"],
    },
    async run(input) {
      const found = files(root, inside(root, str(input.path)), str(input.pattern) || "**/*");
      return found.length > 0 ? found.join("\n") : "no file matches";
    },
  };
  const grep: Tool = {
    name: "Grep",
    description:
      "Search the repo's files for a regular expression; lines come as file:line:text. glob narrows the files (**/*.ts).",
    schema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string" },
        glob: { type: "string" },
        case_insensitive: { type: "boolean" },
      },
      required: ["pattern"],
    },
    async run(input) {
      const re = new RegExp(str(input.pattern), input.case_insensitive === true ? "i" : "");
      const out: string[] = [];
      for (const rel of files(root, inside(root, str(input.path)), str(input.glob) || "**/*")) {
        let text: string;
        try {
          text = readFileSync(path.join(root, rel), "utf-8");
        } catch {
          continue;
        }
        if (text.includes("\0")) continue; // a binary file
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length && out.length < GREP_LINES; i++) {
          if (re.test(lines[i])) out.push(`${rel}:${i + 1}:${lines[i].slice(0, 300)}`);
        }
        if (out.length >= GREP_LINES) break;
      }
      return out.length > 0 ? out.join("\n") : "no match";
    },
  };
  return [read, glob, grep];
}

/** A harness tool as one the model may call. */
const lent = (f: HarnessTool): Tool => ({
  name: f.name,
  description: f.description,
  schema: f.schema,
  run: f.handler,
});

/** What the run cannot do that the request asks for, named to the model as Codex does. */
function unavailable(request: BrainRequest): string[] {
  const out: string[] = [];
  if (request.subagents.length > 0)
    out.push(`subagents ${request.subagents.map((s) => s.name).join(", ")}`);
  if (request.steers !== null) out.push("steers");
  if (request.web !== null || request.tools.some((t) => t.startsWith("Web"))) out.push("web tools");
  return out;
}

/** The tokens of one answer as `Usage`; prompt tokens counted as input whether cached or not. */
function usageOf(a: Answer): Usage {
  const u = a.usageMetadata ?? {};
  const cached = u.cachedContentTokenCount ?? 0;
  return {
    input: (u.promptTokenCount ?? 0) - cached,
    cache_read: cached,
    cache_write: 0,
    cache_write_1h: 0,
    output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    context: u.promptTokenCount ?? 0,
  };
}

const add = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  cache_read: a.cache_read + b.cache_read,
  cache_write: 0,
  cache_write_1h: 0,
  output: a.output + b.output,
  context: b.context,
});

/**
 * What `usage` costs on `model`. ponytail: cached prompt tokens are priced as input, so a
 * cached run is overcounted; add the cache price per model if Google's caching starts to matter.
 */
function priced(model: string, usage: Usage): number {
  const [input, output] = GEMINI_MODELS[model] ?? [0, 0];
  return ((usage.input + usage.cache_read) * input + usage.output * output) / 1_000_000;
}

/**
 * The key: sealed for this OS user (base64) in `file` by `/gemini key`, else `GEMINI_API_KEY`
 * of the home's `.env`, written by hand. The `.env` is read on each use (an edit counts at once)
 * and never loaded into `process.env`, which every agent's process inherits.
 */
export class GeminiKey {
  readonly file: string;
  /** the home's `.env`; null: none looked at */
  readonly envFile: string | null;
  private readonly sealer: Sealer;
  /** the key in the clear once unsealed; undefined: not read yet */
  private clear: string | null | undefined;

  constructor(file: string, sealer: Sealer = { seal, unseal }, envFile: string | null = null) {
    this.file = file;
    this.envFile = envFile;
    this.sealer = sealer;
  }

  /** Where the key comes from: `sealed` (`/gemini key`), `env` (the `.env`), null: nowhere. */
  source(): "sealed" | "env" | null {
    if (isFile(this.file)) return "sealed";
    return this.fromEnv() !== null ? "env" : null;
  }

  kept(): boolean {
    return this.source() !== null;
  }

  private fromEnv(): string | null {
    if (this.envFile === null || !isFile(this.envFile)) return null;
    return parseEnv(readFileSync(this.envFile, "utf-8")).GEMINI_API_KEY?.trim() || null;
  }

  /** The key, unsealed on first use; null: none kept, or it cannot be unsealed (another user). */
  async get(): Promise<string | null> {
    if (!isFile(this.file)) return this.fromEnv();
    if (this.clear === undefined) {
      const blob = Buffer.from(readFileSync(this.file, "utf-8").trim(), "base64");
      this.clear = await this.sealer.unseal(blob).then(
        (b) => b.toString("utf-8") || null,
        () => null,
      );
    }
    return this.clear;
  }

  /** Keep `key` once Google says it works (one model list call); never echoes it. */
  async set(key: string, fetchFn: typeof fetch = fetch): Promise<void> {
    const k = key.trim();
    if (!k || /\s/.test(k)) throw new ValueError("usage: /gemini key <key>");
    const res = await fetchFn(`${API}/models?pageSize=1`, {
      headers: { "x-goog-api-key": k },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    await res.body?.cancel();
    if (!res.ok) throw new ValueError(`Google rejected the key (HTTP ${res.status})`);
    const sealed = await this.sealer.seal(Buffer.from(k, "utf-8"));
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, sealed.toString("base64"), { encoding: "utf-8", mode: 0o600 });
    this.clear = k;
  }

  /** Drops the sealed key (a `.env` line stays: it is the human's file). */
  drop(): boolean {
    const had = isFile(this.file);
    rmSync(this.file, { force: true });
    this.clear = undefined;
    return had;
  }
}

export class GeminiBrain extends Brain {
  readonly key: GeminiKey;
  /** where conversations are kept, one file per session */
  private readonly sessions: string;
  private readonly fetchFn: typeof fetch;

  /** `home`: luxebots' home (the key, its `.env` and the conversations live there); `fetchFn`, `sealer`: a test's. */
  constructor(home: string, fetchFn: typeof fetch = fetch, sealer?: Sealer) {
    super();
    this.key = new GeminiKey(path.join(home, "gemini_api_key"), sealer, path.join(home, ".env"));
    this.sessions = path.join(home, "gemini");
    this.fetchFn = fetchFn;
  }

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const key = await this.key.get();
    if (key === null)
      throw new Unsupported("gemini: no API key here (/gemini key <key> in the web UI)");
    const writing = request.tools
      .filter((t) => FILE_WRITERS.has(t) || t === "Bash" || t === "PowerShell")
      .sort();
    if (writing.length > 0) {
      throw new Unsupported(
        `gemini runs read-only roles here; the role needs ${writing.join(", ")}`,
      );
    }
    if (signal?.aborted) throw abortError(signal);
    const say = trace ?? (() => undefined);
    const model = modelOf(request.model);
    const root = request.read_root ?? request.cwd;
    // a lent tool that writes a file or runs a command has no place in a run that only reads
    const tools = [
      ...readers(root).filter((t) => request.tools.includes(t.name)),
      ...request.functions.filter((f) => f.writes === null && f.shell === null).map(lent),
    ];
    const sid = request.session_id?.startsWith(PREFIX)
      ? request.session_id.slice(PREFIX.length)
      : null;
    const id = sid !== null && /^[0-9a-f-]{36}$/.test(sid) ? sid : randomUUID();
    const file = path.join(this.sessions, `${id}.json`);
    const history: Content[] =
      sid !== null && isFile(file) ? JSON.parse(readFileSync(file, "utf-8")) : [];
    let first = request.instruction;
    const missing = unavailable(request);
    if (missing.length > 0) first += `\n\n(Unavailable on this engine: ${missing.join("; ")}.)`;
    history.push({
      role: "user",
      parts: [
        { text: first },
        ...request.images.map((img) => ({
          inlineData: { mimeType: img.media_type, data: img.data },
        })),
      ],
    });
    const started = performance.now();
    let usage: Usage = {
      input: 0,
      cache_read: 0,
      cache_write: 0,
      cache_write_1h: 0,
      output: 0,
      context: 0,
    };
    let text = "";
    let error: string | null = null;
    try {
      for (let calls = 1; ; calls++) {
        const last = calls >= request.max_calls || tools.length === 0;
        if (calls === request.max_calls && tools.length > 0) {
          history.push({
            role: "user",
            parts: [{ text: "You are out of tool calls: answer now with what you have." }],
          });
        }
        const answer = await this.ask(key, model, request, history, last ? [] : tools, signal);
        usage = add(usage, usageOf(answer));
        const content = answer.candidates?.[0]?.content;
        if (!content || content.parts === undefined) {
          const why =
            answer.promptFeedback?.blockReason ??
            answer.candidates?.[0]?.finishReason ??
            "no answer";
          throw new BrainError(`gemini gave no answer (${why})`);
        }
        history.push({ role: "model", parts: content.parts }); // as returned: thought signatures go back
        for (const p of content.parts) {
          if (p.thought === true && p.text)
            say(newTraceEvent({ kind: "text", text: p.text, input: { thinking: true } }));
        }
        const asked = content.parts.filter((p) => p.functionCall !== undefined);
        if (asked.length === 0) {
          text = content.parts
            .filter((p) => p.thought !== true && p.text)
            .map((p) => p.text)
            .join("");
          if (request.output_schema === null && text.trim() !== "")
            say(newTraceEvent({ kind: "text", text }));
          break;
        }
        if (priced(model, usage) > request.max_budget_usd) {
          throw new BrainError(`gemini: over its budget of $${request.max_budget_usd}`);
        }
        history.push({ role: "user", parts: await this.call(asked, tools, say) });
      }
    } catch (e) {
      if (isAbort(e) || signal?.aborted) throw signal ? abortError(signal) : e;
      error = e instanceof BrainError ? e.message : `gemini: ${errorText(e)}`;
    }
    if (error === null) {
      // a failed run leaves the conversation as it was: the retry asks the same again
      mkdirSync(this.sessions, { recursive: true });
      writeFileSync(file, JSON.stringify(history), "utf-8");
    }
    let structured: unknown = null;
    if (error === null && request.output_schema !== null) {
      try {
        structured = JSON.parse(text);
      } catch {
        error = `gemini returned no JSON: ${text.slice(0, SNIPPET)}`;
      }
    }
    const cost = priced(model, usage);
    const run = runCost(usage, cost, Math.trunc(performance.now() - started), error !== null);
    say(resultEvent(run, error ?? (structured !== null ? describe(structured) : null)));
    return newBrainResult({
      session_id: PREFIX + id,
      text,
      structured,
      cost_usd: cost,
      is_error: error !== null,
      error,
      usage,
    });
  }

  /** One model call over `history`; a refusal of the API is a `BrainError`. */
  private async ask(
    key: string,
    model: string,
    request: BrainRequest,
    history: Content[],
    tools: Tool[],
    signal: AbortSignal | undefined,
  ): Promise<Answer> {
    const body = {
      systemInstruction: { parts: [{ text: request.system_prompt }] },
      contents: history,
      ...(tools.length > 0 && {
        tools: [
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.schema,
            })),
          },
        ],
      }),
      generationConfig: {
        thinkingConfig: { thinkingLevel: request.effort, includeThoughts: true },
        ...(request.output_schema !== null && {
          responseMimeType: "application/json",
          responseJsonSchema: request.output_schema,
        }),
      },
    };
    const timer = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.fetchFn(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      });
    } catch (e) {
      if (signal?.aborted) throw abortError(signal);
      throw new BrainError(`gemini request failed: ${errorText(e).replaceAll(key, "[key]")}`);
    }
    if (!res.ok) {
      const said = (await res.text()).replaceAll(key, "[key]").trim().slice(0, 500);
      throw new BrainError(`gemini HTTP ${res.status}${said ? `: ${said}` : ""}`);
    }
    return (await res.json()) as Answer;
  }

  /** The model's calls run, traced, as the parts that answer them. */
  private async call(asked: Part[], tools: Tool[], say: Trace): Promise<Part[]> {
    const out: Part[] = [];
    for (const p of asked) {
      const fc = p.functionCall as NonNullable<Part["functionCall"]>;
      const call = fc.id ?? randomUUID();
      const input = fc.args ?? {};
      say(
        newTraceEvent({
          kind: "tool_use",
          text: JSON.stringify(input).slice(0, SNIPPET),
          tool: fc.name,
          input,
          call,
        }),
      );
      const t0 = performance.now();
      const tool = tools.find((t) => t.name === fc.name);
      let said: string;
      let failed = false;
      try {
        if (tool === undefined) throw new ValueError(`no tool ${fc.name}`);
        said = await tool.run(input);
      } catch (e) {
        if (isAbort(e)) throw e;
        said = errorText(e);
        failed = true;
      }
      const { text, ...clip } = clipText(said, "head");
      const took = { duration_ms: Math.round(performance.now() - t0) };
      say(
        newTraceEvent({
          kind: "tool_result",
          text,
          tool: fc.name,
          call,
          input: { ...(failed && { is_error: true }), ...took, ...clip },
        }),
      );
      out.push({
        functionResponse: {
          ...(fc.id !== undefined && { id: fc.id }),
          name: fc.name,
          response: failed ? { error: said } : { output: said },
        },
      });
    }
    return out;
  }
}
