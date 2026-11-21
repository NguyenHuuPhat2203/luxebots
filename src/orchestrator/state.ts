/**
 * Feature lifecycle as a pure state machine (State pattern, table-driven).
 *
 * `step(feature, event) -> [Action]` mutates the feature and returns side effects to
 * perform. No I/O here, so the whole proposal flow is testable without mocks and a
 * feature can be rebuilt from its event log by replaying `step`.
 */
import { text as checksText, STEPS } from "../checks.ts";
import { pyRound, ValueError } from "../compat.ts";
import {
  asRole,
  BugKind,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  describe,
  disjoint,
  newPlanTask,
  Plan,
  type PlanTask,
  planFromDict,
  Role,
} from "../domain.ts";

/** Agent outputs, event payloads and reports are JSON from outside: any at this edge. */
// biome-ignore lint/suspicious/noExplicitAny: JSON from the model and the event log
export type Json = Record<string, any>;

export const State = {
  NEW: "new",
  SPEC_DRAFTING: "spec_drafting",
  SPEC_REVIEW: "spec_review", // gate 1
  PLANNING: "planning",
  PLAN_REVIEW: "plan_review", // gate 2
  EXECUTING: "executing", // gate 3 per task
  STAGING: "staging",
  QA: "qa",
  SECURITY: "security",
  BUG_REVIEW: "bug_review", // gate 4
  DONE_REVIEW: "done_review", // gate 5
  DEPLOYING: "deploying",
  DEPLOYED: "deployed",
  HALTED: "halted",
} as const;
export type State = (typeof State)[keyof typeof State];

export const Gate = {
  SPEC: "spec",
  PLAN: "plan",
  CHANGE: "change",
  BUGS: "bugs",
  DONE: "done",
} as const;
export type Gate = (typeof Gate)[keyof typeof Gate];

