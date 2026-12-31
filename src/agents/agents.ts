import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type {
  AgentAssignment,
  BrainRequest,
  BrainRequestFields,
  BrainResult,
  Changeset,
  FeatureSpec,
  HarnessTool,
  Plan,
  RequestAccess,
  RequestHooks,
  ReviewReport,
  SessionFork,
  StopContext,
  Subagent,
  Toolkit,
  TraceEvent,
  TraceListener,
  Usage,
} from "../core/domain.ts";
import {
  ALIASES,
  asBugKind,
  asRole,
  asVerifier,
  BugKind,
  type CacheTtl,
  CODER_ROLES,
  canWriteOrRun,
  DEFAULT_TASK_MODEL,
  newBrainRequest,
  newChangeset,
  newSandboxPolicy,
  newSubagent,
  parsePlan,
  Role,
  type SandboxPolicy,
  Verifier,
  writtenPaths,
} from "../core/domain.ts";
import type { SquadKind } from "../core/wire.ts";
import { sleep, untilAborted } from "../std/aio.ts";
import { InvalidValueError } from "../std/errors.ts";
import { readText, relativeTo, resolveReal } from "../std/files.ts";
import { compactNumber, compareCodePoints } from "../std/text.ts";
import {
  integerAt,
  type ModelRecord,
  mismatch,
  numberAt,
  recordListAt,
  recordOf,
  textAt,
  textListAt,
} from "./model_output.ts";

export const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
export const WRITE_TOOLS: readonly string[] = [...READ_TOOLS, "Edit", "Write"];
export const WEB_TOOLS: readonly string[] = ["WebSearch", "WebFetch"];

export const PERSONAS: string = path.join(import.meta.dirname, "personas");

export const COMMON: string = readText(path.join(PERSONAS, "COMMON.md")).trim();

const SOUL_FILE = "SOUL.md";

function soulFirst(left: string, right: string): number {
  if (left === SOUL_FILE) return -1;
  if (right === SOUL_FILE) return 1;
  return compareCodePoints(left, right);
}

export function loadPersona(folder: string): string {
  if (!existsSync(folder)) return "";
  return readdirSync(folder)
    .filter((name) => name.endsWith(".md"))
    .sort(soulFirst)
    .map((name) => readText(path.join(folder, name)).trim())
    .join("\n\n");
}

const builtInPersonas = new Map<string, string>();

export function promptFor(name: string): string {
  const known = builtInPersonas.get(name);
  if (known !== undefined) return known;
  const prompt = loadPersona(path.join(PERSONAS, name));
  builtInPersonas.set(name, prompt);
  return prompt;
}

export function personaPrompt(name: string): string {
  return `${promptFor(name)}\n\n${COMMON}`;
}

export class AgentError extends Error {
  override name = "AgentError";
  readonly costUsd: number;

  constructor(who: string, message: string, costUsd = 0) {
    super(`${who}: ${message}`);
    this.costUsd = costUsd;
  }
}

const NARRATE_FOR_WATCHERS =
  " Think out loud for the humans watching: before each tool call and before your final " +
  "answer, write one or two plain sentences on what you found and what you will do next.";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

function durationWords(seconds: number): string {
  if (seconds >= SECONDS_PER_HOUR) return `${compactNumber(seconds / SECONDS_PER_HOUR)} h`;
  if (seconds >= SECONDS_PER_MINUTE) return `${compactNumber(seconds / SECONDS_PER_MINUTE)} min`;
  return `${compactNumber(seconds)} s`;
}

export const SPEND_LIMITS = {
  default: { maxCalls: 30, maxBudgetUsd: 5.0 },
  techLead: { maxCalls: 40, maxBudgetUsd: 2.0 },
  developer: { maxCalls: 60 },
  desk: { maxCalls: 20, maxBudgetUsd: 1.0 },
  department: { maxCalls: 40, maxBudgetUsd: 2.0 },
  router: { maxCalls: 1, maxBudgetUsd: 0.1 },
  watchdog: { maxCalls: 1, maxBudgetUsd: 0.05 },
  answerCheck: { maxCalls: 1, maxBudgetUsd: 0.1 },
} as const;

