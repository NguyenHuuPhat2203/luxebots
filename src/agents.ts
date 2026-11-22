/**
 * Agents = behaviour kinds over a Brain (Template Method), roles = data.
 *
 * `Agent.run` fixes the algorithm (resume session → ask brain → persist session → parse).
 * Kinds declare tool set, output schema, and `parse`; the role picks the persona prompt
 * from `personas/<role>/` (SOUL.md + BEHAVIOR.md; copy a folder to ~/.luxebots/agents/ to
 * customise). Kinds: BA, Coder (ai/se/ui), Review (qa/devops), Lead (chats in the lobby,
 * plans inside a feature), General (front desk: chats or routes to a department), Desk (only
 * the tools it is handed: the inbox's agent).
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { abortable, sleep } from "./aio.ts";
import type { Brain } from "./brain.ts";
import { KeyError, ValueError } from "./compat.ts";
import type {
  BrainRequest,
  BrainResult,
  Changeset,
  Function as Fn,
  Image,
  Plan,
  Report,
  SandboxPolicy,
  Spec,
  Subagent,
  Task,
  Toolkit,
  Trace,
  TraceEvent,
  Usage,
} from "./domain.ts";
import {
  asBugKind,
  asRole,
  asVerify,
  BugKind,
  CODER_ROLES,
  FILE_WRITERS,
  newBrainRequest,
  newChangeset,
  newFunction,
  newSandboxPolicy,
  newSubagent,
  planFromDict,
  Role,
  Verify,
} from "./domain.ts";
import type { SessionStore } from "./sessions.ts";
import { ALIASES, EFFORTS } from "./settings.ts";

export const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
export const WRITE_TOOLS: readonly string[] = [...READ_TOOLS, "Edit", "Write"];

/** Built-in templates: <role>/SOUL.md, BEHAVIOR.md. */
export const PERSONAS = path.join(import.meta.dirname, "personas");

/** `Path.read_text`: universal newlines, so a CRLF file (Windows checkout) reads as LF. */
function readText(file: string): string {
  return readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
}

/**
 * Rules every role follows, custom departments included (language, grounding, AI disclosure,
 * no decisions about individuals): appended after the persona so a copied one cannot drop it.
 */
export const COMMON = readText(path.join(PERSONAS, "COMMON.md")).trim();