export const EventKind = {
  REQUESTED: "requested", // {request, bypass}
  AGENT_FINISHED: "agent_finished", // {role, task_id?, output, cost_usd}
  AGENT_FAILED: "agent_failed", // {role, task_id?, reason}
  APPROVED: "approved", // {gate, task_id?}
  REJECTED: "rejected", // {gate, task_id?, reason}
  STAGING_READY: "staging_ready",
  DEPLOYED: "deployed",
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

/** Python's `Enum(x)` for a value that may be no member. */
function member<T extends string>(kind: string, values: Record<string, T>, x: unknown): T {
  const found = Object.values(values).find((v) => v === x);
  if (found === undefined) {
    const shown = typeof x === "string" ? `'${x}'` : String(x);
    throw new ValueError(`${shown} is not a valid ${kind}`);
  }
  return found;
}

export const asGate = (x: unknown): Gate => member("Gate", Gate, x);
export const asEventKind = (x: unknown): EventKind => member("EventKind", EventKind, x);

export interface Event {
  readonly feature_id: string;
  readonly kind: EventKind;
  readonly payload: Json;
}

export function newEvent(feature_id: string, kind: EventKind, payload: Json = {}): Event {
  return { feature_id, kind, payload };
}

// --- Actions (what the service must do next) ---------------------------------

export class RunAgent {
  readonly role: Role;
  readonly instruction: string;
  readonly task_id: string | null;
  /** first put the task's files back as they were before it (Reject) */
  readonly undo: boolean;
  constructor(role: Role, instruction: string, task_id: string | null = null, undo = false) {
    this.role = role;
    this.instruction = instruction;
    this.task_id = task_id;
    this.undo = undo;
  }
}

export class AskHuman {
  readonly gate: Gate;
  readonly text: string;
  readonly task_id: string | null;
  /** editable object (spec/plan); approve may return it changed */
  readonly data: Json | null;
  constructor(gate: Gate, text: string, task_id: string | null = null, data: Json | null = null) {
    this.gate = gate;
    this.text = text;
    this.task_id = task_id;
    this.data = data;
  }
}

export class BringUpStaging {}

export class Deploy {}

export class Notify {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export type Action = RunAgent | AskHuman | BringUpStaging | Deploy | Notify;

export interface Limits {
  readonly max_fix_rounds: number;
  readonly max_cost_usd: number;
  /** provider errors before HALTED */
  readonly retry_backoff_s: readonly number[];
  /**
   * A review finding blocks (fix round) at priority <= this (P0 release blocker, P1 must
   * fix) and confidence >= this; the rest are notes for the done gate.
   */
  readonly block_priority: number;
  readonly block_confidence: number;
  /** Failed checks send a task back to its coder this many times before a human is asked. */
  readonly max_check_rounds: number;
}

export function newLimits(init: Partial<Limits> = {}): Limits {
  return {
    max_fix_rounds: 3,
    max_cost_usd: 50.0,
    retry_backoff_s: [5.0, 20.0, 60.0],
    block_priority: 1,
    block_confidence: 0.8,
    max_check_rounds: 2,
    ...init,
  };
}

export const DEFAULT_LIMITS = newLimits();

export interface FeatureInit {
  request?: string;
  bypass?: boolean;
  model?: string;
  effort?: string;
  state?: State;
  spec?: Json | null;
  plan?: Plan | null;
  done_tasks?: Set<string>;
  dispatched?: Set<string>;
  changes?: Map<string, Json>;
  shipped?: Map<string, Json>;
  reports?: [string, Json][];
  findings?: Json[];
  findings_by?: string;
  fix_round?: number;
  cost_usd?: number;
  halted?: string;
  planned?: Plan | null;
  touched?: Map<string, string[]>;
  check_rounds?: Map<string, number>;
  check_failed?: string[];
  decisions?: Json[];
  flow?: string;
  steps?: ReadonlySet<string>;
  gates?: ReadonlySet<Gate>;
  runs?: Json[];
}

export class Feature {
  id: string;
  request: string;
  bypass: boolean;
  model: string;
  effort: string;
  state: State;
  spec: Json | null;
  plan: Plan | null;
  done_tasks: Set<string>;
  dispatched: Set<string>;
  /** this round's tasks */
  changes: Map<string, Json>;
  /** every approved change */
  shipped: Map<string, Json>;
  /** (reviewer, report) */
  reports: [string, Json][];
  /** the blocking ones a fix round works on */
  findings: Json[];
  /** the reviewer that filed them */
  findings_by: string;
  fix_round: number;
  cost_usd: number;
  /** why it stopped, when it did */
  halted: string;
  /** the plan as approved, before any fix round replaced it */
  planned: Plan | null;
  /** task -> files, every run */
  touched: Map<string, string[]>;
  /** task -> times sent back */
  check_rounds: Map<string, number>;
  /** names of checks that failed */
  check_failed: string[];
  /**
   * Every answer at a gate, in order: {gate, task_id, approved, reason, by}; `by` is
   * human, or what let the gate pass on its own: checks, flow.
   */
  decisions: Json[];
  /** The repo's flow the feature was started with ("" = the built-in one). */
  flow: string;
  /** the steps it runs */
  steps: ReadonlySet<string>;
  /** the gates a human signs at */
  gates: ReadonlySet<Gate>;
  /**
   * Every finished agent run, in order: {role, task_id, start, at (epoch s), resumed (its
   * session existed), usage (`BrainResult.usage`), model, tools, changed (what differed
   * from the role's last run on a resumed session)}. Older logs have none.
   */
  runs: Json[];

  constructor(id: string, init: FeatureInit = {}) {
    this.id = id;
    this.request = init.request ?? "";
    this.bypass = init.bypass ?? false;
    this.model = init.model ?? DEFAULT_MODEL;
    this.effort = init.effort ?? DEFAULT_EFFORT;
    this.state = init.state ?? State.NEW;
    this.spec = init.spec ?? null;
    this.plan = init.plan ?? null;
    this.done_tasks = init.done_tasks ?? new Set();
    this.dispatched = init.dispatched ?? new Set();
    this.changes = init.changes ?? new Map();
    this.shipped = init.shipped ?? new Map();
    this.reports = init.reports ?? [];
    this.findings = init.findings ?? [];
    this.findings_by = init.findings_by ?? "";
    this.fix_round = init.fix_round ?? 0;
    this.cost_usd = init.cost_usd ?? 0.0;
    this.halted = init.halted ?? "";
    this.planned = init.planned ?? null;
    this.touched = init.touched ?? new Map();
    this.check_rounds = init.check_rounds ?? new Map();
    this.check_failed = init.check_failed ?? [];
    this.decisions = init.decisions ?? [];
    this.flow = init.flow ?? "";
    this.steps = init.steps ?? new Set(STEPS);
    this.gates = init.gates ?? new Set(Object.values(Gate));
    this.runs = init.runs ?? [];
  }

  static replay(feature_id: string, events: Event[], limits: Limits = DEFAULT_LIMITS): Feature {
    const f = new Feature(feature_id);
    for (const e of events) step(f, e, limits);
    return f;
  }
}

const GATE_AT: Partial<Record<State, Gate>> = {
  [State.SPEC_REVIEW]: Gate.SPEC,
  [State.PLAN_REVIEW]: Gate.PLAN,
  [State.EXECUTING]: Gate.CHANGE,
  [State.BUG_REVIEW]: Gate.BUGS,
  [State.DONE_REVIEW]: Gate.DONE,
};

/**
 * Every (gate, task) a feature waits on a human for; at the change gate one per
 * finished task, oldest first.
 */
export function waitingGates(f: Feature): [Gate, string | null][] {
  const gate = GATE_AT[f.state];
  if (gate === Gate.CHANGE) {
    return [...f.changes.keys()].filter((t) => !f.done_tasks.has(t)).map((t) => [gate, t]);
  }
  return gate ? [[gate, null]] : [];
}

export function waitingGate(f: Feature): [Gate, string | null] | null {
  return waitingGates(f)[0] ?? null;
}

type Handler = (f: Feature, e: Event, limits: Limits) => Action[];

/** Python truthiness of a JSON value. */
function truthy(x: unknown): boolean {
  if (x === null || x === undefined || x === "" || x === 0 || x === false) return false;
  if (Array.isArray(x)) return x.length > 0;
  if (x instanceof Map || x instanceof Set) return x.size > 0;
  if (typeof x === "object") return Object.keys(x).length > 0;
  return true;
}

/** Python `float` text: `50.0`, not `50`. */
function pyFloat(x: number): string {
  return Number.isInteger(x) ? x.toFixed(1) : String(x);
}

/** `f"{x:.{n}f}"`: rounds a tie to even, as Python does. */
function fixed(x: number, n: number): string {
  return pyRound(x, n).toFixed(n);
}

export function step(f: Feature, e: Event, limits: Limits = DEFAULT_LIMITS): Action[] {
  if (e.kind === EventKind.AGENT_FAILED) {
    return halt(f, `${e.payload.role} failed: ${e.payload.reason}`);
  }
  if (e.kind === EventKind.AGENT_FINISHED) {
    f.cost_usd += e.payload.cost_usd ?? 0.0;
    const run = e.payload.run;
    if (truthy(run)) {
      f.runs.push({ role: String(e.payload.role), task_id: e.payload.task_id ?? null, ...run });
    }
    if (f.cost_usd > limits.max_cost_usd) {
      return halt(f, `cost ${fixed(f.cost_usd, 2)} USD over limit ${pyFloat(limits.max_cost_usd)}`);
    }
  }
  const handler = HANDLERS.get(`${f.state}|${e.kind}`);
  if (handler === undefined) return [new Notify(`ignored ${e.kind} in state ${f.state}`)];
  if (e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) {
    f.decisions.push({
      gate: String(GATE_AT[f.state]),
      task_id: e.payload.task_id ?? null,
      approved: e.kind === EventKind.APPROVED,
      reason: e.payload.reason || "",
      by: "human",
    });
  }
  return handler(f, e, limits);
}

/**
 * The work a feature's log shows as started and never answered (an agent run, staging,
 * a deploy): what a process that stopped mid-run has to start again. A feature waiting
 * at a gate, halted or deployed has none.
 */
export function inFlight(
  feature_id: string,
  events: Event[],
  limits: Limits = DEFAULT_LIMITS,
): Action[] {
  const f = new Feature(feature_id);
  const open = new Map<string, Action>();
  const agentKey = (role: string, task_id: unknown) => JSON.stringify([role, task_id ?? null]);
  for (const e of events) {
    if (e.kind === EventKind.AGENT_FINISHED || e.kind === EventKind.AGENT_FAILED) {
      open.delete(agentKey(String(e.payload.role), e.payload.task_id));
    } else {
      open.delete(e.kind);
    }
    for (const a of step(f, e, limits)) {
      if (a instanceof RunAgent) open.set(agentKey(String(a.role), a.task_id), a);
      else if (a instanceof BringUpStaging) open.set(EventKind.STAGING_READY, a);
      else if (a instanceof Deploy) open.set(EventKind.DEPLOYED, a);
    }
  }
  return f.state === State.HALTED || f.state === State.DEPLOYED ? [] : [...open.values()];
}

/** A human signs at this gate: the flow keeps it, and `bypass` drops spec and plan. */
function asks(f: Feature, gate: Gate): boolean {
  return f.gates.has(gate) && !(f.bypass && (gate === Gate.SPEC || gate === Gate.PLAN));
}

/** A gate that passed without a human: on green checks, or because the flow keeps none. */
function own(f: Feature, gate: Gate, task_id: string | null, reason: string, by: string): void {
  f.decisions.push({ gate: String(gate), task_id, approved: true, reason, by });
}

function halt(f: Feature, reason: string): Action[] {
  f.state = State.HALTED;
  f.halted = reason;
  return [new Notify(`HALTED: ${reason}`)];
}

/**
 * `json.dumps(obj, ensure_ascii=False, indent=indent)`: Python's separators, Maps as
 * objects in insertion order (a plain object would put numeric-looking keys first).
 * No `indent`: one line, `", "` and `": "` as Python writes it.
 */
export function pyDumps(obj: unknown, indent?: number): string {
  const nl = (depth: number) => (indent === undefined ? "" : `\n${" ".repeat(indent * depth)}`);
  const itemSep = indent === undefined ? ", " : ",";
  const walk = (x: unknown, depth: number): string => {
    if (x === null || typeof x !== "object") return JSON.stringify(x) ?? "null";
    if (Array.isArray(x)) {
      if (x.length === 0) return "[]";
      const items = x.map((v) => `${nl(depth + 1)}${walk(v, depth + 1)}`);
      return `[${items.join(itemSep)}${nl(depth)}]`;
    }
    const entries = x instanceof Map ? [...x] : Object.entries(x);
    const items = entries
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${nl(depth + 1)}${JSON.stringify(String(k))}: ${walk(v, depth + 1)}`);
    return items.length === 0 ? "{}" : `{${items.join(itemSep)}${nl(depth)}}`;
  };
  return walk(obj, 0);
}

const dump = (obj: unknown): string => pyDumps(obj, 2);

/** Python `str.splitlines()`. */
function splitlines(s: string): string[] {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the separators str.splitlines() knows
  const lines = s.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * The spec gate slip: stories, criteria with who can check each, and the open
 * questions with the answer the spec assumes (*).
 */
function specText(spec: Json): string {
  const lines: string[] = [
    spec.title,
    ...spec.user_stories.map((s: string) => `- ${s}`),
    "",
    "Acceptance criteria:",
  ];
  lines.push(...spec.acceptance_criteria.map((c: Json) => `- [${c.verify}] ${c.text}`));
  if (truthy(spec.questions)) {
    lines.push("", "Questions (approving keeps the answers marked *):");
    spec.questions.forEach((q: Json, i: number) => {
      lines.push(`${i + 1}. ${q.question}`);
      q.options.forEach((o: string, j: number) => {
        lines.push(`   ${j === q.recommended ? "*" : "-"} ${o}`);
      });
    });
  }
  return lines.join("\n");
}

function blocks(x: Json, limits: Limits): boolean {
  return x.priority <= limits.block_priority && x.confidence >= limits.block_confidence;
}

/** Two finding lists name the same problems (titles, case and spacing aside). */
function same(a: Json[], b: Json[]): boolean {
  const key = (xs: Json[]) =>
    new Set(
      xs.map((x) =>
        x.title
          .toLowerCase()
          .replaceAll("ß", "ss") // casefold
          .split(/\s+/)
          .filter(Boolean)
          .join(" "),
      ),
    );
  const ka = key(a);
  const kb = key(b);
  return ka.size === kb.size && [...ka].every((k) => kb.has(k));
}

/** `- [P1 · 90%] title (owner · path:line)`, then the body indented. */
function findingsText(found: Json[]): string {
  return found
    .map(
      (x) =>
        `- [P${x.priority} · ${pyRound(x.confidence * 100)}%] ${x.title}` +
        ` (${x.owner} · ${x.location})` +
        splitlines(x.body)
          .map((ln) => `\n  ${ln}`)
          .join(""),
    )
    .join("\n");
}

/** QA's last report ({} before its first): what it saw in the app is as old as that. */
function qa(f: Feature): Json {
  for (let i = f.reports.length - 1; i >= 0; i--) {
    if (f.reports[i][0] === Role.QUALITY_ASSURANCE) return f.reports[i][1];
  }
  return {};
}

/**
 * The acceptance criteria QA saw hold in the running app in its last review -> the
 * screenshot showing each (the service keeps only screenshots that exist).
 */
export function seenRunning(f: Feature): Map<string, string> {
  const criteria: Json[] = f.spec?.acceptance_criteria ?? [];
  const out = new Map<string, string>();
  for (const v of qa(f).verified ?? []) {
    if (0 < v.criterion && v.criterion <= criteria.length) {
      out.set(criteria[v.criterion - 1].text, v.shot);
    }
  }
  return out;
}

/**
 * The done gate's pictures: every screenshot of QA's last review, with the criterion
 * it shows when it is the proof of one.
 */
function shotsOf(f: Feature): Json | null {
  const proves = new Map([...seenRunning(f)].map(([text, shot]) => [shot, text]));
  const shots = ((qa(f).shots ?? []) as string[]).map((n) => ({
    name: n,
    note: proves.get(n) ?? "",
  }));
  return shots.length > 0 ? { feature: f.id, shots } : null;
}

/**
 * What the reviews left, a paragraph each: findings still open (no progress, or rounds
 * used up), notes below the blocking bar, and what only a run or a person can check
 * (less what QA saw hold in the running app).
 */
export function leftOpen(f: Feature, limits: Limits = DEFAULT_LIMITS): string[] {
  const latest = new Map(f.reports); // reviewer -> its last report
  const still = [...latest.values()].flatMap((r) =>
    r.findings.filter((x: Json) => blocks(x, limits)),
  );
  const notes = new Map<string, Json>();
  for (const [, r] of f.reports) {
    for (const x of r.findings) if (!blocks(x, limits)) notes.set(x.title, x);
  }
  const criteria: unknown[] = f.spec?.acceptance_criteria ?? [];
  const seen = seenRunning(f);
  const check = new Set<string>([
    ...criteria
      .filter(
        (c): c is Json =>
          typeof c === "object" && c !== null && !Array.isArray(c) && (c as Json).verify !== "read",
      )
      .filter((c) => !seen.has(c.text))
      .map((c) => c.text as string),
    ...f.reports.flatMap(([, r]) => r.unverified as string[]),
  ]);
  const parts: string[] = [];
  if (still.length > 0) parts.push(`Not fixed:\n${findingsText(still)}`);
  if (notes.size > 0) {
    parts.push(`Notes (below the bar, they do not block):\n${findingsText([...notes.values()])}`);
  }
  if (check.size > 0) {
    parts.push(
      `Check these yourself, reading cannot settle them:\n${[...check].map((c) => `- ${c}`).join("\n")}`,
    );
  }
  return parts;
}

/** Deploy? plus what QA saw in the running app and what the reviews left. */
function doneText(f: Feature, limits: Limits): string {
  const parts = leftOpen(f, limits);
  const notFixed = parts.length > 0 && parts[0].startsWith("Not fixed:");
  const ran = (
    [
      ["qa", "QA"],
      ["security", "security"],
    ] as const
  )
    .filter(([s]) => f.steps.has(s))
    .map(([, name]) => name);
  const head = notFixed
    ? "Findings below were not fixed. Deploy anyway?"
    : ran.length > 0
      ? `${ran.join(" and ")} passed. Deploy to prod?`
      : `The ${f.flow} flow has no review. Deploy to prod?`;
  const seen = seenRunning(f);
  if (seen.size > 0) {
    const lines = [...seen].map(([text, shot]) => `- ${text} (${shot})`).join("\n");
    parts.unshift(`Seen holding in the running app (screenshot):\n${lines}`);
  }
  return [head, ...parts].join("\n\n");
}

function askDone(f: Feature, limits: Limits): Action[] {
  f.state = State.DONE_REVIEW;
  return [new AskHuman(Gate.DONE, doneText(f, limits), null, shotsOf(f))];
}

// --- Handlers ----------------------------------------------------------------

function onRequested(f: Feature, e: Event): Action[] {
  f.request = e.payload.request;
  f.bypass = Boolean(e.payload.bypass ?? false);
  f.model = e.payload.model || DEFAULT_MODEL;
  f.effort = e.payload.effort || DEFAULT_EFFORT;
  const flow = e.payload.flow; // the repo's flow, as it read when the feature started
  if (truthy(flow)) {
    f.flow = flow.name;
    f.steps = new Set<string>(flow.steps);
    f.gates = new Set((flow.gates as unknown[]).map(asGate));
  }
  if (!f.steps.has("spec")) {
    return startPlanning(f, `Plan this request (this flow writes no spec):\n${f.request}`);
  }
  f.state = State.SPEC_DRAFTING;
  return [new RunAgent(Role.BUSINESS_ANALYST, f.request)];
}

function onSpecDone(f: Feature, e: Event): Action[] {
  f.spec = e.payload.output;
  if (!asks(f, Gate.SPEC)) return startPlanning(f, `Plan the approved spec:\n${dump(f.spec)}`);
  f.state = State.SPEC_REVIEW;
  return [new AskHuman(Gate.SPEC, specText(f.spec as Json), null, f.spec)];
}

function onSpecApproved(f: Feature, e: Event): Action[] {
  const out = e.payload.output;
  if (truthy(out)) f.spec = out; // human edited the spec before approving
  return startPlanning(f, `Plan the approved spec:\n${dump(f.spec)}`);
}

function onSpecRejected(f: Feature, e: Event): Action[] {
  f.state = State.SPEC_DRAFTING;
  return [
    new RunAgent(Role.BUSINESS_ANALYST, `Revise the spec. Reviewer feedback: ${e.payload.reason}`),
  ];
}

function startPlanning(f: Feature, instruction: string): Action[] {
  f.state = State.PLANNING;
  return [new RunAgent(Role.TECH_LEAD, instruction)];
}

function onPlanDone(f: Feature, e: Event): Action[] {
  f.plan = planFromDict(e.payload.output);
  if (!asks(f, Gate.PLAN)) return startExecuting(f);
  f.state = State.PLAN_REVIEW;
  return [new AskHuman(Gate.PLAN, describe(e.payload.output), null, e.payload.output)];
}

function onPlanApproved(f: Feature, e: Event): Action[] {
  const out = e.payload.output;
  if (truthy(out)) f.plan = planFromDict(out); // human edited the plan before approving
  return startExecuting(f);
}

function onPlanRejected(f: Feature, e: Event): Action[] {
  return startPlanning(f, `Revise the plan. Reviewer feedback: ${e.payload.reason}`);
}

function startExecuting(f: Feature): Action[] {
  if (f.plan === null) throw new Error("AssertionError");
  f.state = State.EXECUTING;
  if (!f.fix_round) f.planned = f.plan;
  f.done_tasks = new Set();
  f.dispatched = new Set();
  f.changes = new Map();
  return dispatchReady(f);
}

/**
 * Start ready tasks one at a time, or together when their files are disjoint and their
 * roles differ: parallel writers make conflicting choices, and a role has one session per
 * feature (two of its tasks at once would both resume it).
 */
function dispatchReady(f: Feature): Action[] {
  if (f.plan === null) throw new Error("AssertionError");
  const busy = f.plan.tasks.filter((t) => f.dispatched.has(t.id) && !f.done_tasks.has(t.id));
  const start: PlanTask[] = [];
  for (const t of f.plan.ready(f.done_tasks)) {
    if (!f.dispatched.has(t.id) && busy.every((b) => t.role !== b.role && disjoint(t, b))) {
      busy.push(t);
      start.push(t);
    }
  }
  for (const t of start) f.dispatched.add(t.id);
  return start.map((t) => new RunAgent(t.role, t.instruction, t.id));
}

/**
 * The change gate slip: what the coder reports, what the repo's checks said, then what
 * to look at first (`would`: why the gate would have passed on its own) and what is worth
 * knowing.
 */
function changeText(out: Json, would = ""): string {
  const rest = Object.fromEntries(
    Object.entries(out).filter(([k]) => !["checks", "held", "hints"].includes(k)),
  );
  let body = describe(rest);
  if (truthy(out.checks)) body += `\n\nChecks:\n${checksText(out.checks)}`;
  if (truthy(out.held)) {
    const head = would ? `Look at these first (it would have passed on its own: ${would})` : "";
    body += `\n\n${head || "Look at these first"}:\n${out.held.map((h: string) => `- ${h}`).join("\n")}`;
  }
  if (truthy(out.hints)) {
    body += `\n\nAlso:\n${out.hints.map((h: string) => `- ${h}`).join("\n")}`;
  }
  return body;
}

/**
 * A coder's change, with the results of the repo's checks when it declares any. Failed
 * checks send the task back to its coder (`max_check_rounds` times) before a human is
 * asked. The gate passes on its own when the checks all pass and the repo opted in
 * (`auto`), or when the feature's flow keeps no change gate and no check failed or could
 * not run; unless something in it is held for a human (`held`: the repo's `[change_gate]`,
 * a test edited, a check silenced). Otherwise the human decides, with all that on the slip.
 */
function onChangeDone(f: Feature, e: Event, limits: Limits): Action[] {
  if (f.plan === null) throw new Error("AssertionError");
  const task_id: string = e.payload.task_id;
  const out: Json = { ...e.payload.output };
  // Every run of the task counts: a rework's own writes are not the whole change.
  f.touched.set(task_id, [...new Set([...(f.touched.get(task_id) ?? []), ...(out.files ?? [])])]);
  out.files = f.touched.get(task_id);
  const results: Json[] = out.checks || [];
  const failed = results.filter((c) => c.ok === false);
  f.check_failed.push(...failed.map((c) => c.name));
  if (failed.length > 0 && (f.check_rounds.get(task_id) ?? 0) < limits.max_check_rounds) {
    f.check_rounds.set(task_id, (f.check_rounds.get(task_id) ?? 0) + 1);
    const task = f.plan.tasks.find((t) => t.id === task_id);
    if (task === undefined) throw new Error("StopIteration");
    return [
      new RunAgent(
        task.role,
        "The repo's checks failed on your change. Fix the code so they pass; do not" +
          ` weaken, skip or delete a check.\n${checksText(failed as never)}`,
        task_id,
      ),
    ];
  }
  f.changes.set(task_id, out);
  const names = results.map((c) => c.name).join(", ");
  let why = "";
  let by = "";
  if (out.status !== "changed" || !results.every((c) => c.ok === true)) {
    // nothing changed, a red check or one that could not run: a person looks
  } else if (results.length > 0 && truthy(e.payload.auto)) {
    why = `checks passed: ${names}`;
    by = "checks";
  } else if (!f.gates.has(Gate.CHANGE)) {
    why = `the ${f.flow} flow keeps no change gate`;
    by = "flow";
  }
  if (!by || truthy(out.held)) {
    return [new AskHuman(Gate.CHANGE, changeText(out, why), task_id)];
  }
  own(f, Gate.CHANGE, task_id, why, by);
  const said = by === "checks" ? `checks passed (${names})` : why;
  const note = `change (task ${task_id}): ${said}; the gate passed on its own`;
  return [new Notify(note), ...changeApproved(f, task_id, limits)];
}

function onChangeApproved(f: Feature, e: Event, limits: Limits): Action[] {
  return changeApproved(f, e.payload.task_id, limits);
}

/** Every task in: staging for the reviewers the flow has, or straight to the done gate. */
function changeApproved(f: Feature, task_id: string, limits: Limits): Action[] {
  if (f.plan === null) throw new Error("AssertionError");
  f.done_tasks.add(task_id);
  f.shipped.set(task_id, f.changes.get(task_id) as Json);
  if (f.done_tasks.size < f.plan.tasks.length) return dispatchReady(f);
  if (!(f.steps.has("qa") || f.steps.has("security"))) return askDone(f, limits);
  f.state = State.STAGING;
  return [new BringUpStaging()];
}

/**
 * Back to its coder, its files first put back as they were before the task. Until
 * the rework is in, the task waits at no gate (an approve typed meanwhile must not pass
 * the change that was just sent back).
 */
function onChangeRejected(f: Feature, e: Event): Action[] {
  if (f.plan === null) throw new Error("AssertionError");
  const task_id: string = e.payload.task_id;
  const task = f.plan.tasks.find((t) => t.id === task_id);
  if (task === undefined) throw new Error("StopIteration");
  f.changes.delete(task_id);
  f.check_rounds.delete(task_id);
  return [new RunAgent(task.role, `Rework. Lead feedback: ${e.payload.reason}`, task_id, true)];
}

function onStagingReady(f: Feature): Action[] {
  return review(f, f.steps.has("qa") ? Role.QUALITY_ASSURANCE : Role.DEVOPS_ENGINEER);
}

/**
 * Run a reviewer. After a fix round the one that filed the findings checks only those
 * and the fix; a reviewer new to the feature sees every approved change.
 */
function review(f: Feature, role: Role): Action[] {
  f.state = role === Role.QUALITY_ASSURANCE ? State.QA : State.SECURITY;
  const criteria = dump(f.spec?.acceptance_criteria ?? []);
  let text: string;
  if (f.fix_round && f.findings_by === role) {
    text =
      `Re-review after fix round ${f.fix_round}. Check only these findings from your last` +
      ` review:\n${dump(f.findings)}\nand the fix:\n${dump(f.changes)}\nReport a listed` +
      " finding again only if it is still there, a new one only if the fix introduced it.";
  } else if (f.fix_round && role === Role.QUALITY_ASSURANCE) {
    text =
      "This fix answers security findings. Check it breaks none of the acceptance" +
      ` criteria:\n${criteria}\nThe fix:\n${dump(f.changes)}`;
  } else if (role === Role.QUALITY_ASSURANCE) {
    text =
      `Review the change against the acceptance criteria:\n${criteria}\n` +
      `The change, by task:\n${dump(f.shipped)}`;
  } else {
    text = `Security-review the change, by task:\n${dump(f.shipped)}`;
  }
  return [new RunAgent(role, text)];
}

/**
 * Blocking findings go to the bugs gate for a fix round, unless the last round changed
 * none of them or the rounds are used up: then the flow moves on and the done gate lists
 * them, a person decides instead of a halt.
 */
function onReviewDone(f: Feature, e: Event, limits: Limits): Action[] {
  const role = asRole(e.payload.role);
  const report: Json = e.payload.output;
  f.reports.push([String(role), report]);
  const blocking: Json[] = report.findings.filter((x: Json) => blocks(x, limits));
  let note = "";
  if (blocking.length > 0 && f.fix_round && f.findings_by === role && same(blocking, f.findings)) {
    note = `${role}: the last fix round changed none of its findings`;
  } else if (blocking.length > 0 && f.fix_round >= limits.max_fix_rounds) {
    note = `${role}: all ${limits.max_fix_rounds} fix rounds used`;
  } else if (blocking.length > 0) {
    f.findings = blocking;
    f.findings_by = String(role);
    if (!f.gates.has(Gate.BUGS)) {
      const why = `the ${f.flow} flow keeps no bugs gate`;
      own(f, Gate.BUGS, null, why, "flow");
      const said = `bugs: ${why}; fixing ${blocking.length} finding(s)`;
      return [new Notify(said), ...onBugsConfirmed(f)];
    }
    f.state = State.BUG_REVIEW;
    const head = report.summary ? `${report.summary}\n\n` : "";
    const shots = role === Role.QUALITY_ASSURANCE ? shotsOf(f) : null; // of this very review
    return [new AskHuman(Gate.BUGS, head + findingsText(blocking), null, shots)];
  }
  const out: Action[] = note ? [new Notify(`${note}; moving on, the done gate lists them`)] : [];
  if (role === Role.QUALITY_ASSURANCE && f.steps.has("security")) {
    return [...out, ...review(f, Role.DEVOPS_ENGINEER)];
  }
  return [...out, ...askDone(f, limits)];
}

function onBugsConfirmed(f: Feature): Action[] {
  f.fix_round += 1;
  if (f.findings.some((x) => x.kind === BugKind.INTEGRATION)) {
    return startPlanning(
      f,
      `Plan a joint fix for these integration findings:\n${dump(f.findings)}`,
    );
  }
  const byOwner = new Map<string, Json[]>();
  for (const x of f.findings) {
    const xs = byOwner.get(x.owner) ?? [];
    xs.push(x);
    byOwner.set(x.owner, xs);
  }
  f.plan = new Plan(
    [...byOwner].map(([owner, xs]) =>
      newPlanTask({
        id: `fix${f.fix_round}-${owner}`,
        role: asRole(owner),
        instruction: `Fix these review findings:\n${dump(xs)}`,
      }),
    ),
  );
  return startExecuting(f);
}

/** The human disagrees: the reviewer that filed the findings looks again with why. */
function onBugsRejected(f: Feature, e: Event): Action[] {
  const role = asRole(f.findings_by);
  f.state = role === Role.QUALITY_ASSURANCE ? State.QA : State.SECURITY;
  return [
    new RunAgent(
      role,
      `Review again. The human disagrees with these findings: ${e.payload.reason}\n${dump(f.findings)}`,
    ),
  ];
}

function onDoneApproved(f: Feature): Action[] {
  f.state = State.DEPLOYING;
  return [new Deploy()];
}

function onDeployed(f: Feature): Action[] {
  f.state = State.DEPLOYED;
  return [new Notify(`${f.id} deployed to prod`)];
}

function onDoneRejected(f: Feature, e: Event): Action[] {
  return halt(f, `deploy declined: ${e.payload.reason || "no reason given"}`);
}

const HANDLERS = new Map<string, Handler>([
  [`${State.NEW}|${EventKind.REQUESTED}`, onRequested],
  [`${State.SPEC_DRAFTING}|${EventKind.AGENT_FINISHED}`, onSpecDone],
  [`${State.SPEC_REVIEW}|${EventKind.APPROVED}`, onSpecApproved],
  [`${State.SPEC_REVIEW}|${EventKind.REJECTED}`, onSpecRejected],
  [`${State.PLANNING}|${EventKind.AGENT_FINISHED}`, onPlanDone],
  [`${State.PLAN_REVIEW}|${EventKind.APPROVED}`, onPlanApproved],
  [`${State.PLAN_REVIEW}|${EventKind.REJECTED}`, onPlanRejected],
  [`${State.EXECUTING}|${EventKind.AGENT_FINISHED}`, onChangeDone],
  [`${State.EXECUTING}|${EventKind.APPROVED}`, onChangeApproved],
  [`${State.EXECUTING}|${EventKind.REJECTED}`, onChangeRejected],
  [`${State.STAGING}|${EventKind.STAGING_READY}`, onStagingReady],
  [`${State.QA}|${EventKind.AGENT_FINISHED}`, onReviewDone],
  [`${State.SECURITY}|${EventKind.AGENT_FINISHED}`, onReviewDone],
  [`${State.BUG_REVIEW}|${EventKind.APPROVED}`, onBugsConfirmed],
  [`${State.BUG_REVIEW}|${EventKind.REJECTED}`, onBugsRejected],
  [`${State.DONE_REVIEW}|${EventKind.APPROVED}`, onDoneApproved],
  [`${State.DONE_REVIEW}|${EventKind.REJECTED}`, onDoneRejected],
  [`${State.DEPLOYING}|${EventKind.DEPLOYED}`, onDeployed],
]);