const DEFAULT_IDLE_SECONDS: number = 20 * SECONDS_PER_MINUTE;
const DEFAULT_MAX_RUN_SECONDS: number = 3 * SECONDS_PER_HOUR;
const IDLE_TICK_MAX_SECONDS = 30;
const MS_PER_SECOND = 1000;

export interface AgentOptions {
  name?: string;
  prompt?: string;
  maxCalls?: number;
  maxBudgetUsd?: number;
  rules?: string;
  extraTools?: readonly string[];
  subagents?: readonly Subagent[];
  functions?: readonly HarnessTool[];
  kit?: Toolkit | null;
  note?: string;
  seat?: string | null;
  confined?: boolean;
  isolated?: boolean;
  denied?: readonly string[];
  web?: RequestHooks["web"];
  cacheTtl?: CacheTtl | null;
  hooks?: RunHooks;
  copy?: SessionFork | null;
  onSession?: ((session: string, tail: string | null) => void) | null;
  idleSeconds?: number;
  maxRunSeconds?: number;
  now?: () => number;
}

export type RunHooks = Partial<
  Pick<
    BrainRequestFields,
    | "steers"
    | "onDelivered"
    | "onControl"
    | "beforeWrite"
    | "watchShell"
    | "beforeStop"
    | "approval"
    | "canUseTool"
  >
>;

interface KindDefaults {
  tools?: readonly string[];
  afterEdits?: readonly string[];
  session?: string;
}

interface Equipment {
  readonly tools: readonly string[];
  readonly functions: readonly HarnessTool[];
  readonly subagents: readonly Subagent[];
  readonly note: string;
}

function lentEquipment(own: Omit<Equipment, "note">, kit: Toolkit | null): Equipment {
  if (kit === null) return { ...own, note: "" };
  const standInsByName = new Map(kit.functions.map((tool) => [tool.name, tool]));
  const lentTools = kit.lentNames(own.tools);
  return {
    tools: lentTools.filter((name) => !standInsByName.has(name)),
    functions: [...lentTools.flatMap((name) => standInsByName.get(name) ?? []), ...own.functions],
    subagents: own.subagents.map((subagent) => ({
      ...subagent,
      tools: kit.lentNames(subagent.tools),
    })),
    note: kit.note,
  };
}

function equipmentFor(options: AgentOptions & KindDefaults): Equipment {
  const equipment = lentEquipment(
    {
      tools: [...(options.tools ?? READ_TOOLS), ...(options.extraTools ?? [])],
      functions: options.functions ?? [],
      subagents: options.subagents ?? [],
    },
    options.kit ?? null,
  );
  const note = [equipment.note, options.note ?? ""].filter(Boolean).join("\n\n");
  return { ...equipment, note };
}

function withDenied(policy: SandboxPolicy, denied: readonly string[]): SandboxPolicy {
  if (denied.length === 0) return policy;
  return { ...policy, deniedCommands: [...policy.deniedCommands, ...denied] };
}

interface Restrictions {
  readonly denied: readonly string[];
  readonly ignoresRepoSettings: boolean;
  readonly confined: boolean;
  readonly isGuest: boolean;
}

function restrictionsFor(options: AgentOptions): Restrictions {
  const ignoresRepoSettings = (options.kit?.confined ?? false) || (options.isolated ?? false);
  return {
    denied: [...(options.kit?.denied ?? []), ...(options.denied ?? [])],
    ignoresRepoSettings,
    confined: options.confined ?? ignoresRepoSettings,
    isGuest: options.seat === "guest",
  };
}

interface Limits {
  readonly maxCalls: number;
  readonly maxBudgetUsd: number;
  readonly idleSeconds: number;
  readonly maxRunSeconds: number;
  readonly now: () => number;
}

function limitsFor(options: AgentOptions): Limits {
  return {
    maxCalls: options.maxCalls ?? SPEND_LIMITS.default.maxCalls,
    maxBudgetUsd: options.maxBudgetUsd ?? SPEND_LIMITS.default.maxBudgetUsd,
    idleSeconds: options.idleSeconds ?? DEFAULT_IDLE_SECONDS,
    maxRunSeconds: options.maxRunSeconds ?? DEFAULT_MAX_RUN_SECONDS,
    now: options.now ?? ((): number => performance.now() / MS_PER_SECOND),
  };
}