/** System prompt from a persona folder: SOUL.md first, then every other *.md by name. */
export function loadPersona(folder: string): string {
  if (!existsSync(folder)) return "";
  const names = readdirSync(folder)
    .filter((n) => n.endsWith(".md"))
    .sort((a, b) => {
      const ka = a !== "SOUL.md";
      const kb = b !== "SOUL.md";
      if (ka !== kb) return ka ? 1 : -1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  return names.map((n) => readText(path.join(folder, n)).trim()).join("\n\n");
}

export function promptFor(role: Role): string {
  return loadPersona(path.join(PERSONAS, role));
}

export class AgentError extends Error {
  override name = "AgentError";
  readonly role: Role;

  constructor(role: Role, message: string) {
    super(`${role}: ${message}`);
    this.role = role;
  }
}

/**
 * Without this, structured-output agents emit no text at all (tools -> JSON), so a human
 * watching the transcript sees nothing stream until the final result.
 */
const NARRATE =
  " Think out loud for the humans watching: before each tool call and before your final " +
  "answer, write one or two plain sentences on what you found and what you will do next.";

/** Python's `f"{x:g}"`: six significant digits, no trailing zeros, exponent past 1e-4 / 1e6. */
function g(x: number): string {
  const [mantissa, exp] = x.toExponential(5).split("e");
  const e = Number(exp);
  if (e < -4 || e >= 6) {
    const m = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
    return `${m}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  }
  return String(Number(x.toPrecision(6)));
}

function span(seconds: number): string {
  if (seconds >= 3600) return `${g(seconds / 3600)} h`;
  return seconds >= 60 ? `${g(seconds / 60)} min` : `${g(seconds)} s`;
}

/** Python `int(x)` of what a model's JSON holds. */
function pyInt(x: unknown): number {
  const n = typeof x === "string" ? Number(x.trim()) : Number(x);
  if (!Number.isFinite(n)) {
    throw new ValueError(`invalid literal for int() with base 10: ${JSON.stringify(x)}`);
  }
  return Math.trunc(n);
}

/** A model's structured output, read by key; its schema vouches for the shape. */
// biome-ignore lint/suspicious/noExplicitAny: JSON from the brain, at the boundary
type Out = any;

/** What every agent kind takes beyond brain, sessions and role. */
export interface AgentOptions {
  /** custom persona folder name, else the role */
  name?: string;
  /** persona; `rules` (facts per kind) appended */
  prompt?: string;
  maxTurns?: number;
  maxBudgetUsd?: number;
  /** consultants it may spawn */
  subagents?: readonly Subagent[];
  /** its own tools beyond the built-ins (memory, browser, skills) */
  functions?: readonly Fn[];
  /**
   * The editor's tools for this agent: each file built-in is swapped for the editor's
   * stand-ins (same read/write scope), the rest kept; so are the subagents'. Lent tools are
   * served over MCP, so they come before `functions`.
   */
  kit?: Toolkit | null;
  /** how long its conversation stays cached (`BrainRequest`) */
  cacheTtl?: string | null;
  /** what the human types meanwhile */
  followUps?: BrainRequest["follow_ups"];
  /** see `BrainRequest.before_write` */
  beforeWrite?: BrainRequest["before_write"];
  /** see `BrainRequest.before_stop` */
  beforeStop?: BrainRequest["before_stop"];
  /** seconds of no sign of work before a run is stopped (see `idleS`) */
  idleS?: number;
  /** seconds a run may take in all */
  runS?: number;
}

/** What a kind decides for itself, which its callers do not: built-in tools, and the crew due after an edit. */
interface Kind {
  tools?: readonly string[];
  afterEdits?: readonly string[];
}

/** `tools`, `functions` and `subagents` as the agent runs with them, and the kit's note. */
function equipped(
  tools: readonly string[],
  functions: readonly Fn[],
  subagents: readonly Subagent[],
  kit: Toolkit | null,
): {
  tools: readonly string[];
  functions: readonly Fn[];
  subagents: readonly Subagent[];
  note: string;
} {
  if (kit === null) return { tools, functions, subagents, note: "" };
  const stand = new Map(kit.functions.map((f) => [f.name, f]));
  const lent = kit.lend(tools);
  return {
    tools: lent.filter((t) => !stand.has(t)),
    functions: [...lent.flatMap((t) => stand.get(t) ?? []), ...functions],
    subagents: subagents.map((s) => ({ ...s, tools: kit.lend(s.tools) })),
    note: kit.note,
  };
}

export abstract class Agent<T> {
  /** built-in tools, the editor's stand-ins swapped in when it lent a kit */
  readonly tools: readonly string[];
  /** appended to the role's persona prompt */
  rules = "";
  outputSchema: Record<string, unknown> | null = null;
  /** read-only roles: no network at all */
  sandbox: SandboxPolicy = newSandboxPolicy();
  /** true: every call is fresh, no session kept */
  stateless = false;
  /** false: our prompt alone, no repo settings (router) */
  claudeCode = true;
  readonly subagents: readonly Subagent[];
  /** subagents due once it changed a file */
  readonly afterEdits: readonly string[];
  readonly functions: readonly Fn[];
  /** `Toolkit.note` of the kit it was lent */
  readonly note: string;
  readonly cacheTtl: string | null;
  /** of its last run (`BrainResult.usage`) */
  usage: Partial<Usage> = {};
  readonly followUps: BrainRequest["follow_ups"];
  readonly beforeWrite: BrainRequest["before_write"];
  readonly beforeStop: BrainRequest["before_stop"];
  /**
   * A run with no sign of work this long (no text, no tool call, no result), or running
   * this long in all, is stopped: a stuck tool or a dropped connection would otherwise
   * hold its feature, or its chat, for good. Seconds.
   */
  readonly idleS: number;
  readonly runS: number;

  readonly role: Role;
  /** custom persona folder name, else the role */
  readonly name: string;
  /** persona; `rules` (facts per kind) appended */
  readonly prompt: string;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly maxTurns: number;
  private readonly maxBudgetUsd: number;

  constructor(brain: Brain, sessions: SessionStore, role: Role, opts: AgentOptions & Kind = {}) {
    this.brain = brain;
    this.sessions = sessions;
    this.role = role;
    this.name = opts.name || role;
    this.prompt = opts.prompt || promptFor(role);
    this.maxTurns = opts.maxTurns ?? 30;
    this.maxBudgetUsd = opts.maxBudgetUsd ?? 5.0;
    const gear = equipped(
      opts.tools ?? READ_TOOLS,
      opts.functions ?? [],
      opts.subagents ?? [],
      opts.kit ?? null,
    );
    this.tools = gear.tools;
    this.functions = gear.functions;
    this.subagents = gear.subagents;
    this.note = gear.note;
    this.afterEdits = opts.afterEdits ?? [];
    this.cacheTtl = opts.cacheTtl ?? null;
    this.followUps = opts.followUps ?? null;
    this.beforeWrite = opts.beforeWrite ?? null;
    this.beforeStop = opts.beforeStop ?? null;
    this.idleS = opts.idleS ?? 20 * 60;
    this.runS = opts.runS ?? 3 * 60 * 60;
  }

  /**
   * Returns [parsed output, cost in USD] so the orchestrator can enforce budgets.
   * `trace` sees every visible step (text, tool calls) while the agent works; `signal`
   * stops the run (the brain is aborted and this rejects with an abort error).
   */
  async run(task: Task, trace?: Trace, signal?: AbortSignal): Promise<[T, number]> {
    const result = await this.turn(task, trace, this.outputSchema, this.rules, signal);
    return [this.parse(result), result.cost_usd];
  }

  protected async turn(
    task: Task,
    trace: Trace | undefined,
    outputSchema: Record<string, unknown> | null,
    rules: string,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const note = this.note ? `\n\n${this.note}` : "";
    const request = newBrainRequest({
      system_prompt: `${this.prompt}\n\n${COMMON}${rules}${NARRATE}${note}`,
      instruction: task.instruction,
      cwd: task.cwd,
      session_id: this.stateless ? null : this.sessions.get(task.feature_id, this.role),
      tools: this.tools,
      output_schema: outputSchema,
      max_turns: this.maxTurns,
      max_budget_usd: this.maxBudgetUsd,
      sandbox: this.sandbox,
      subagents: this.subagents.map((s) => ({ ...s, prompt: `${s.prompt}\n\n${COMMON}${note}` })),
      after_edits: this.afterEdits,
      functions: this.functions,
      model: task.model,
      effort: task.effort,
      images: task.images as readonly Image[],
      claude_code: this.claudeCode,
      cache_ttl: this.cacheTtl,
      follow_ups: this.followUps,
      before_write: this.beforeWrite,
      before_stop: this.beforeStop,
    });
    const result = await this.watched(request, trace, signal);
    this.usage = result.usage;
    if (!this.stateless) this.sessions.set(task.feature_id, this.role, result.session_id);
    if (result.is_error) throw new AgentError(this.role, result.error || result.text);
    return result;
  }

  /**
   * `brain.run`, stopped with an AgentError once it shows no sign of work for `idleS`
   * (the clock waits while `before_stop` runs: checks print nothing to it), or has run
   * for `runS`. The brain is stopped through the signal it is given; `signal` (the
   * caller's) stops it too.
   */
  private async watched(
    request: BrainRequest,
    trace: Trace | undefined,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const now = () => performance.now() / 1000;
    const start = now();
    let last = start;
    let busy = false;

    const seen = (ev: TraceEvent): void => {
      last = now();
      if (trace) trace(ev);
    };

    const stop = request.before_stop;
    if (stop !== null) {
      const checking = async (edited: boolean): Promise<string | null> => {
        busy = true;
        try {
          return await stop(edited);
        } finally {
          busy = false;
          last = now();
        }
      };
      request = { ...request, before_stop: checking };
    }
    const controller = new AbortController();
    const sig = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let finished = false as boolean;
    const run = this.brain.run(request, seen, sig);
    // Settles when the run does, whichever way: its error is read from `run` below.
    const settled = run.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    try {
      while (!finished) {
        const tick = new AbortController();
        const ms = Math.min(30.0, this.idleS / 2) * 1000;
        try {
          await abortable(
            Promise.race([settled, sleep(ms, tick.signal).catch(() => undefined)]),
            sig,
          );
        } finally {
          tick.abort();
        }
        const t = now();
        if (finished) break;
        let why: string;
        if (t - start > this.runS) why = `still running after ${span(this.runS)}`;
        else if (!busy && t - last > this.idleS) why = `no sign of work for ${span(this.idleS)}`;
        else continue;
        throw new AgentError(this.role, `${why}: stopped`);
      }
      return await run;
    } finally {
      if (!finished) {
        controller.abort();
        await settled;
      }
    }
  }

  /** Map the brain's structured output to this role's domain object. */
  abstract parse(result: BrainResult): T;
}

function schema(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const STRINGS = { type: "array", items: { type: "string" } };

/** A fact the spec and plan writers cannot know (see orchestrator/record.ts). */
const RECORDS =
  " Earlier features each left a record in docs/features/*.md: the request, the spec, the" +
  " plan, and what the human approved or rejected at each gate and why. When that folder" +
  " exists, read the records that touch the same area first, and do not propose again" +
  " what a human rejected there.";

export class BusinessAnalystAgent extends Agent<Spec> {
  // Facts the BA cannot know (behaviour is personas/business-analyst/BEHAVIOR.md).
  override rules =
    " Who can check what in this team: reviewers read the code and the tests; nobody" +
    " can run a command of their own, but the harness runs the checks the repo declares" +
    " (its tests, its linter) on every change and shows reviewers the results." +
    " verify=read when reading the code, a test or those results settles a" +
    " criterion, run when only running the app does, human when a person must" +
    " look (staging, UX). Run and human criteria go to the human at the done gate." +
    RECORDS;
  override outputSchema = schema({
    title: { type: "string" },
    user_stories: STRINGS,
    acceptance_criteria: {
      type: "array",
      items: schema({
        text: { type: "string" },
        verify: { type: "string", enum: Object.values(Verify) },
      }),
    },
    questions: {
      type: "array",
      maxItems: 3,
      items: schema({
        question: { type: "string" },
        options: { ...STRINGS, minItems: 2, maxItems: 4 },
        recommended: { type: "integer", minimum: 0 },
      }),
    },
  });

  parse(result: BrainResult): Spec {
    const d: Out = result.structured;
    return {
      title: d.title,
      user_stories: [...d.user_stories],
      acceptance_criteria: d.acceptance_criteria.map((c: Out) => ({
        text: c.text,
        verify: asVerify(c.verify),
      })),
      questions: d.questions.map((q: Out) => ({
        question: q.question,
        options: [...q.options],
        recommended: Math.min(Math.max(pyInt(q.recommended), 0), q.options.length - 1),
      })),
    };
  }
}

const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm;

/**
 * Paths a write call names: `file_path` / `filePath` / `notebook_path`, each
 * replacement's `filePath`, or the file headers of an apply_patch.
 */
function written(tool: string, args: Record<string, unknown>): string[] {
  if (!FILE_WRITERS.has(tool)) return [];
  if (tool === "apply_patch") {
    const input = args.input;
    const text = input === undefined ? "" : String(input);
    return [...text.matchAll(PATCHED)].map((m) => m[1]);
  }
  const paths: unknown[] = ["file_path", "filePath", "notebook_path"].map((k) => args[k]);
  const replacements = args.replacements;
  if (Array.isArray(replacements)) {
    for (const r of replacements) {
      if (typeof r === "object" && r !== null && !Array.isArray(r)) {
        paths.push((r as Record<string, unknown>).filePath);
      }
    }
  }
  return paths.filter((p): p is string => typeof p === "string" && p !== "");
}

/** `Path.resolve()`: symlinks followed; a part that does not exist yet is kept as written. */
function resolveReal(p: string): string {
  const full = path.resolve(p);
  const rest: string[] = [];
  let dir = full;
  for (;;) {
    try {
      return path.join(realpathSync.native(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return full;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/** Repo-relative when inside the repo (how the human reads it), else as given. */
function rel(file: string, cwd: string): string {
  const r = path.relative(resolveReal(cwd), resolveReal(path.resolve(cwd, file)));
  if (r === ".." || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)) return file;
  return r.split(path.sep).join("/") || ".";
}

/** What the coder may use: Bash off for now (re-enable: WRITE_TOOLS + ("Bash",)). */
const CODER_TOOLS = WRITE_TOOLS;

/** AI / SE / UI differ only in prompt and repo; all return a Changeset. */
export class CoderAgent extends Agent<Changeset> {
  constructor(brain: Brain, sessions: SessionStore, role: Role, opts: AgentOptions = {}) {
    super(brain, sessions, role, { ...opts, tools: CODER_TOOLS });
  }

  // A fact the coder cannot know: it once stopped "at a gate" the planner had invented.
  override rules =
    " The spec and this plan were already approved by a human at their gates. Do the" +
    " task now: no other approval or confirmation is coming. An open question in the" +
    " spec is yours to settle with the simplest reasonable choice; say which in summary." +
    " If the task needs no change (nothing matches, already done), change nothing:" +
    " return status no_change and say why in summary. Other coders may be working on" +
    " other files at the same time: change only the files your task names, and say in" +
    " summary when another file needs a change. You have no shell: when the repo" +
    " declares checks (its tests, its linter), the harness runs them on your change" +
    " as soon as you finish and sends it back to you if one fails, so do not report" +
    " them as not run.";
  override outputSchema = schema({
    status: { type: "string", enum: ["changed", "no_change"] },
    summary: { type: "string" },
    branch: { type: "string" },
  });

  /**
   * The files are the writes the agent was seen making (failed calls dropped),
   * never what it reports.
   */
  override async run(
    task: Task,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<[Changeset, number]> {
    const writes = new Map<string, string[]>();
    const failed = new Set<string>();

    const tap = (ev: TraceEvent): void => {
      if (ev.kind === "tool_use" && ev.call && ev.input !== null) {
        writes.set(ev.call, written(ev.tool ?? "", ev.input));
      } else if (ev.kind === "tool_result" && ev.call && ev.input?.is_error) {
        failed.add(ev.call);
      }
      if (trace) trace(ev);
    };

    const result = await this.turn(task, tap, this.outputSchema, this.rules, signal);
    const files = [...writes]
      .filter(([c]) => !failed.has(c))
      .flatMap(([, ps]) => ps.map((p) => rel(p, task.cwd)));
    return [{ ...this.parse(result), files: [...new Set(files)] }, result.cost_usd];
  }

  parse(result: BrainResult): Changeset {
    const d: Out = result.structured;
    return newChangeset({ status: d.status, summary: d.summary, branch: d.branch });
  }
}

/**
 * QA and security review share one output: findings with priority and confidence,
 * plus what reading cannot settle. Which findings block is the harness's call. Reads only
 * (`READ_TOOLS`): Bash is off for now (re-enable: READ_TOOLS + ("Bash",)).
 */
export class ReviewAgent extends Agent<Report> {
  override rules =
    " You have no shell. Unless this run's instruction lends you a browser on the" +
    " running app, you cannot run it either: what only a run or a person can settle" +
    " goes in unverified, never in findings, and verified stays empty. The harness ran" +
    " the checks the repo declares on each change: a change's `checks` lists the" +
    " results, and a passed check settles what it covers: do not list that in unverified.";
  override outputSchema = schema({
    findings: {
      type: "array",
      items: schema({
        title: { type: "string" },
        body: { type: "string" },
        priority: { type: "integer", minimum: 0, maximum: 3 },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        location: { type: "string" },
        kind: { type: "string", enum: Object.values(BugKind) },
        owner: { type: "string", enum: [...CODER_ROLES].sort() },
      }),
    },
    unverified: STRINGS,
    summary: { type: "string" },
    verified: {
      type: "array",
      items: schema({
        criterion: { type: "integer", minimum: 1 },
        shot: { type: "string" },
      }),
    },
  });

  parse(result: BrainResult): Report {
    const d: Out = result.structured;
    const findings = d.findings.map((x: Out) => ({
      title: x.title,
      body: x.body,
      priority: pyInt(x.priority),
      confidence: Number(x.confidence),
      location: x.location,
      kind: asBugKind(x.kind),
      owner: asRole(x.owner),
    }));
    const seen = (d.verified ?? []).map((v: Out) => ({
      criterion: pyInt(v.criterion),
      shot: String(v.shot),
    }));
    return { findings, unverified: [...d.unverified], summary: d.summary, verified: seen };
  }
}

/**
 * The flow roles that double as read-only consultants the tech-lead may spawn (the tech-lead
 * itself is not one). Non-coding departments (analyst, writer, support) go in this list
 * too: data, not classes.
 */
const CONSULTANTS: readonly Role[] = [
  Role.BUSINESS_ANALYST,
  Role.AI_ENGINEER,
  Role.SOFTWARE_ENGINEER,
  Role.UI_ENGINEER,
  Role.QUALITY_ASSURANCE,
  Role.DEVOPS_ENGINEER,
];

export const TEAM: readonly Subagent[] = CONSULTANTS.map((r) =>
  newSubagent({
    name: r,
    description:
      `${r} of the software team. Use proactively when planning work in its area: ask it` +
      " one concrete question (which files, what contract, what risk).",
    prompt: promptFor(r),
  }),
);

const SORTED_CODERS = [...CODER_ROLES].sort();

/**
 * Two modes. `run` inside a feature: turns the approved spec into a validated task DAG,
 * consulting the team (Agent tool). `chat`: free text, used by custom departments with
 * their own persona and session. It takes no turn or budget limit of its own.
 */
export class TechLeadAgent extends Agent<Plan> {
  // facts the planner needs, not behaviour (that is personas/tech-lead/BEHAVIOR.md)
  override rules =
    ` Coder roles: ${SORTED_CODERS.join(", ")}. Tools per role: ` +
    SORTED_CODERS.map((r) => `${r}=${CODER_TOOLS.join(",")}`).join("; ") +
    ". Tasks run at the same time only when their roles differ and their files lists" +
    " do not overlap; a task with no files listed runs alone." +
    RECORDS;
  override outputSchema = schema({
    tasks: {
      type: "array",
      items: schema({
        id: { type: "string" },
        role: { type: "string", enum: SORTED_CODERS },
        instruction: { type: "string" },
        depends_on: STRINGS,
        files: STRINGS,
      }),
    },
  });

  constructor(
    brain: Brain,
    sessions: SessionStore,
    role: Role = Role.TECH_LEAD,
    opts: AgentOptions = {},
  ) {
    super(brain, sessions, role, {
      ...opts,
      tools: [...READ_TOOLS, "Agent"],
      maxTurns: 40,
      maxBudgetUsd: 2.0,
      subagents: opts.subagents ?? TEAM,
    });
  }

  /** Free-text reply, same tools, no structured output. Returns [reply, cost]. */
  async chat(task: Task, trace?: Trace, signal?: AbortSignal): Promise<[string, number]> {
    const result = await this.turn(task, trace, null, "", signal);
    return [result.text, result.cost_usd];
  }

  parse(result: BrainResult): Plan {
    try {
      return planFromDict(result.structured as Record<string, unknown>);
    } catch (e) {
      if (e instanceof ValueError) throw new AgentError(this.role, `invalid plan: ${e.message}`);
      throw e;
    }
  }
}

type AgentCtor = new (
  brain: Brain,
  sessions: SessionStore,
  role: Role,
  opts?: AgentOptions,
) => Agent<unknown>;

/** Role → behaviour kind. The tech-lead is the feature's planner. */
const KIND: Partial<Record<Role, AgentCtor>> = {
  [Role.BUSINESS_ANALYST]: BusinessAnalystAgent,
  [Role.AI_ENGINEER]: CoderAgent,
  [Role.SOFTWARE_ENGINEER]: CoderAgent,
  [Role.UI_ENGINEER]: CoderAgent,
  [Role.QUALITY_ASSURANCE]: ReviewAgent,
  [Role.DEVOPS_ENGINEER]: ReviewAgent,
  [Role.TECH_LEAD]: TechLeadAgent,
};

/**
 * The developer's crew: they contribute judgment, the developer alone writes source (Devin's
 * coder/reviewer loop). The SDK starts each subagent on a clean context.
 */
export const CREW: readonly Subagent[] = [
  newSubagent({
    name: "review",
    description:
      "Reviewer with a clean context. Use proactively after every change, together with" +
      " test: give it the changed files and what the change must do. Reads only; returns" +
      " the bugs the change introduced.",
    prompt: loadPersona(path.join(PERSONAS, "review")),
  }),
  newSubagent({
    name: "test",
    description:
      "Test writer. Use proactively after every change, together with review: give it the" +
      " changed files and the behaviour to cover. Edits test files only.",
    prompt: loadPersona(path.join(PERSONAS, "test")),
    tools: WRITE_TOOLS,
  }),
];

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Python `str(args.get(key, ""))` for the scalars a model sends. */
function argStr(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (v === undefined) return "";
  if (v === null) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/**
 * `save_skill`: writes `<repo>/.claude/skills/<name>/SKILL.md`. Claude Code asks before
 * any write under `.claude/` and a run has nobody to ask, so its own file tools are
 * refused there; this is the one write into that folder an agent can make. `saved(name,
 * description)` is told after each save, so the memory can keep a fact about it.
 */
export function skillWriter(
  repo: string,
  saved?: ((name: string, about: string) => void) | null,
): Fn {
  async function save(args: Record<string, unknown>): Promise<string> {
    const name = argStr(args, "name");
    const about = argStr(args, "description").split(/\s+/).filter(Boolean).join(" ");
    const body = argStr(args, "body").trim();
    if (!SKILL_NAME.test(name) || !about || !body) {
      return "error: name is lowercase-kebab-case; description and body are not empty";
    }
    const file = path.join(repo, ".claude", "skills", name, "SKILL.md");
    mkdirSync(path.dirname(file), { recursive: true });
    const head = `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---`;
    writeFileSync(file, `${head}\n\n${body}\n`, "utf-8");
    if (saved) saved(name, about);
    return `saved .claude/skills/${name}/SKILL.md`;
  }

  return newFunction({
    name: "save_skill",
    description:
      "Save a skill of this repo (.claude/skills/<name>/SKILL.md), replacing it if it" +
      " exists. Call it only after the human confirmed the draft you showed them.",
    schema: schema({
      name: { type: "string", description: "lowercase-kebab-case folder name" },
      description: { type: "string", description: "one sentence: when to use it" },
      body: { type: "string", description: "the procedure, markdown, no frontmatter" },
    }),
    handler: save,
  });
}

/** The developer's options beyond `AgentOptions`. */
export interface DeveloperOptions extends AgentOptions {
  /** the repo it may save skills to (`skillWriter`) */
  skillsIn?: string | null;
  /** told after each skill is saved */
  saved?: ((name: string, about: string) => void) | null;
}

/**
 * The one writer behind the lobby (Cursor / Claude Code / Devin shape): answers or edits
 * the repo itself, review and test as its subagents. Free text out, no feature.
 */
export class DeveloperAgent extends Agent<string> {
  constructor(brain: Brain, sessions: SessionStore, opts: DeveloperOptions = {}) {
    const { skillsIn, saved, ...wiring } = opts;
    super(brain, sessions, Role.SOFTWARE_ENGINEER, {
      ...wiring,
      name: "developer",
      prompt: loadPersona(path.join(PERSONAS, "developer")),
      maxTurns: 60,
      // the flow's coders still have no shell
      tools: [...WRITE_TOOLS, "Bash", "Agent"],
      subagents: opts.subagents ?? CREW,
      // both, once it changed a file (Stop hook)
      afterEdits: CREW.map((s) => s.name),
      functions: [...(skillsIn ? [skillWriter(skillsIn, saved)] : []), ...(opts.functions ?? [])],
    });
  }

  parse(result: BrainResult): string {
    return result.text;
  }
}

/**
 * Answers in a chat with only the tools it is handed: no file, no shell, no repo
 * settings, so what it reads can do no harm through it. The inbox's agent: its reading is
 * mail, text from outside the team.
 */
export class DeskAgent extends Agent<string> {
  override claudeCode = false;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: AgentOptions & { name: string; prompt: string },
  ) {
    super(brain, sessions, Role.TECH_LEAD, {
      ...opts,
      maxTurns: 20,
      maxBudgetUsd: 1.0,
      tools: [],
    });
  }

  parse(result: BrainResult): string {
    return result.text;
  }
}

/**
 * The router's verdict on one message: which department, how much model/effort, and
 * whether it starts the gated flow (`flow="start"`) or answers a waiting gate
 * (`flow="decide"`: `feature_id`, `approved`, `reason` = what the human wants changed).
 */
export interface Route {
  readonly department: string;
  readonly model: string;
  readonly effort: string;
  readonly flow: string;
  readonly feature_id: string;
  readonly approved: boolean;
  readonly reason: string;
}

export function newRoute(
  init: Pick<Route, "department" | "model" | "effort"> & Partial<Route>,
): Route {
  return { flow: "none", feature_id: "", approved: false, reason: "", ...init };
}

/**
 * Input router, not a team member: a cheap stateless classification call that picks
 * the department and how much model/effort the message deserves, and spots a big
 * feature or an answer to a gate. Says nothing itself.
 */
export class RouterAgent extends Agent<Route> {
  // a classifier: no Claude Code prompt, no repo settings
  override claudeCode = false;
  override stateless = true;
  override outputSchema = schema({
    department: { type: "string" },
    model: { type: "string", enum: Object.keys(ALIASES).sort() },
    effort: { type: "string", enum: [...EFFORTS] },
    flow: { type: "string", enum: ["none", "start", "decide"] },
    feature_id: { type: "string" },
    approved: { type: "boolean" },
    reason: { type: "string" },
  });
  readonly departments: ReadonlyMap<string, string>;
  readonly waiting: ReadonlyMap<string, string>;

  /**
   * `waiting` = this chat's features waiting on a human, latest gate first:
   * id -> 'gate <g>: <request>'; `open` = its unfinished ones: id -> '<state>: ...'.
   * Maps, not objects: a feature id can be all digits, and an object would reorder it.
   */
  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: {
      departments: ReadonlyMap<string, string>;
      waiting?: ReadonlyMap<string, string>;
      open?: ReadonlyMap<string, string>;
    },
  ) {
    super(brain, sessions, Role.ROUTER, { maxTurns: 1, maxBudgetUsd: 0.1, tools: [] });
    this.departments = opts.departments;
    this.waiting = opts.waiting ?? new Map();
    const list = (m: ReadonlyMap<string, string>) =>
      [...m].map(([k, v]) => `${k} (${v})`).join("; ") || "none";
    const depts = [...opts.departments].map(([k, v]) => `${k}: ${v}`).join("; ");
    this.rules =
      ` Departments: ${depts}.` +
      ` Features waiting at a gate, latest first: ${list(this.waiting)}.` +
      ` Features still open in this chat: ${list(opts.open ?? new Map())}.`;
  }

  parse(result: BrainResult): Route {
    const d: Out = result.structured;
    let department: string = d.department;
    if (!this.departments.has(department)) {
      // unknown name: the first (IT)
      const first = this.departments.keys().next();
      if (first.done) throw new Error("no departments");
      department = first.value;
    }
    let flow: string = d.flow ?? "none";
    const fid: string = d.feature_id ?? "";
    if (flow === "decide" && this.waiting.size === 0) flow = "none"; // nothing waits: an ordinary message
    if (!Object.hasOwn(ALIASES, d.model)) throw new KeyError(`'${d.model}'`);
    // A misread id stays empty: the lobby asks which gate instead of guessing one.
    return newRoute({
      department,
      model: ALIASES[d.model],
      effort: d.effort,
      flow,
      feature_id: flow === "decide" && this.waiting.has(fid) ? fid : "",
      approved: Boolean(d.approved),
      reason: d.reason ?? "",
    });
  }
}

/** Factory: role → configured agent. `name`/`prompt` = a custom persona (Roster). */
export function agent(
  role: Role,
  brain: Brain,
  sessions: SessionStore,
  opts: AgentOptions = {},
): Agent<unknown> {
  const kind = KIND[role];
  if (kind === undefined) throw new KeyError(`'${role}'`);
  return new kind(brain, sessions, role, opts);
}
