import { randomBytes } from "node:crypto";
import path from "node:path";
import { personaPrompt, READ_TOOLS, WEB_TOOLS } from "../agents/agents.ts";
import { type ModelRecord, recordOf, textAt, textListAt } from "../agents/model_output.ts";
import type { Brain } from "../brains/brain.ts";
import { fenceUntrusted, newBrainRequest } from "../core/domain.ts";
import { checksText } from "../core/flow.ts";
import type { Secrets } from "../core/secrets.ts";
import type { RoutineKind, RoutineStatus } from "../core/wire.ts";
import * as slack from "../integrations/slack.ts";
import type { Memory } from "../memory/index.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { featureTitle } from "../orchestrator/slips.ts";
import { type Feature, isOpen, State, waitingGate } from "../orchestrator/state.ts";
import type { FeatureChats } from "../orchestrator/store.ts";
import * as checks from "../repo/checks.ts";
import { gitRead } from "../repo/repo.ts";
import { Lock } from "../std/aio.ts";
import { dayMonthTime, hourMinute, isoDate, isoSeconds } from "../std/dates.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import { readJson, writeJson } from "../std/files.ts";
import { redact } from "../std/redact.ts";
import { decimals, splitLines } from "../std/text.ts";
import type { Json } from "../std/values.ts";

export const ROUTINES_CHAT: string = "web:routines";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WHEN = new RegExp(
  `^(?:(?:daily|weekly (?:${DAYS.join("|")})) (?:[01]\\d|2[0-3]):[0-5]\\d|every [1-9]\\d*[mh])`,
);
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const MS_PER_SECOND = 1000;
const MS_PER_DAY: number = 24 * MINUTES_PER_HOUR * MS_PER_MINUTE;
const DAYS_PER_WEEK: number = DAYS.length;
const DAYS_AFTER_MONDAY_OF_SUNDAY = 6;
const MIN_EVERY_MINUTES = 5;
const WHEN_SHOWN_CHARS = 20;
const TITLE_PROMPT_CHARS = 60;
const REQUEST_SHOWN_CHARS = 120;
const LAST_REPORT_CHARS = 2000;
const MAX_OPEN_CLEANUP_FEATURES = 3;
const MAX_REQUESTS = 3;
const MAX_PROPOSALS = 10;
const STATUS_LINES_SHOWN = 40;
const LOG_LINES_SHOWN = 50;
const ID_BYTES = 2;
const ROUTINE_MODEL = "haiku";
const ROUTINE_EFFORT = "low";
const CLEANUP_OFF =
  "a clean-up opens gated features and the feature flow is off: /settings flows on turns it on";
const CLEANUP =
  "Look for leftovers in this repo: code nothing uses any more (functions, files, exports," +
  " dependencies) and documentation that describes behaviour the code no longer has. Put" +
  ` each one in \`requests\`, the most certain first, at most ${MAX_REQUESTS}.`;
const REQUEST =
  "A clean-up proposed by a scheduled routine that read the repo (nobody asked for it;" +
  " check that it is true before doing it):\n\n";
const REPORT =
  "Write the report of the work on this repository since {since}, for the team's channel," +
  " from the facts below: the commits, the uncommitted changes, and the features the AI team" +
  " (luxebots) moved. Group by topic, not by commit: what was done, what is in progress or" +
  " waits for a human (name the gate), what is stuck (halted, failing checks). A few lines," +
  " names and numbers exact, nothing that is not in the facts; read the repo when a change" +
  " needs it. `new` is false when the facts show no work.";
const PROPOSE =
  `Propose at most ${MAX_PROPOSALS} changes to this memory: retire facts that are wrong or ` +
  "replaced (read the code they cite when one is marked changed since), merge topics that name" +
  " the same thing, rewrite duplicates into one fact. Every proposal says why. `ids` of a" +
  " retire or a rewrite are fact ids like #12; of a merge, the two topic names exactly as a" +
  " `close topics` line gives them, the first folded into the second. `text` is the new fact" +
  " of a rewrite, else empty. Your proposals replace the" +
  " earlier ones: list again every proposal from your last report that still holds.";