export interface AgentOutcome<T> {
  readonly output: T;
  readonly costUsd: number;
  readonly usage: Partial<Usage>;
}

export function sessionName(base: string, seat?: string | null): string {
  return seat ? `${base}.${seat}` : base;
}

class IdleClock {
  private readonly limits: Limits;
  private readonly startedAt: number;
  private lastSignAt: number;
  private isChecking = false;
  private heldCalls = 0;

  constructor(limits: Limits) {
    this.limits = limits;
    this.startedAt = limits.now();
    this.lastSignAt = this.startedAt;
  }

  watching(trace: TraceListener | undefined): TraceListener {
    return (event: TraceEvent): void => {
      this.lastSignAt = this.limits.now();
      if (trace) trace(event);
    };
  }

  lend(request: BrainRequest): BrainRequest {
    const { canUseTool } = request.access;
    const { beforeStop, web } = request.hooks;
    return {
      ...request,
      access: {
        ...request.access,
        ...(canUseTool !== null && { canUseTool: this.held(canUseTool) }),
      },
      hooks: {
        ...request.hooks,
        ...(beforeStop !== null && { beforeStop: this.paused(beforeStop) }),
        ...(web !== null && { web: { ...web, before: this.held(web.before) } }),
      },
    };
  }

  stopReason(): string | null {
    const now = this.limits.now();
    const { maxRunSeconds, idleSeconds } = this.limits;
    if (now - this.startedAt > maxRunSeconds) {
      return `still running after ${durationWords(maxRunSeconds)}`;
    }
    const isWaiting = this.isChecking || this.heldCalls > 0;
    if (!isWaiting && now - this.lastSignAt > idleSeconds) {
      return `no sign of work for ${durationWords(idleSeconds)}`;
    }
    return null;
  }

  private paused(
    check: NonNullable<RequestHooks["beforeStop"]>,
  ): NonNullable<RequestHooks["beforeStop"]> {
    return async (context: StopContext): Promise<string | null> => {
      this.isChecking = true;
      try {
        return await check(context);
      } finally {
        this.isChecking = false;
        this.lastSignAt = this.limits.now();
      }
    };
  }

  private held<Args extends unknown[], Result>(
    call: (...args: Args) => Promise<Result>,
  ): (...args: Args) => Promise<Result> {
    return async (...args: Args): Promise<Result> => {
      this.heldCalls += 1;
      try {
        return await call(...args);
      } finally {
        this.heldCalls -= 1;
        this.lastSignAt = this.limits.now();
      }
    };
  }
}

interface Tracked<T> {
  readonly trace: TraceListener | undefined;
  readonly finish: (result: BrainResult) => AgentOutcome<T>;
}

export abstract class Agent<T> {
  readonly tools: readonly string[];
  protected readonly rules: string = "";
  protected readonly outputSchema: Record<string, unknown> | null = null;
  protected readonly stateless: boolean = false;
  protected readonly claudeCode: boolean = true;
  protected readonly liveText: boolean = true;
  private readonly equipment: Equipment;
  private readonly restrictions: Restrictions;
  private readonly limits: Limits;
  private readonly afterEdits: readonly string[];
  private readonly rulesInstead: string | null;
  private readonly web: RequestHooks["web"];
  private readonly cacheTtl: CacheTtl | null;
  private readonly hooks: RunHooks;
  private readonly copy: SessionFork | null;
  private readonly onSession: AgentOptions["onSession"];