const SCHEMA: Json = {
  type: "object",
  properties: {
    new: { type: "boolean" },
    report: { type: "string" },
    requests: { type: "array", maxItems: MAX_REQUESTS, items: { type: "string" } },
  },
  required: ["new", "report", "requests"],
  additionalProperties: false,
};
const PROPOSAL = {
  type: "object",
  properties: {
    op: { enum: ["retire", "merge", "rewrite"] },
    ids: { type: "array", items: { type: "string" } },
    text: { type: "string" },
    why: { type: "string" },
  },
  required: ["op", "ids", "text", "why"],
  additionalProperties: false,
};
const MEMORY_SCHEMA: Json = {
  type: "object",
  properties: {
    new: { type: "boolean" },
    report: { type: "string" },
    proposals: { type: "array", maxItems: MAX_PROPOSALS, items: PROPOSAL },
  },
  required: ["new", "report", "proposals"],
  additionalProperties: false,
};

interface RoutineAnswer {
  readonly report: string;
  readonly requests: readonly string[];
  readonly proposals: unknown[];
}

function answerOf(structured: unknown): RoutineAnswer | null {
  if (structured === null || structured === undefined) return null;
  const answer: ModelRecord = recordOf(structured, "the routine's answer");
  if (!answer.new) return null;
  return {
    report: textAt(answer, "report"),
    requests: answer.requests === undefined ? [] : textListAt(answer, "requests"),
    proposals: Array.isArray(answer.proposals) ? answer.proposals : [],
  };
}

interface Routine {
  id: string;
  when: string;
  prompt: string;
  model: string;
  kind: RoutineKind;
  lastRun: string;
  lastReport: string;
  costUsd: number;
  paused: boolean;
}

function newRoutine(init: Pick<Routine, "id" | "when" | "prompt"> & Partial<Routine>): Routine {
  return {
    id: init.id,
    when: init.when,
    prompt: init.prompt,
    model: init.model ?? ROUTINE_MODEL,
    kind: init.kind ?? "custom",
    lastRun: init.lastRun ?? "",
    lastReport: init.lastReport ?? "",
    costUsd: init.costUsd ?? 0.0,
    paused: init.paused ?? false,
  };
}

const LEGACY_KINDS = ["memory", "cleanup", "report", "news"] as const;

type StoredRoutine = Partial<Routine> &
  Pick<Routine, "id" | "when" | "prompt"> &
  Partial<Record<(typeof LEGACY_KINDS)[number], boolean>>;

function storedRoutineOf(value: unknown): StoredRoutine {
  const record = recordOf(value, "a stored routine");
  for (const key of ["id", "when", "prompt"]) textAt(record, key);
  return record as unknown as StoredRoutine;
}

function loadRoutine(stored: StoredRoutine, now: string): Routine {
  const { cleanup, report, news, memory, ...rest } = stored;
  const flags = { memory, cleanup, report, news };
  const legacyKind = LEGACY_KINDS.find((kind) => flags[kind]) ?? "custom";
  return newRoutine({ ...rest, kind: stored.kind ?? legacyKind, lastRun: stored.lastRun || now });
}

export class RoutineMisfit extends InvalidValueError {}

export interface SplitWhen {
  readonly when: string;
  readonly rest: string;
}

export function splitWhen(arg: string): SplitWhen {
  const found = WHEN.exec(arg);
  if (found === null || arg.slice(found[0].length, found[0].length + 1).trim() !== "") {
    throw new RoutineMisfit(`not a time: ${arg.slice(0, WHEN_SHOWN_CHARS)}`);
  }
  const when = found[0];
  if (when.startsWith("every") && everyMs(when) < MIN_EVERY_MINUTES * MS_PER_MINUTE) {
    throw new InvalidValueError(`every: ${MIN_EVERY_MINUTES}m at least (each run is a model call)`);
  }
  return { when, rest: arg.slice(found[0].length).trim() };
}

function everyMs(when: string): number {
  const interval = when.split(" ")[1];
  const minutesPerUnit = interval.endsWith("h") ? MINUTES_PER_HOUR : 1;
  return Number(interval.slice(0, -1)) * minutesPerUnit * MS_PER_MINUTE;
}

function fromIso(text: string): Date {
  const date = new Date(text);
  if (text === "" || Number.isNaN(date.getTime())) {
    throw new InvalidValueError(`Invalid isoformat string: '${text}'`);
  }
  return date;
}

export function due(when: string, last: Date, now: Date): boolean {
  return nextRun(when, last) <= now;
}

function mondayFirstWeekday(date: Date): number {
  return (date.getDay() + DAYS_AFTER_MONDAY_OF_SUNDAY) % DAYS_PER_WEEK;
}

export function nextRun(when: string, last: Date): Date {
  if (when.startsWith("every")) return new Date(last.getTime() + everyMs(when));
  const parts = when.split(" ");
  const isWeekly = parts[0] === "weekly";
  const [hour, minute] = parts[parts.length - 1].split(":").map(Number);
  const slot = new Date(last);
  slot.setHours(hour, minute, 0, 0);
  if (isWeekly) {
    const daysAhead = DAYS.indexOf(parts[1]) - mondayFirstWeekday(slot) + DAYS_PER_WEEK;
    slot.setDate(slot.getDate() + (daysAhead % DAYS_PER_WEEK));
  }
  if (slot <= last) slot.setDate(slot.getDate() + (isWeekly ? DAYS_PER_WEEK : 1));
  return slot;
}

const ROUTINE_RUN = { maxCalls: 25, maxBudgetUsd: 0.5 } as const;

type RunPlan = { parts: string[]; graph?: Memory } | { done: boolean };

type RoutineOrchestrator = Pick<
  Orchestrator,
  "flowsOn" | "features" | "spans" | "feature" | "startFeature"
>;

interface BriefContext {
  readonly routine: Routine;
  readonly lastRun: string;
  readonly now: Date;
  readonly repo: string;
  readonly orchestrator: RoutineOrchestrator;
  readonly memory: Memory | null;
  readonly sayNoMemory: () => void;
}

interface KindSpec {
  readonly persona: string;
  readonly tools: readonly string[];
  readonly schema: Json;
  readonly runsChecks: boolean;
  readonly claudeCode: boolean;
  readonly fixedPrompt: string | null;
  readonly asksForPrompt: boolean;
  readonly needsFlow: boolean;
  readonly title: (routine: Pick<Routine, "kind" | "prompt">, repo: string) => string;
  readonly brief: (context: BriefContext) => Promise<RunPlan>;
}

async function promptBrief({ routine }: BriefContext): Promise<RunPlan> {
  return { parts: [routine.prompt] };
}

async function newsBrief({ routine, now }: BriefContext): Promise<RunPlan> {
  const time = `${isoDate(now)} ${hourMinute(now)}`;
  return { parts: [`It is now ${time}. Look for news on: ${routine.prompt}`] };
}

async function reportBrief(context: BriefContext): Promise<RunPlan> {
  const { routine, lastRun, now } = context;
  const since = routine.lastReport !== "" ? fromIso(lastRun) : new Date(now.getTime() - MS_PER_DAY);
  const work = await workSince(context.repo, context.orchestrator, since);
  return { parts: [REPORT.replace("{since}", dayMonthTime(since)), routine.prompt, work] };
}

async function memoryBrief({ routine, memory, sayNoMemory }: BriefContext): Promise<RunPlan> {
  if (memory === null) {
    sayNoMemory();
    return { done: true };
  }
  const found = memory.cleanup.lint();
  if (found.length === 0) return { done: false };
  return {
    parts: [
      routine.prompt,
      `What the harness's lint found:\n${found.map((finding) => finding.line).join("\n")}`,
      `The kept facts those lines concern:\n${memory.cleanup.context(found)}`,
    ],
    graph: memory,
  };
}

const REPO_READER = {
  persona: "routine",
  tools: READ_TOOLS,
  schema: SCHEMA,
  runsChecks: true,
  claudeCode: true,
  needsFlow: false,
} as const;