  readonly role: Role | null;
  private readonly name: string;
  private readonly session: string;
  private readonly prompt: string;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    role: Role | null,
    options: AgentOptions & KindDefaults = {},
  ) {
    const name = options.name || role;
    if (!name) throw new Error("an agent with no role needs a name");
    this.brain = brain;
    this.sessions = sessions;
    this.role = role;
    this.name = name;
    this.session = sessionName(options.session ?? role ?? name, options.seat);
    this.prompt = options.prompt || (role ? promptFor(role) : "");
    this.equipment = equipmentFor(options);
    this.tools = this.equipment.tools;
    this.restrictions = restrictionsFor(options);
    this.limits = limitsFor(options);
    this.web = options.web ?? null;
    this.rulesInstead = options.rules ?? null;
    this.afterEdits = options.afterEdits ?? [];
    this.cacheTtl = options.cacheTtl ?? null;
    this.hooks = options.hooks ?? {};
    this.copy = options.copy ?? null;
    this.onSession = options.onSession ?? null;
  }

  async run(
    task: AgentAssignment,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<AgentOutcome<T>> {
    const tracked = this.tracked(task, trace);
    const result = await this.runOnce(task, tracked.trace, signal);
    try {
      return tracked.finish(result);
    } catch (error) {
      if (error instanceof InvalidValueError) throw this.failure(error.message, result.costUsd);
      throw error;
    }
  }

  protected tracked(_task: AgentAssignment, trace?: TraceListener): Tracked<T> {
    return { trace, finish: (result: BrainResult): AgentOutcome<T> => this.done(result) };
  }

  protected done(result: BrainResult, output: T = this.parse(result)): AgentOutcome<T> {
    return { output, costUsd: result.costUsd, usage: result.usage };
  }

  protected async runOnce(
    task: AgentAssignment,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const result = await this.watched(this.requestFor(task), trace, signal);
    if (!this.stateless) this.sessions.set(task.channel, this.session, result.sessionId);
    if (result.isError) throw this.failure(result.error || result.text, result.costUsd);
    this.onSession?.(result.sessionId, result.tail);
    return result;
  }

  private requestFor(task: AgentAssignment): BrainRequest {
    const note = this.equipment.note ? `\n\n${this.equipment.note}` : "";
    const ownSession = this.stateless ? null : this.sessions.get(task.channel, this.session);
    const copy = ownSession === null ? this.copy : null;
    return newBrainRequest({
      systemPrompt: `${this.prompt}\n\n${COMMON}${this.rulesInstead ?? this.rules}${NARRATE_FOR_WATCHERS}${note}`,
      instruction: task.instruction,
      cwd: task.cwd,
      sessionId: ownSession ?? copy?.session ?? null,
      fork: copy === null ? null : { messageId: copy.messageId },
      tools: this.tools,
      outputSchema: this.outputSchema,
      maxCalls: this.limits.maxCalls,
      maxBudgetUsd: this.limits.maxBudgetUsd,
      sandbox: withDenied(newSandboxPolicy(), this.restrictions.denied),
      subagents: this.equipment.subagents.map((subagent) => ({
        ...subagent,
        prompt: `${subagent.prompt}\n\n${COMMON}${note}`,
      })),
      afterEdits: this.afterEdits,
      functions: this.equipment.functions,
      model: task.model,
      effort: task.effort,
      images: task.images,
      claudeCode: this.claudeCode,
      trusted: !this.restrictions.ignoresRepoSettings,
      cacheTtl: this.cacheTtl,
      stateless: this.stateless,
      liveText: this.liveText,
      readRoot: this.restrictions.confined ? task.cwd : null,
      web: this.web,
      ...this.hooks,
      mcp: this.mcpAccess(),
    });
  }

  private mcpAccess(): RequestAccess["mcp"] {
    if (!this.claudeCode || this.restrictions.isGuest) return null;
    return {
      role: this.role ?? this.name,
      readOnly: !canWriteOrRun(this.tools, this.equipment.functions),
    };
  }

  private async watched(
    request: BrainRequest,
    trace: TraceListener | undefined,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const clock = new IdleClock(this.limits);
    const controller = new AbortController();
    const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const progress = { isFinished: false };
    const run = this.brain.run(clock.lend(request), clock.watching(trace), runSignal);
    const markFinished = (): void => {
      progress.isFinished = true;
    };
    const settled = run.then(markFinished, markFinished);
    try {
      await this.waitWhileWorking({ settled, progress, clock, signal: runSignal });
      return await run;
    } finally {
      if (!progress.isFinished) {
        controller.abort();
        await settled;
      }
    }
  }

  private async waitWhileWorking(watch: {
    settled: Promise<void>;
    progress: { readonly isFinished: boolean };
    clock: IdleClock;
    signal: AbortSignal;
  }): Promise<void> {
    const tickMs = Math.min(IDLE_TICK_MAX_SECONDS, this.limits.idleSeconds / 2) * MS_PER_SECOND;
    while (!watch.progress.isFinished) {
      const tick = new AbortController();
      try {
        const pause = sleep(tickMs, tick.signal).catch(() => undefined);
        await untilAborted(Promise.race([watch.settled, pause]), watch.signal);
      } finally {
        tick.abort();
      }
      const reason = watch.progress.isFinished ? null : watch.clock.stopReason();
      if (reason !== null) throw this.failure(`${reason}: stopped`);
    }
  }

  protected failure(message: string, costUsd = 0): AgentError {
    return new AgentError(this.name, message, costUsd);
  }

  abstract parse(result: BrainResult): T;
}