const KINDS: Record<RoutineKind, KindSpec> = {
  custom: {
    ...REPO_READER,
    fixedPrompt: null,
    asksForPrompt: true,
    title: (routine: Pick<Routine, "prompt">): string =>
      routine.prompt.slice(0, TITLE_PROMPT_CHARS),
    brief: promptBrief,
  },
  cleanup: {
    ...REPO_READER,
    fixedPrompt: CLEANUP,
    asksForPrompt: false,
    needsFlow: true,
    title: (): string => "cleanup",
    brief: promptBrief,
  },
  report: {
    ...REPO_READER,
    fixedPrompt: null,
    asksForPrompt: false,
    title: (_: unknown, repo: string): string => `report on ${path.basename(repo)}`,
    brief: reportBrief,
  },
  news: {
    persona: "news",
    tools: WEB_TOOLS,
    schema: SCHEMA,
    runsChecks: false,
    claudeCode: false,
    fixedPrompt: null,
    asksForPrompt: true,
    needsFlow: false,
    title: (routine: Pick<Routine, "prompt">): string =>
      `news: ${routine.prompt.slice(0, TITLE_PROMPT_CHARS)}`,
    brief: newsBrief,
  },
  memory: {
    ...REPO_READER,
    schema: MEMORY_SCHEMA,
    runsChecks: false,
    fixedPrompt: PROPOSE,
    asksForPrompt: false,
    title: (): string => "memory clean-up",
    brief: memoryBrief,
  },
};

async function gitOutput(repo: string, args: string[]): Promise<string> {
  const run = await gitRead(args, repo);
  return "out" in run ? run.out.toString("utf-8").trim() : run.why;
}

function whereOf(feature: Feature): string {
  const waiting = waitingGate(feature);
  if (waiting !== null) {
    const { gate, taskId } = waiting;
    return `waiting for a human at the ${gate} gate${taskId ? ` (task ${taskId})` : ""}`;
  }
  if (feature.state === State.HALTED) return `halted: ${feature.stopReason}`;
  if (feature.state === State.DECLINED) return `declined: ${feature.stopReason}`;
  return String(feature.state);
}

function featureLine(feature: Feature): string {
  const cost = decimals(feature.costUsd, 2);
  return `- ${feature.id} · ${featureTitle(feature)} · ${whereOf(feature)} · $${cost}`;
}

function cappedStatus(status: string): string[] {
  const lines = splitLines(status);
  if (lines.length <= STATUS_LINES_SHOWN) return lines;
  const rest = `... and ${lines.length - STATUS_LINES_SHOWN} more`;
  return [...lines.slice(0, STATUS_LINES_SHOWN), rest];
}

async function workSince(
  repo: string,
  orchestrator: RoutineOrchestrator,
  since: Date,
): Promise<string> {
  const log = await gitOutput(repo, [
    "log",
    `--since=${isoSeconds(since)}`,
    "-n",
    String(LOG_LINES_SHOWN),
    "--date=format:%d/%m %H:%M",
    "--format=%h %ad %an: %s",
  ]);
  const status = cappedStatus(await gitOutput(repo, ["status", "--short"]));
  const spans = orchestrator.spans();
  const sinceSeconds = since.getTime() / MS_PER_SECOND;
  const moved = orchestrator
    .features()
    .filter((feature) => (spans.get(feature.id)?.lastAt ?? 0) >= sinceSeconds);
  return [
    `Commits since then (git log):\n${fenceUntrusted("git log, data", log || "(none)")}`,
    `Uncommitted changes (git status):\n${fenceUntrusted("git status, data", status.join("\n") || "(none)")}`,
    "Features of the AI team that moved since then (id · title · where · cost so" +
      ` far):\n${moved.map(featureLine).join("\n") || "(none)"}`,
  ].join("\n\n");
}

async function checksPart(repo: string, refusal: checks.ChecksRefusal): Promise<string[]> {
  const declared = checks.loadOrNone(repo, { refusal });
  if (declared === null || declared.commands.size === 0) return [];
  const results = await checks.runChecks(repo, { declared });
  return [`The repo's declared checks, run by the harness just now:\n${checksText(results)}`];
}

export interface RoutinesDependencies {
  memory: Memory | null;
  links: FeatureChats;
  refusal: checks.ChecksRefusal;
  notify: (text: string) => void;
  now?: () => Date;
  post?: slack.Post;
  secrets: Secrets;
  scope?: string;
}

export class Routines {
  private readonly items: Routine[];
  private readonly file: string;
  private readonly repo: string;
  private readonly brain: Brain;
  private readonly orchestrator: RoutineOrchestrator;
  private readonly memory: Memory | null;
  private readonly refusal: checks.ChecksRefusal;
  private readonly links: FeatureChats;
  private readonly notify: (text: string) => void;
  private readonly now: () => Date;
  private readonly post: slack.Post;
  private readonly secrets: Secrets;
  private readonly scope: string;
  private readonly busy = new Lock();