export function schema(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const STRINGS = { type: "array", items: { type: "string" } };

const RECORDS =
  " Earlier features each left a record in docs/features/*.md: the request, the spec, the" +
  " plan, and what the human approved or rejected at each gate and why. When that folder" +
  " exists, read the records that touch the same area first, and do not propose again" +
  " what a human rejected there.";

function criterionOf(record: ModelRecord): FeatureSpec["acceptanceCriteria"][number] {
  return { text: textAt(record, "text"), verify: asVerifier(textAt(record, "verify")) };
}

function questionOf(record: ModelRecord): FeatureSpec["questions"][number] {
  const options = textListAt(record, "options");
  const recommended = integerAt(record, "recommended");
  return {
    question: textAt(record, "question"),
    options,
    recommended: Math.min(Math.max(recommended, 0), options.length - 1),
  };
}

class BusinessAnalystAgent extends Agent<FeatureSpec> {
  protected override readonly rules =
    " Who can check what in this team: reviewers read the code and the tests; nobody" +
    " can run a command of their own, but the harness runs the checks the repo declares" +
    " (its tests, its linter) on every change and shows reviewers the results." +
    " verify=read when reading the code, a test or those results settles a" +
    " criterion, run when only running the app does, human when a person must" +
    " look (staging, UX). Run and human criteria go to the human at the done gate." +
    RECORDS;
  protected override readonly outputSchema = schema({
    title: { type: "string" },
    userStories: STRINGS,
    acceptanceCriteria: {
      type: "array",
      items: schema({
        text: { type: "string" },
        verify: { type: "string", enum: Object.values(Verifier) },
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

  parse(result: BrainResult): FeatureSpec {
    const spec = recordOf(result.structured, "the spec");
    return {
      title: textAt(spec, "title"),
      userStories: textListAt(spec, "userStories"),
      acceptanceCriteria: recordListAt(spec, "acceptanceCriteria").map(criterionOf),
      questions: recordListAt(spec, "questions").map(questionOf),
    };
  }
}

const CODER_TOOLS: readonly string[] = WRITE_TOOLS;

const CHANGE_STATUSES: readonly Changeset["status"][] = ["changed", "no_change"];

function relativePath(cwd: string, file: string): string {
  return relativeTo(resolveReal(cwd), resolveReal(path.resolve(cwd, file))) ?? file;
}

export class CoderAgent extends Agent<Changeset> {
  constructor(brain: Brain, sessions: SessionStore, role: Role, options: AgentOptions = {}) {
    super(brain, sessions, role, { ...options, tools: CODER_TOOLS });
  }

  protected override readonly rules =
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
  protected override readonly outputSchema = schema({
    status: { type: "string", enum: CHANGE_STATUSES },
    summary: { type: "string" },
  });

  protected override tracked(task: AgentAssignment, trace?: TraceListener): Tracked<Changeset> {
    const writes = new Map<string, string[]>();
    const failed = new Set<string>();
    return {
      trace: (event: TraceEvent): void => {
        if (event.kind === "tool_use" && event.call && event.input !== null) {
          writes.set(event.call, writtenPaths(event.tool ?? "", event.input));
        } else if (event.kind === "tool_result" && event.call && event.input?.isError) {
          failed.add(event.call);
        }
        if (trace) trace(event);
      },
      finish: (result: BrainResult): AgentOutcome<Changeset> => {
        const files = [...writes]
          .filter(([call]) => !failed.has(call))
          .flatMap(([, paths]) => paths.map((file) => relativePath(task.cwd, file)));
        return this.done(result, { ...this.parse(result), files: [...new Set(files)] });
      },
    };
  }

  parse(result: BrainResult): Changeset {
    const change = recordOf(result.structured, "the change");
    const status = CHANGE_STATUSES.find((known) => known === change.status);
    if (status === undefined) throw mismatch("status is neither changed nor no_change");
    return newChangeset({ status, summary: textAt(change, "summary") });
  }
}

function findingOf(record: ModelRecord): ReviewReport["findings"][number] {
  return {
    title: textAt(record, "title"),
    body: textAt(record, "body"),
    priority: integerAt(record, "priority"),
    confidence: numberAt(record, "confidence"),
    location: textAt(record, "location"),
    kind: asBugKind(record.kind),
    owner: asRole(record.owner),
  };
}

function verifiedOf(record: ModelRecord): ReviewReport["verified"][number] {
  return { criterion: integerAt(record, "criterion"), shot: textAt(record, "shot") };
}

export class ReviewAgent extends Agent<ReviewReport> {
  protected override readonly rules =
    " You have no shell. Unless this run's instruction lends you a browser on the" +
    " running app, you cannot run it either: what only a run or a person can settle" +
    " goes in unverified, never in findings, and verified stays empty. The harness ran" +
    " the checks the repo declares on each change: a change's `checks` lists the" +
    " results, and a passed check settles what it covers: do not list that in unverified.";
  protected override readonly outputSchema = schema({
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

  parse(result: BrainResult): ReviewReport {
    const report = recordOf(result.structured, "the review");
    return {
      findings: recordListAt(report, "findings").map(findingOf),
      unverified: textListAt(report, "unverified"),
      summary: textAt(report, "summary"),
      verified: recordListAt(report, "verified").map(verifiedOf),
    };
  }
}

const CONSULTANT_ROLES: readonly Role[] = [
  Role.BUSINESS_ANALYST,
  Role.AI_ENGINEER,
  Role.SOFTWARE_ENGINEER,
  Role.UI_ENGINEER,
  Role.QUALITY_ASSURANCE,
  Role.DEVOPS_ENGINEER,
];

export const CONSULTANTS: readonly Subagent[] = CONSULTANT_ROLES.map((role) =>
  newSubagent({
    name: role,
    description:
      `${role} of the software team. Use proactively when planning work in its area: ask it` +
      " one concrete question (which files, what contract, what risk).",
    prompt: promptFor(role),
  }),
);

const SORTED_CODERS = [...CODER_ROLES].sort();

export class TechLeadAgent extends Agent<Plan> {
  protected override readonly rules =
    ` Coder roles: ${SORTED_CODERS.join(", ")}. Tools per role: ` +
    SORTED_CODERS.map((role) => `${role}=${CODER_TOOLS.join(",")}`).join("; ") +
    ". Tasks that do not depend on each other run at the same time when their files lists" +
    " do not overlap, two of one role as two agents that do not see each other's work;" +
    " a task with no files listed runs alone." +
    ` A task's model: ${DEFAULT_TASK_MODEL} is the one this feature runs on; haiku is the` +
    " cheapest and weakest, then sonnet, then opus." +
    RECORDS;
  protected override readonly outputSchema = schema({
    tasks: {
      type: "array",
      items: schema({
        id: { type: "string" },
        role: { type: "string", enum: SORTED_CODERS },
        model: { type: "string", enum: [DEFAULT_TASK_MODEL, ...ALIASES] },
        instruction: { type: "string" },
        dependsOn: STRINGS,
        files: STRINGS,
      }),
    },
  });

  constructor(brain: Brain, sessions: SessionStore, options: AgentOptions = {}) {
    super(brain, sessions, Role.TECH_LEAD, {
      ...options,
      ...SPEND_LIMITS.techLead,
      tools: [...READ_TOOLS, "Agent"],
      subagents: options.subagents ?? CONSULTANTS,
    });
  }

  parse(result: BrainResult): Plan {
    const plan = recordOf(result.structured, "the plan");
    try {
      return parsePlan(plan);
    } catch (error) {
      if (!(error instanceof InvalidValueError)) throw error;
      throw new InvalidValueError(`invalid plan: ${error.message}`);
    }
  }
}

export interface SquadSeat {
  readonly personas: readonly string[];
  readonly rules?: string;
  readonly extraTools?: readonly string[];
  readonly subagents?: readonly Subagent[];
  readonly writesOnly?: RegExp;
}

const RESEARCH_EXPERIMENTS: Omit<SquadSeat, "personas"> = {
  extraTools: ["Bash"],
  rules:
    " The question and this plan were already approved by a human at their gates. Do the task" +
    " now: no other approval or confirmation is coming. You have a shell: run your experiment" +
    " and report only numbers your commands printed. If the task needs no change, return status" +
    " no_change and say why in summary. Other coders may be working on other files at the same" +
    " time: change only the files your task names.",
};

export const SQUAD_SEATS: Record<SquadKind, Partial<Record<Role, SquadSeat>>> = {
  software: {},
  research: {
    [Role.BUSINESS_ANALYST]: {
      personas: ["research/business-analyst"],
      rules:
        " Who can check what in this squad: the method reviewer reads the scripts and runs code" +
        " of its own. verify=read when a script or a results file settles a criterion, run when" +
        " it has to be computed again, human when a person must judge it." +
        RECORDS,
    },
    [Role.TECH_LEAD]: {
      personas: ["research/tech-lead"],
      subagents: [],
      rules:
        ` Coder roles: ${SORTED_CODERS.join(", ")}; each reads, writes and runs commands. Tasks` +
        " that do not depend on each other run at the same time when their files lists do not" +
        " overlap; a task with no files listed runs alone." +
        ` A task's model: ${DEFAULT_TASK_MODEL} is the one this feature runs on; haiku is the` +
        " cheapest and weakest, then sonnet, then opus." +
        RECORDS,
    },
    [Role.SOFTWARE_ENGINEER]: {
      personas: ["research/software-engineer"],
      ...RESEARCH_EXPERIMENTS,
    },
    [Role.AI_ENGINEER]: { personas: ["research/ai-engineer"], ...RESEARCH_EXPERIMENTS },
    [Role.UI_ENGINEER]: { personas: ["research/ui-engineer"], ...RESEARCH_EXPERIMENTS },
    [Role.QUALITY_ASSURANCE]: {
      personas: ["method-review", "research/quality-assurance"],
      extraTools: ["Edit", "Write", "Bash"],
      writesOnly: /^research\/[^/]+\/review\//,
      rules:
        " You have a shell and no app to open. The harness ran the checks the repo declares on" +
        " each change: a change's `checks` lists the results.",
    },
  },
};

export type FlowOutput = FeatureSpec | Changeset | ReviewReport | Plan;

interface Assembly {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly role: Role;
  readonly options: AgentOptions;
}

type AgentFactory = (assembly: Assembly) => Agent<FlowOutput>;

type FlowRole = Exclude<Role, typeof Role.ROUTER>;

function analyst({ brain, sessions, role, options }: Assembly): Agent<FlowOutput> {
  return new BusinessAnalystAgent(brain, sessions, role, options);
}

function coder({ brain, sessions, role, options }: Assembly): Agent<FlowOutput> {
  return new CoderAgent(brain, sessions, role, options);
}

function reviewer({ brain, sessions, role, options }: Assembly): Agent<FlowOutput> {
  return new ReviewAgent(brain, sessions, role, options);
}

function planner({ brain, sessions, options }: Assembly): Agent<FlowOutput> {
  return new TechLeadAgent(brain, sessions, options);
}

const AGENT_BY_ROLE: Record<FlowRole, AgentFactory> = {
  [Role.BUSINESS_ANALYST]: analyst,
  [Role.AI_ENGINEER]: coder,
  [Role.SOFTWARE_ENGINEER]: coder,
  [Role.UI_ENGINEER]: coder,
  [Role.QUALITY_ASSURANCE]: reviewer,
  [Role.DEVOPS_ENGINEER]: reviewer,
  [Role.TECH_LEAD]: planner,
};

export function agentFor(
  role: Role,
  brain: Brain,
  sessions: SessionStore,
  options: AgentOptions = {},
): Agent<FlowOutput> {
  if (role === Role.ROUTER) throw new InvalidValueError(`no agent works a feature as ${role}`);
  return AGENT_BY_ROLE[role]({ brain, sessions, role, options });
}