  constructor(
    file: string,
    repo: string,
    brain: Brain,
    orchestrator: RoutineOrchestrator,
    options: RoutinesDependencies,
  ) {
    this.file = file;
    this.repo = repo;
    this.brain = brain;
    this.orchestrator = orchestrator;
    this.memory = options.memory;
    this.refusal = options.refusal;
    this.links = options.links;
    this.notify = options.notify;
    this.now = options.now ?? ((): Date => new Date());
    this.post = options.post ?? slack.postNote;
    this.secrets = options.secrets;
    this.scope = options.scope ?? path.basename(path.dirname(file));
    const addedAt = isoSeconds(this.now());
    this.items = readJson<unknown[]>(file, []).map((stored) =>
      loadRoutine(storedRoutineOf(stored), addedAt),
    );
  }

  private save(): void {
    writeJson(this.file, this.items);
  }

  private webhookName(routine: Routine): string {
    return `routines.slack_webhook:${this.scope}:${routine.id}`;
  }

  status(): RoutineStatus[] {
    return this.items.map((routine) => ({
      id: routine.id,
      kind: routine.kind,
      when: routine.when,
      model: routine.model,
      prompt: routine.prompt,
      slack: this.secrets.has(this.webhookName(routine)),
      paused: routine.paused,
      lastRun: routine.lastRun,
      nextRun: routine.paused ? null : isoSeconds(nextRun(routine.when, fromIso(routine.lastRun))),
      costUsd: routine.costUsd,
    }));
  }

  async tick(): Promise<void> {
    for (const routine of [...this.items]) await this.runWhenDue(routine);
  }

  private async runWhenDue(routine: Routine): Promise<void> {
    if (routine.paused) return;
    try {
      if (due(routine.when, fromIso(routine.lastRun), this.now())) await this.run(routine);
    } catch (error) {
      this.notify(`routine ${routine.id} failed: ${errorText(error)}`);
    }
  }

  private run(routine: Routine): Promise<boolean> {
    return this.busy.run(() => this.runLocked(routine));
  }

  private async runLocked(routine: Routine): Promise<boolean> {
    const lastRun = routine.lastRun;
    const now = this.now();
    routine.lastRun = isoSeconds(now);
    this.save();
    const spec = KINDS[routine.kind];
    if (spec.needsFlow && !this.orchestrator.flowsOn) {
      this.notify(`routine ${routine.id} skipped: ${CLEANUP_OFF}`);
      return false;
    }
    const plan = await spec.brief(this.briefContext(routine, lastRun, now));
    if ("done" in plan) return plan.done;
    const instruction = await this.instruction(routine, lastRun, plan.parts);
    const answer = await this.ask(routine, instruction);
    if (answer === null) return false;
    await this.publish(routine, answer, plan.graph);
    return true;
  }

  private briefContext(routine: Routine, lastRun: string, now: Date): BriefContext {
    return {
      routine,
      lastRun,
      now,
      repo: this.repo,
      orchestrator: this.orchestrator,
      memory: this.memory,
      sayNoMemory: (): void =>
        this.notify(`routine ${routine.id} · ${this.title(routine)}\nthere is no memory here`),
    };
  }

  private async instruction(routine: Routine, lastRun: string, parts: string[]): Promise<string> {
    const checked = KINDS[routine.kind].runsChecks ? await checksPart(this.repo, this.refusal) : [];
    const earlier =
      routine.lastReport !== ""
        ? `Your last report, from ${lastRun}:\n${routine.lastReport.slice(0, LAST_REPORT_CHARS)}`
        : "This is your first run: there is no earlier report.";
    return [...parts, ...checked, earlier].filter((part) => part !== "").join("\n\n");
  }

  private async ask(routine: Routine, instruction: string): Promise<RoutineAnswer | null> {
    const spec = KINDS[routine.kind];
    const result = await this.brain.run(
      newBrainRequest({
        systemPrompt: personaPrompt(spec.persona),
        instruction,
        cwd: this.repo,
        readRoot: this.repo,
        model: routine.model,
        effort: ROUTINE_EFFORT,
        tools: spec.tools,
        outputSchema: spec.schema,
        ...ROUTINE_RUN,
        claudeCode: spec.claudeCode,
        stateless: true,
      }),
    );
    routine.costUsd += result.costUsd;
    this.save();
    if (result.isError) throw new Error(result.error || result.text);
    return answerOf(result.structured);
  }

  private async publish(routine: Routine, answer: RoutineAnswer, graph?: Memory): Promise<void> {
    routine.lastReport = answer.report;
    const lines = [`routine ${routine.id} · ${this.title(routine)}`, answer.report];
    if (graph !== undefined) {
      const shown = graph.cleanup.propose(answer.proposals);
      if (shown.length > 0) lines.push(...shown, "/memory apply <n> applies one.");
    }
    if (KINDS[routine.kind].needsFlow) lines.push(...(await this.openFeatures(answer.requests)));
    this.save();
    await this.deliver(routine, lines.join("\n"));
  }

  private async deliver(routine: Routine, text: string): Promise<void> {
    this.notify(text);
    const url = this.secrets.get(this.webhookName(routine));
    if (url === null) return;
    await slack.deliver({
      send: this.post,
      url,
      text: redact(text, { secrets: this.secrets.redactable() }).text,
      onFailure: (why: string): void =>
        this.notify(`routine ${routine.id}: the report did not reach Slack: ${why}`),
    });
  }

  title(routine: Pick<Routine, "kind" | "prompt">): string {
    return KINDS[routine.kind].title(routine, this.repo);
  }

  private async openFeatures(requests: readonly string[]): Promise<string[]> {
    const mine = this.links
      .featuresOf(ROUTINES_CHAT)
      .map((featureId) => this.orchestrator.feature(featureId));
    const room = MAX_OPEN_CLEANUP_FEATURES - mine.filter(isOpen).length;
    const lines: string[] = [];
    for (const request of requests.slice(0, Math.max(room, 0))) {
      const featureId = await this.orchestrator.startFeature(REQUEST + request, {
        chat: ROUTINES_CHAT,
      });
      lines.push(`→ feature ${featureId} opened: ${request.slice(0, REQUEST_SHOWN_CHARS)}`);
    }
    const left = requests.length - lines.length;
    if (left > 0) {
      lines.push(
        `(${left} more left for a later run: ${MAX_OPEN_CLEANUP_FEATURES} of its features are open)`,
      );
    }
    return lines;
  }

  private find(routineId: string): Routine {
    const routine = this.items.find((item) => item.id === routineId);
    if (routine === undefined) {
      throw new InvalidValueError(`no routine ${routineId}: /routine lists them`);
    }
    return routine;
  }

  add(kind: RoutineKind, spec: { when: string; model: string; prompt: string }): Routine {
    const { needsFlow, fixedPrompt, asksForPrompt } = KINDS[kind];
    if (needsFlow && !this.orchestrator.flowsOn) throw new InvalidValueError(CLEANUP_OFF);
    const { when, model, prompt } = spec;
    if ((fixedPrompt !== null && prompt !== "") || (asksForPrompt && prompt === "")) {
      throw new RoutineMisfit(`${kind}: ${prompt === "" ? "needs" : "takes no"} text`);
    }
    const routine = newRoutine({
      id: randomBytes(ID_BYTES).toString("hex"),
      when,
      prompt: fixedPrompt ?? prompt,
      model: model || ROUTINE_MODEL,
      lastRun: isoSeconds(this.now()),
      kind,
    });
    this.items.push(routine);
    this.save();
    return routine;
  }

  async slackTo(routineId: string, url: string | null): Promise<void> {
    const routine = this.find(routineId);
    if (url === null) {
      this.secrets.drop(this.webhookName(routine));
      return;
    }
    const hello = `luxebots: routine ${routine.id} (${this.title(routine)}) posts its reports here.`;
    const webhook = await slack.connect({ send: this.post, url, hello });
    this.secrets.set(this.webhookName(routine), webhook, { verified: true });
  }

  setPaused(routineId: string, paused: boolean): void {
    this.find(routineId).paused = paused;
    this.save();
  }

  runNow(routineId: string): Promise<boolean> {
    return this.run(this.find(routineId));
  }

  remove(routineId: string): void {
    const routine = this.find(routineId);
    this.secrets.drop(this.webhookName(routine));
    this.items.splice(this.items.indexOf(routine), 1);
    this.save();
  }
}
