/**
 * Feature lifecycle as a pure state machine (State pattern, table-driven).
 *
 * `step(feature, event) -> [Action]` mutates the feature and returns side effects to
 * perform. No I/O here, so the whole proposal flow is testable without mocks and a
 * feature can be rebuilt from its event log by replaying `step`.
 */

import {
  asEffort,
  BugKind,
  type Changeset,
  type Criterion,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  describe,
  disjoint,
  type Effort,
  type Finding,
  member,
  newPlanTask,
  Plan,
  type PlanTask,
  planFromDict,
  type Question,
  type Report,
  Role,
  type Spec,
  type Usage,
  Verify,
} from "../core/domain.ts";
import { type CheckResult, text as checksText, GATES, STEPS, selfPass } from "../core/flow.ts";
import type { FeaturePR, GitProvider, TaskSummary } from "../core/wire.ts";
import { prLabel, prRef } from "../integrations/git_host.ts";
import { errorText, fixed, type Json, ValueError } from "../std/compat.ts";
import {
  blocks,
  changeText,
  doneText,
  dump,
  findingsText,
  leftBy,
  reviewText,
  shotsOf,
  specText,
} from "./slips.ts";

export const State = {
  NEW: "new",
  SPEC_DRAFTING: "spec_drafting",
  SPEC_GATE: "spec_gate", // gate 1
  PLANNING: "planning",
  PLAN_GATE: "plan_gate", // gate 2
  EXECUTING: "executing", // gate 3 per task
  STAGING: "staging",
  QA: "qa",
  SECURITY: "security",
  BUGS_GATE: "bugs_gate", // gate 4
  DONE_GATE: "done_gate", // gate 5
  /** after the done gate, for a feature with a branch of its own: pushing it, opening its request to merge */
  SHIPPING: "shipping",
  /** the push or the request failed for good: a human fixes the cause, then `/retry` */
  SHIP_FAILED: "ship_failed",
  /** the request is open on the git host: a human merges it there */
  WAITING_MERGE: "waiting_merge",
  DEPLOYING: "deploying",
  DEPLOYED: "deployed",
  /** something went wrong: an agent failed, the cost limit (a human may `/retry` both), a log that cannot be replayed */
  HALTED: "halted",
  /** a human said no at the done gate, cancelled it, or closed its request: an end, not a failure */
  DECLINED: "declined",
} as const;
export type State = (typeof State)[keyof typeof State];

export type Gate = (typeof GATES)[number];
export const Gate = {
  SPEC: "spec",
  PLAN: "plan",
  CHANGE: "change",
  BUGS: "bugs",
  DONE: "done",
} as const satisfies { [K in Gate as Uppercase<K>]: K }; // every gate of `GATES`, and no other

/** Who answered at a gate: a human, or what let it pass on its own (checks, the flow). */
export const By = { HUMAN: "human", CHECKS: "checks", FLOW: "flow" } as const;
export type By = (typeof By)[keyof typeof By];

export const EventKind = {
  REQUESTED: "requested", // {request, bypass}
  AGENT_FINISHED: "agent_finished", // {role, task_id?, output, cost_usd}
  AGENT_FAILED: "agent_failed", // {role, task_id?, reason, cost_usd?}
  RETRY: "retry", // {reason?, budget?}: a human starts a halted feature's failed work again
  CANCELLED: "cancelled", // {reason?}: a human ends the feature where it is
  URGENT: "urgent", // {on}: a human puts its agents ahead of the other features', or back in turn
  APPROVED: "approved", // {gate, task_id?}
  REJECTED: "rejected", // {gate, task_id?, reason, redo?}
  STAGING_READY: "staging_ready",
  PR_OPENED: "pr_opened",
  PR_MERGED: "pr_merged",
  PR_CLOSED: "pr_closed",
  PR_FAILED: "pr_failed",
  PR_RETRY: "pr_retry",
  PR_FEEDBACK: "pr_feedback", // {author, text, url}: a review of the feature's open request, or what a human or its CI asks to fix
  PR_HEALTH: "pr_health", // {head, checks, conflict, failed}: its CI ended, or its base came to conflict with it (or no longer does)
  DEPLOYED: "deployed",
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

export const asGate = (x: unknown): Gate => member("Gate", Gate, x);
export const asEventKind = (x: unknown): EventKind => member("EventKind", EventKind, x);

export interface Event {
  readonly feature_id: string;
  readonly kind: EventKind;
  /** What the log holds: each handler reads it as the shape its kind carries, once. */
  readonly payload: Json;
}

/** The payload of each kind (aliases, not interfaces: a payload is a `Json`). */
export type Payloads = {
  requested: Requested;
  agent_finished: Finished;
  agent_failed: Failed;
  /** `reason`: what the human tells the agents that start again; `budget`: what it may cost more, in USD, when it was over its limit */
  retry: { reason?: string; budget?: number };
  cancelled: { reason?: string };
  urgent: { on: boolean };
  approved: Answered & { gate: Gate };
  /** `redo`: at the done gate, a fix round for `reason`; without it (older logs) the feature is declined */
  rejected: Answered & { gate: Gate; redo?: boolean };
  staging_ready: Record<string, never>;
  pr_opened: { provider: GitProvider; number: number; url: string; branch: string; base: string };
  pr_merged: { merged_by: string | null; merged_at: string | null; merge_commit: string | null };
  pr_closed: { reason?: string };
  pr_failed: { reason: string };
  pr_retry: Record<string, never>;
  pr_feedback: { author: string; text: string; url: string };
  pr_health: {
    head: string;
    checks: "passed" | "failed" | null;
    conflict: boolean;
    /** the names of the runs that failed */
    failed: string[];
  };
  deployed: Record<string, never>;
};

/** The issue of a git host a feature was started from: the request to merge says it closes it. */
export interface IssueRef {
  readonly provider: GitProvider;
  readonly number: number;
  readonly url: string;
}

/** Git worktree & branch settings snapshotted into a feature's REQUESTED event. */
export interface FeatureGit {
  readonly branch: string;
  readonly base: string;
  readonly remote: string;
}

/** An event of `kind` (a kind with an empty payload needs none). */
export function newEvent<K extends EventKind>(
  feature_id: string,
  kind: K,
  ...[payload]: Record<string, never> extends Payloads[K] ? [Payloads[K]?] : [Payloads[K]]
): Event {
  return { feature_id, kind, payload: payload ?? {} };
}

type Requested = {
  request: string;
  bypass?: boolean;
  model?: string | null;
  effort?: Effort | null;
  /** the repo's flow, as it read when the feature started */
  flow?: { name: string; steps: string[]; gates: unknown[] };
  /** git worktree & PR shipping parameters snapshotted at feature start */
  git?: FeatureGit;
  /** the issue the repo bot started it from (older logs have none) */
  issue?: IssueRef;
  /** what it may cost in USD (`/settings cost`), as it read when the feature started; none: `Limits.max_cost_usd` */
  budget?: number;
};
type Finished = {
  role: Role;
  task_id?: string | null;
  output: unknown;
  cost_usd?: number;
  run?: RunRecord;
  /** the repo lets a change that passes its checks skip its gate */
  auto?: boolean;
};
type Failed = { role: Role; task_id?: string | null; reason: string; cost_usd?: number };
type Answered = { task_id?: string | null; reason?: string; output?: unknown };

/**
 * What `e` carries, read as the payload of `kind` (the one place the log's `Json` is cast);
 * an event of another kind is a programming error.
 */
export function payloadOf<K extends EventKind>(e: Event, kind: K): Payloads[K] {
  if (e.kind !== kind) throw new Error(`feature ${e.feature_id}: ${e.kind} event read as ${kind}`);
  return e.payload as Payloads[K];
}

// --- Actions (what the service must do next) ---------------------------------

/** Added once to the instruction of a run that is started again: it failed, or was stopped. */
export const RETRIED =
  "\n\n(Your last attempt on this ended early. Whatever it already wrote is still on disk:" +
  " read what is in place before you redo any of it.)";

export class RunAgent {
  readonly kind = "run_agent";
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
  readonly kind = "ask_human";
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

/**
 * The place where a staging environment would be brought up. Nothing is: QA starts the repo's
 * own app for its run (`AgentRunner`), so the service answers `STAGING_READY` at once.
 */
export class BringUpStaging {
  readonly kind = "staging";
}

export class ShipPR {
  readonly kind = "ship_pr";
}

/**
 * The place where a deploy would run. Nothing does: deploying is the human's act, so the
 * service answers `DEPLOYED` at once and the feature is marked done.
 */
export class Deploy {
  readonly kind = "deploy";
}

export class Notify {
  readonly kind = "notify";
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** The feature is over, or starts a fix round: every change kept so far is decided, its undo files go. */
export class DropUndo {
  readonly kind = "drop_undo";
}

/** The feature's record is written into its repo (a git feature's goes in with its pull request instead). */
export class WriteRecord {
  readonly kind = "write_record";
}

/** The feature's pull request is settled: its worktree and branch go. */
export class DropWorktree {
  readonly kind = "drop_worktree";
}

/** A branch that already has a request to merge was pushed again: the repo bot says so there. */
export class Repushed {
  readonly kind = "repushed";
}

/** Whether an action waits while the flow is off (`/settings flows off`): work does, bookkeeping does not. */
export const FROZEN_WHILE_OFF: Readonly<Record<Action["kind"], boolean>> = {
  run_agent: true,
  ask_human: true,
  staging: true,
  ship_pr: true,
  deploy: true,
  notify: false,
  drop_undo: false,
  write_record: false,
  drop_worktree: false,
  repushed: false,
};

/** What the service does next: switch on `kind`. */
export type Action =
  | RunAgent
  | AskHuman
  | BringUpStaging
  | ShipPR
  | Deploy
  | Notify
  | DropUndo
  | WriteRecord
  | DropWorktree
  | Repushed;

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

/**
 * A coder's change as the feature keeps it: what the coder reported, with what the
 * service added: the results of the repo's checks, what is held for a human, and hints.
 */
export interface TaskChange extends Changeset {
  checks?: CheckResult[];
  held?: string[];
  hints?: string[];
}

/** A review: what the reviewer reported, plus the screenshots the service kept (QA's). */
export interface Review extends Report {
  shots?: string[];
}

/**
 * One answer at a gate. `by` is human, or what let the gate pass on its own: checks, flow.
 * `role`: at the change gate, the coder of the task (a fix task's too).
 */
export interface Decision {
  gate: Gate;
  task_id: string | null;
  approved: boolean;
  reason: string;
  by: By;
  role?: Role;
}

/**
 * What a finished agent run used: when it started and ended (epoch s), whether its session
 * existed already, its tokens, the model and built-in tools it ran with, and what differed
 * from the role's last run on a resumed session (`changed`).
 */
export interface RunRecord {
  start: number;
  at: number;
  resumed: boolean;
  usage: Partial<Usage>;
  model: string;
  tools: string[];
  changed: string[];
}

/** A finished agent run, in order. Older logs have none. */
export interface Run extends RunRecord {
  role: Role;
  task_id: string | null;
}

interface FeatureInit {
  request?: string;
  bypass?: boolean;
  model?: string;
  effort?: Effort;
  state?: State;
  spec?: Spec | null;
  plan?: Plan | null;
  done_tasks?: Set<string>;
  dispatched?: Set<string>;
  lanes?: Map<string, number>;
  changes?: Map<string, TaskChange>;
  shipped?: Map<string, TaskChange>;
  reports?: [Role, Review][];
  findings?: Finding[];
  findings_by?: Role | null;
  fix_round?: number;
  cost_usd?: number;
  halted?: string;
  planned?: Plan | null;
  fix_plans?: Plan[];
  touched?: Map<string, string[]>;
  check_rounds?: Map<string, number>;
  check_failed?: string[];
  decisions?: Decision[];
  flow?: string;
  steps?: ReadonlySet<string>;
  gates?: ReadonlySet<Gate>;
  runs?: Run[];
  git?: FeatureGit | null;
  pr?: FeaturePR | null;
  pushed?: number;
  issue?: IssueRef | null;
  asked?: string;
  budget?: number | null;
  urgent?: boolean;
  open?: Map<string, Action>;
  stopped?: Stopped | null;
}

/** Where a halted feature was, and the runs that finished after the halt (or whose cost made it): `/retry` goes on from both. */
interface Stopped {
  state: State;
  late: Event[];
}

export class Feature {
  id: string;
  request: string;
  bypass: boolean;
  model: string;
  effort: Effort;
  state: State;
  spec: Spec | null;
  plan: Plan | null;
  done_tasks: Set<string>;
  dispatched: Set<string>;
  /**
   * task -> which of its role's conversations it works in, from 1: a conversation is one task's at a
   * time, so tasks of one role that run together have one each, and one after another go on in the same.
   */
  lanes: Map<string, number>;
  /** this round's tasks */
  changes: Map<string, TaskChange>;
  /** every approved change */
  shipped: Map<string, TaskChange>;
  /** (reviewer, report) */
  reports: [Role, Review][];
  /** the blocking ones a fix round works on */
  findings: Finding[];
  /** the reviewer that filed them (null: none yet) */
  findings_by: Role | null;
  fix_round: number;
  cost_usd: number;
  /** why it stopped, when it did: what went wrong (`HALTED`), or the human's reason (`DECLINED`) */
  halted: string;
  /** the plan as approved, before any fix round replaced it */
  planned: Plan | null;
  /** the plan of each fix round that started, in order */
  fix_plans: Plan[];
  /** task -> files, every run */
  touched: Map<string, string[]>;
  /** task -> times sent back */
  check_rounds: Map<string, number>;
  /** names of checks that failed */
  check_failed: string[];
  /** Every answer at a gate, in order. */
  decisions: Decision[];
  /** The repo's flow the feature was started with ("" = the built-in one). */
  flow: string;
  /** the steps it runs */
  steps: ReadonlySet<string>;
  /** the gates a human signs at */
  gates: ReadonlySet<Gate>;
  /** Every finished agent run, in order. */
  runs: Run[];
  /** Snapshotted git worktree/branch configuration when git shipping is enabled, else null. */
  git: FeatureGit | null;
  /** Opened/merged/closed MR or PR associated with this feature, else null. */
  pr: FeaturePR | null;
  /** How many of the `shipped` changes its branch on the host has. */
  pushed: number;
  /** The issue a repo bot started it from, else null. */
  issue: IssueRef | null;
  /** What a human asked to change in the finished work, when that is what this fix round is for; else "". */
  asked: string;
  /** What it may cost in USD, when the settings named it or a human retried it over its limit; null: `Limits.max_cost_usd`. */
  budget: number | null;
  /** Its agents go ahead of the other features' in the line for a place (`Slots`). */
  urgent: boolean;
  /** The work started and not answered yet, by what answers it (see `track`): a failed run stays, for `/retry`. */
  open: Map<string, Action>;
  /** Set while it is halted; null too when its log cannot be replayed: nothing can go on from there. */
  stopped: Stopped | null;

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
    this.lanes = init.lanes ?? new Map();
    this.changes = init.changes ?? new Map();
    this.shipped = init.shipped ?? new Map();
    this.reports = init.reports ?? [];
    this.findings = init.findings ?? [];
    this.findings_by = init.findings_by ?? null;
    this.fix_round = init.fix_round ?? 0;
    this.cost_usd = init.cost_usd ?? 0.0;
    this.halted = init.halted ?? "";
    this.planned = init.planned ?? null;
    this.fix_plans = init.fix_plans ?? [];
    this.touched = init.touched ?? new Map();
    this.check_rounds = init.check_rounds ?? new Map();
    this.check_failed = init.check_failed ?? [];
    this.decisions = init.decisions ?? [];
    this.flow = init.flow ?? "";
    this.steps = init.steps ?? new Set(STEPS);
    this.gates = init.gates ?? new Set<Gate>(GATES);
    this.runs = init.runs ?? [];
    this.git = init.git ?? null;
    this.pr = init.pr ?? null;
    this.pushed = init.pushed ?? 0;
    this.issue = init.issue ?? null;
    this.asked = init.asked ?? "";
    this.budget = init.budget ?? null;
    this.urgent = init.urgent ?? false;
    this.open = init.open ?? new Map();
    this.stopped = init.stopped ?? null;
  }

  /**
   * The feature its log says. A log that cannot be replayed (an event an older version wrote
   * that `step` now refuses) halts that feature, with what replayed before the refusal kept:
   * one bad log must never take the project's other features down with it.
   */
  static replay(feature_id: string, events: Event[], limits: Limits = DEFAULT_LIMITS): Feature {
    const f = new Feature(feature_id);
    for (const e of events) {
      try {
        step(f, e, limits);
      } catch (err) {
        halt(f, `its event log cannot be replayed: ${errorText(err)}`);
        f.stopped = null;
        break;
      }
    }
    return f;
  }
}

/** Whether `f` costs more than it may, with `more` USD not counted in it yet. */
export const overCost = (f: Readonly<Feature>, limits: Limits, more = 0): boolean =>
  f.cost_usd + more > (f.budget ?? limits.max_cost_usd);

/** Neither deployed, halted nor declined: still on its way. */
export const isOpen = (f: Feature): boolean =>
  f.state !== State.DEPLOYED && f.state !== State.HALTED && f.state !== State.DECLINED;

/**
 * The tasks that hold their files (see `Conductor`): started in this round of the plan, their
 * change not yet approved. A feature that left `EXECUTING`, or ended, holds none.
 */
export function holding(f: Feature): Set<string> {
  if (!isOpen(f) || f.state !== State.EXECUTING) return new Set();
  return new Set([...f.dispatched].filter((t) => !f.done_tasks.has(t)));
}

/** The feature's plan; a handler that needs one runs only once it has been made. */
export function planOf(f: Feature): Plan {
  if (f.plan === null) throw new Error(`feature ${f.id} has no plan yet`);
  return f.plan;
}

/** The plan's task `id`. */
export function taskOf(f: Feature, id: string): PlanTask {
  const task = planOf(f).tasks.find((t) => t.id === id);
  if (task === undefined) throw new Error(`feature ${f.id}: its plan has no task ${id}`);
  return task;
}

/**
 * The files of a task over all its runs: what it wrote before, and what `files` adds. Every
 * run of the task counts: a rework's own writes are not the whole change.
 */
export function taskFiles(f: Feature, id: string | null, files: readonly string[]): string[] {
  const before = id === null ? [] : (f.touched.get(id) ?? []);
  return [...new Set([...before, ...files])];
}

/**
 * What a finished agent's event carries as its output, read as the shape the handler of its
 * state expects (the log holds plain JSON, which the runner wrote for that state).
 */
function outputOf<T>(e: Event): T {
  return payloadOf(e, EventKind.AGENT_FINISHED).output as T;
}

/** The task a task event names (a gate answer and a change always do). */
function taskIdOf(f: Feature, p: { task_id?: string | null }): string {
  if (p.task_id == null) throw new Error(`feature ${f.id}: the event names no task`);
  return p.task_id;
}

/** The state a reviewer's run puts a feature in. */
const REVIEW_STATE: Partial<Record<Role, State>> = {
  [Role.QUALITY_ASSURANCE]: State.QA,
  [Role.DEVOPS_ENGINEER]: State.SECURITY,
};

function reviewState(role: Role): State {
  const state = REVIEW_STATE[role];
  if (state === undefined) throw new Error(`${role} reviews nothing`);
  return state;
}

const GATE_AT: Partial<Record<State, Gate>> = {
  [State.SPEC_GATE]: Gate.SPEC,
  [State.PLAN_GATE]: Gate.PLAN,
  [State.EXECUTING]: Gate.CHANGE,
  [State.BUGS_GATE]: Gate.BUGS,
  [State.DONE_GATE]: Gate.DONE,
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

/** `text` on one line (whitespace collapsed), cut to `limit` characters with an ellipsis. */
export function oneLine(text: string, limit = 200): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}

/** What a feature is called, on one line: its spec's title, else its request, else its id. */
export function title(f: Feature, limit = 80): string {
  return oneLine(f.spec?.title ?? "", limit) || oneLine(f.request, limit) || f.id;
}

export function waitingGate(f: Feature): [Gate, string | null] | null {
  return waitingGates(f)[0] ?? null;
}

/** Where a plan task stands: `gate` is its change waiting at the change gate. */
export function taskStatus(f: Feature, task_id: string): TaskSummary["status"] {
  if (f.done_tasks.has(task_id)) return "done";
  if (f.changes.has(task_id)) return "gate";
  return f.dispatched.has(task_id) ? "running" : "pending";
}

type Handler = (f: Feature, e: Event, limits: Limits) => Action[];

export function step(f: Feature, e: Event, limits: Limits = DEFAULT_LIMITS): Action[] {
  const actions = advance(f, e, limits);
  track(f, e, actions);
  return actions;
}

function advance(f: Feature, e: Event, limits: Limits): Action[] {
  if (e.kind === EventKind.AGENT_FAILED) {
    const p = payloadOf(e, EventKind.AGENT_FAILED);
    f.cost_usd += p.cost_usd ?? 0.0;
    // a run stopped because the human cancelled the feature is no failure of it
    return f.state === State.DECLINED ? [] : halt(f, `${p.role} failed: ${p.reason}`);
  }
  if (e.kind === EventKind.URGENT) {
    f.urgent = payloadOf(e, EventKind.URGENT).on;
    return [new Notify(f.urgent ? "urgent: its agents go first" : "no longer urgent")];
  }
  if (e.kind === EventKind.CANCELLED && (isOpen(f) || f.state === State.HALTED)) {
    const { reason } = payloadOf(e, EventKind.CANCELLED);
    const out = decline(f, reason ? `cancelled: ${reason}` : "cancelled by the human");
    if (f.pr?.state !== "open") return out;
    const label = prLabel(f.pr.provider, f.pr.number); // cancelled in a fix round of it
    return [...out, new Notify(`${label} is still open on its host (${f.pr.url}): close it there`)];
  }
  if (e.kind === EventKind.AGENT_FINISHED) {
    const p = payloadOf(e, EventKind.AGENT_FINISHED);
    f.cost_usd += p.cost_usd ?? 0.0;
    if (p.run) f.runs.push({ role: p.role, task_id: p.task_id ?? null, ...p.run });
    if (f.state === State.HALTED && f.stopped !== null) {
      f.stopped.late.push(e);
      return [new Notify(`${p.role} finished after the halt: kept for /retry ${f.id}`)];
    }
    if (overCost(f, limits)) {
      const limit = f.budget ?? limits.max_cost_usd;
      const out = halt(f, `cost ${fixed(f.cost_usd, 2)} USD over limit ${fixed(limit, 2)}`);
      f.stopped?.late.push(e); // paid for: a retry goes on from it
      return out;
    }
  }
  const handler = HANDLERS.get(`${f.state}|${e.kind}`);
  if (handler === undefined) return [new Notify(`ignored ${e.kind} in state ${f.state}`)];
  const gate = GATE_AT[f.state];
  if ((e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) && gate !== undefined) {
    const p = payloadOf(e, e.kind);
    answer(f, {
      gate,
      task_id: p.task_id ?? null,
      approved: e.kind === EventKind.APPROVED,
      reason: p.reason || "",
      by: By.HUMAN,
    });
  }
  return handler(f, e, limits);
}

const agentKey = (role: string, task_id: string | null | undefined) =>
  JSON.stringify([role, task_id ?? null]);

/** Keep `f.open`: the work `e` answers is struck out (a failed run is not: `/retry` starts it again), the work `actions` start goes in. */
function track(f: Feature, e: Event, actions: readonly Action[]): void {
  const { open } = f;
  if (e.kind === EventKind.AGENT_FINISHED) {
    const p = payloadOf(e, EventKind.AGENT_FINISHED);
    open.delete(agentKey(p.role, p.task_id));
  } else if (e.kind === EventKind.PR_OPENED || e.kind === EventKind.PR_FAILED) {
    open.delete(EventKind.PR_OPENED);
  } else {
    open.delete(e.kind);
  }
  for (const a of actions) {
    switch (a.kind) {
      case "run_agent":
        open.set(agentKey(a.role, a.task_id), a);
        break;
      case "staging":
        open.set(EventKind.STAGING_READY, a);
        break;
      case "ship_pr":
        open.set(EventKind.PR_OPENED, a);
        break;
      case "deploy":
        open.set(EventKind.DEPLOYED, a);
        break;
      case "ask_human":
      case "notify":
      case "drop_undo":
      case "write_record":
      case "drop_worktree":
      case "repushed":
        break;
      default: {
        const unreachable: never = a;
        throw new Error(`unhandled action ${JSON.stringify(unreachable)}`);
      }
    }
  }
}

/**
 * The work a feature started and never answered (an agent run, staging, a deploy): what a
 * process that stopped mid-run has to start again. A feature waiting at a gate, halted,
 * declined or deployed has none.
 */
export const inFlight = (f: Readonly<Feature>): Action[] => (isOpen(f) ? [...f.open.values()] : []);

/**
 * A human signs at this gate: the flow keeps it, and `bypass` drops spec and plan. The one rule
 * every handler asks. (A change the repo holds is still put to a human at a gate the flow
 * dropped: that is `selfPass`'s `held`, not this.)
 */
function signs(f: Feature, gate: Gate): boolean {
  return f.gates.has(gate) && !(f.bypass && (gate === Gate.SPEC || gate === Gate.PLAN));
}

/** Record an answer at a gate; at the change gate with the task's coder. */
function answer(f: Feature, d: Decision): void {
  const role = d.gate === Gate.CHANGE ? f.plan?.tasks.find((t) => t.id === d.task_id)?.role : null;
  f.decisions.push(role ? { ...d, role } : d);
}

/** A gate that passed without a human: on green checks, or because the flow keeps none. */
function own(f: Feature, gate: Gate, task_id: string | null, reason: string, by: By): void {
  answer(f, { gate, task_id, approved: true, reason, by });
}

function halt(f: Feature, reason: string): Action[] {
  if (f.state !== State.HALTED) f.stopped = { state: f.state, late: [] };
  f.state = State.HALTED;
  f.halted = reason;
  return [new Notify(`HALTED: ${reason}`)];
}

/** The end a human chose: nothing of it is shipped, so its worktree and undo files go. */
function decline(f: Feature, reason: string, where = ""): Action[] {
  f.state = State.DECLINED;
  f.halted = reason;
  f.stopped = null;
  return [new Notify(`DECLINED${where}: ${reason}`), new DropUndo(), new DropWorktree()];
}

/**
 * A human retries a halted feature: it is back where it was, takes what finished meanwhile, and
 * starts again each run that was never answered, told what the human says. Over its cost limit it
 * may spend that much again.
 */
function onRetry(f: Feature, e: Event, limits: Limits): Action[] {
  if (f.stopped === null) return [new Notify("ignored retry: its event log cannot be replayed")];
  const { reason = "", budget = limits.max_cost_usd } = payloadOf(e, EventKind.RETRY);
  const { state, late } = f.stopped;
  const again = [...f.open.values()];
  f.state = state;
  f.halted = "";
  f.stopped = null;
  const out: Action[] = [];
  if (overCost(f, limits)) {
    f.budget = f.cost_usd + budget;
    out.push(new Notify(`retried over its cost limit: it may now cost ${fixed(f.budget, 2)} USD`));
  }
  for (const done of late) {
    // its cost and its run were counted when it came in
    const handler = HANDLERS.get(`${f.state}|${done.kind}`);
    if (handler !== undefined) out.push(...handler(f, done, limits));
  }
  for (const a of again) {
    if (a.kind !== "run_agent") {
      out.push(a);
      continue;
    }
    const said = a.instruction.includes(RETRIED) ? a.instruction : a.instruction + RETRIED;
    // its undo ran when the rework first started: again, it would undo the rework's own writes
    out.push(new RunAgent(a.role, said, a.task_id, false));
  }
  if (!reason) return out;
  if (!out.some((a) => a.kind === "run_agent")) {
    return [...out, new Notify("no agent starts now, so none was told: say it at the gate")];
  }
  const told = `\n\nThe human says, before you go on: ${reason}`;
  return out.map((a) =>
    a.kind === "run_agent" ? new RunAgent(a.role, a.instruction + told, a.task_id, a.undo) : a,
  );
}

/** The spec or plan a human changed before approving; null when they sent nothing. */
function edited<T>(x: unknown): T | null {
  return typeof x === "object" && x !== null && Object.keys(x).length > 0 ? (x as T) : null;
}

/** Two finding lists name the same problems (titles, case and spacing aside). */
function same(a: Finding[], b: Finding[]): boolean {
  const key = (xs: Finding[]) =>
    new Set(xs.map((x) => x.title.toLowerCase().split(/\s+/).filter(Boolean).join(" ")));
  const ka = key(a);
  const kb = key(b);
  return ka.size === kb.size && [...ka].every((k) => kb.has(k));
}

function askDone(f: Feature, limits: Limits): Action[] {
  f.state = State.DONE_GATE;
  return [new AskHuman(Gate.DONE, doneText(f, limits), null, shotsOf(f))];
}

// --- Handlers ----------------------------------------------------------------

function onRequested(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.REQUESTED);
  f.request = p.request;
  f.bypass = Boolean(p.bypass ?? false);
  f.model = p.model || DEFAULT_MODEL;
  f.effort = asEffort(p.effort) ?? DEFAULT_EFFORT;
  if (p.flow) {
    f.flow = p.flow.name;
    f.steps = new Set<string>(p.flow.steps);
    f.gates = new Set(p.flow.gates.map(asGate));
  }
  if (p.git) {
    f.git = { branch: p.git.branch, base: p.git.base, remote: p.git.remote };
  }
  if (p.budget) f.budget = p.budget;
  if (p.issue) f.issue = { provider: p.issue.provider, number: p.issue.number, url: p.issue.url };
  if (!f.steps.has("spec")) {
    return startPlanning(f, `Plan this request (this flow writes no spec):\n${f.request}`);
  }
  f.state = State.SPEC_DRAFTING;
  return [new RunAgent(Role.BUSINESS_ANALYST, f.request)];
}

/**
 * A spec as the type says it is, from what a log or an edit holds, and what is wrong with it
 * (the first refusal; null when nothing). Missing fields are empty. Plain-string criteria
 * (an older log: they name no verifier) are dropped without a refusal. Malformed items
 * are dropped and refused. The shape rules of a spec live here and nowhere else.
 */
function readSpec(d: unknown): { spec: Spec; refused: string | null } {
  const o = isObject(d) ? d : {};
  const refusals: string[] = [];
  const list = (key: string): unknown[] => {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v;
    refusals.push(`${key} must be a list`);
    return [];
  };
  const keep = <T>(items: unknown[], ok: (x: unknown) => x is T, refusal: string): T[] => {
    const kept = items.filter(ok);
    if (kept.length < items.length) refusals.push(refusal);
    return kept;
  };
  const title = typeof o.title === "string" ? o.title : "";
  if (o.title !== undefined && o.title !== null && typeof o.title !== "string") {
    refusals.push("title must be a string");
  }
  const spec: Spec = {
    title,
    user_stories: keep(list("user_stories"), isString, "user_stories must be strings"),
    acceptance_criteria: keep(
      list("acceptance_criteria").filter((c) => typeof c !== "string"),
      isCriterion,
      "each criterion needs a text and a verify of read, run or human",
    ).map(({ text, verify }) => ({ text, verify })), // only the fields the type names
    questions: keep(
      list("questions"),
      isQuestion,
      "each question needs a question, string options and a recommended index into them",
    ).map(({ question, options, recommended, answer }) => ({
      question,
      options: [...options],
      recommended,
      ...(typeof answer === "string" && { answer }),
    })),
  };
  return { spec, refused: refusals[0] ?? null };
}

/** What `step` reads a spec as: never throws, so no stored log can stop a replay. */
export function cleanSpec(d: unknown): Spec {
  return readSpec(d).spec;
}

/** A spec a human edited, read at the boundary: what `cleanSpec` would drop is refused (`ValueError`). */
export function specFromDict(d: Record<string, unknown>): Spec {
  const { spec, refused } = readSpec(d);
  if (refused !== null) throw new ValueError(`invalid spec: ${refused}`);
  return spec;
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isString(x: unknown): x is string {
  return typeof x === "string";
}

function isCriterion(c: unknown): c is Criterion {
  return (
    isObject(c) && typeof c.text === "string" && Object.values(Verify).some((v) => v === c.verify)
  );
}

function isQuestion(q: unknown): q is Question {
  return (
    isObject(q) &&
    typeof q.question === "string" &&
    Array.isArray(q.options) &&
    q.options.every(isString) &&
    typeof q.recommended === "number" &&
    Number.isInteger(q.recommended) &&
    q.recommended >= 0 &&
    q.recommended < q.options.length
  );
}

function onSpecDone(f: Feature, e: Event): Action[] {
  const spec = cleanSpec(outputOf<unknown>(e));
  f.spec = spec;
  if (!signs(f, Gate.SPEC)) return startPlanning(f, `Plan the approved spec:\n${dump(spec)}`);
  f.state = State.SPEC_GATE;
  return [new AskHuman(Gate.SPEC, specText(spec), null, spec)];
}

function onSpecApproved(f: Feature, e: Event): Action[] {
  // a human may edit the spec before approving
  const changed = edited<Record<string, unknown>>(payloadOf(e, EventKind.APPROVED).output);
  if (changed) f.spec = cleanSpec(changed);
  return startPlanning(f, `Plan the approved spec:\n${dump(f.spec)}`);
}

function onSpecRejected(f: Feature, e: Event): Action[] {
  f.state = State.SPEC_DRAFTING;
  return [
    new RunAgent(
      Role.BUSINESS_ANALYST,
      `Revise the spec. Reviewer feedback: ${payloadOf(e, EventKind.REJECTED).reason}`,
    ),
  ];
}

function startPlanning(f: Feature, instruction: string): Action[] {
  f.state = State.PLANNING;
  return [new RunAgent(Role.TECH_LEAD, instruction)];
}

function onPlanDone(f: Feature, e: Event): Action[] {
  const out = outputOf<Json>(e);
  f.plan = planFromDict(out);
  if (!signs(f, Gate.PLAN)) return startExecuting(f);
  f.state = State.PLAN_GATE;
  return [new AskHuman(Gate.PLAN, describe(out), null, out)];
}

function onPlanApproved(f: Feature, e: Event): Action[] {
  const out = edited<Json>(payloadOf(e, EventKind.APPROVED).output); // a human may edit the plan before approving
  if (out) f.plan = planFromDict(out);
  return startExecuting(f);
}

function onPlanRejected(f: Feature, e: Event): Action[] {
  return startPlanning(
    f,
    `Revise the plan. Reviewer feedback: ${payloadOf(e, EventKind.REJECTED).reason}`,
  );
}

function startExecuting(f: Feature): Action[] {
  const plan = planOf(f);
  f.state = State.EXECUTING;
  if (f.fix_round) f.fix_plans.push(plan);
  else f.planned = plan;
  f.done_tasks = new Set();
  f.dispatched = new Set();
  f.changes = new Map();
  if (!f.fix_round) return dispatchReady(f);
  // A fix plan may name a task as an earlier round did: it is another task, with its own check
  // rounds, files and undo (else its Reject would put back work that was approved).
  for (const { id } of plan.tasks) {
    f.touched.delete(id);
    f.check_rounds.delete(id);
  }
  return [new DropUndo(), ...dispatchReady(f)];
}

/**
 * Start ready tasks one at a time, or together when their files are disjoint: parallel writers
 * of the same files make conflicting choices. A task keeps its lane (`Feature.lanes`) until its
 * change is approved: a rework goes on in the conversation the change was made in.
 */
function dispatchReady(f: Feature): Action[] {
  const plan = planOf(f);
  const busy = plan.tasks.filter((t) => f.dispatched.has(t.id) && !f.done_tasks.has(t.id));
  const start: PlanTask[] = [];
  for (const t of plan.ready(f.done_tasks)) {
    if (!f.dispatched.has(t.id) && busy.every((b) => disjoint(t, b))) {
      const taken = busy.filter((b) => b.role === t.role).map((b) => f.lanes.get(b.id) ?? 1);
      let lane = 1;
      while (taken.includes(lane)) lane += 1;
      f.lanes.set(t.id, lane);
      busy.push(t);
      start.push(t);
    }
  }
  for (const t of start) f.dispatched.add(t.id);
  return start.map((t) => new RunAgent(t.role, t.instruction, t.id));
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
  const p = payloadOf(e, EventKind.AGENT_FINISHED);
  const task_id = taskIdOf(f, p);
  const task = taskOf(f, task_id);
  const reported = outputOf<TaskChange>(e);
  const files = taskFiles(f, task_id, reported.files ?? []);
  f.touched.set(task_id, files);
  const change: TaskChange = { ...reported, files };
  const results = change.checks ?? [];
  const failed = results.filter((c) => c.ok === false);
  f.check_failed.push(...failed.map((c) => c.name));
  if (failed.length > 0 && (f.check_rounds.get(task_id) ?? 0) < limits.max_check_rounds) {
    f.check_rounds.set(task_id, (f.check_rounds.get(task_id) ?? 0) + 1);
    return [
      new RunAgent(
        task.role,
        "The repo's checks failed on your change. Fix the code so they pass; do not" +
          ` weaken, skip or delete a check.\n${checksText(failed)}`,
        task_id,
      ),
    ];
  }
  f.changes.set(task_id, change);
  const names = results.map((c) => c.name).join(", ");
  const verdict = selfPass({
    changed: change.status === "changed",
    results,
    auto: p.auto === true,
    keepsGate: signs(f, Gate.CHANGE),
    held: change.held ?? [],
  });
  const by: By | null = verdict.by;
  const why = by === By.FLOW ? `the ${f.flow} flow keeps no change gate` : verdict.why;
  if (by === null || !verdict.pass) {
    return [new AskHuman(Gate.CHANGE, changeText(change, why), task_id)];
  }
  own(f, Gate.CHANGE, task_id, why, by);
  const said = by === By.CHECKS ? `checks passed (${names})` : why;
  const note = `change (task ${task_id}): ${said}; the gate passed on its own`;
  return [new Notify(note), ...changeApproved(f, task_id, limits)];
}

function onChangeApproved(f: Feature, e: Event, limits: Limits): Action[] {
  return changeApproved(f, taskIdOf(f, payloadOf(e, EventKind.APPROVED)), limits);
}

/** Every task in: staging for the reviewers the flow has, or straight to the done gate. */
function changeApproved(f: Feature, task_id: string, limits: Limits): Action[] {
  const plan = planOf(f);
  const change = f.changes.get(task_id);
  if (change === undefined)
    throw new Error(`feature ${f.id}: task ${task_id} has no change to approve`);
  f.done_tasks.add(task_id);
  // a fix round's task named as an earlier one does not replace what that one shipped
  f.shipped.set(f.shipped.has(task_id) ? `${task_id} (fix ${f.fix_round})` : task_id, change);
  if (f.done_tasks.size < plan.tasks.length) return dispatchReady(f);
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
  const p = payloadOf(e, EventKind.REJECTED);
  const task_id = taskIdOf(f, p);
  const task = taskOf(f, task_id);
  f.changes.delete(task_id);
  f.check_rounds.delete(task_id);
  return [new RunAgent(task.role, `Rework. Lead feedback: ${p.reason}`, task_id, true)];
}

function onStagingReady(f: Feature): Action[] {
  return review(f, f.steps.has("qa") ? Role.QUALITY_ASSURANCE : Role.DEVOPS_ENGINEER);
}

/** Run a reviewer (`reviewText`: what it is asked). */
function review(f: Feature, role: Role): Action[] {
  f.state = reviewState(role);
  return [new RunAgent(role, reviewText(f, role) + leftBy(f, role))];
}

/**
 * Blocking findings go to the bugs gate for a fix round, unless the last round changed
 * none of them or the rounds are used up: then the flow moves on and the done gate lists
 * them, a person decides instead of a halt.
 */
function onReviewDone(f: Feature, e: Event, limits: Limits): Action[] {
  const p = payloadOf(e, EventKind.AGENT_FINISHED);
  const role = p.role;
  const report = outputOf<Review>(e);
  f.reports.push([role, report]);
  const blocking = report.findings.filter((x) => blocks(x, limits));
  let note = "";
  if (blocking.length > 0 && f.fix_round && f.findings_by === role && same(blocking, f.findings)) {
    note = `${role}: the last fix round changed none of its findings`;
  } else if (blocking.length > 0 && f.fix_round >= limits.max_fix_rounds) {
    note = `${role}: all ${limits.max_fix_rounds} fix rounds used`;
  } else if (blocking.length > 0) {
    f.findings = blocking;
    f.findings_by = role;
    if (!signs(f, Gate.BUGS)) {
      const why = `the ${f.flow} flow keeps no bugs gate`;
      own(f, Gate.BUGS, null, why, By.FLOW);
      const said = `bugs: ${why}; fixing ${blocking.length} finding(s)`;
      return [new Notify(said), ...onBugsConfirmed(f)];
    }
    f.state = State.BUGS_GATE;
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
  f.asked = "";
  if (f.findings.some((x) => x.kind === BugKind.INTEGRATION)) {
    return startPlanning(
      f,
      `Plan a joint fix for these integration findings:\n${dump(f.findings)}`,
    );
  }
  const byOwner = new Map<Role, Finding[]>();
  for (const x of f.findings) {
    const xs = byOwner.get(x.owner) ?? [];
    xs.push(x);
    byOwner.set(x.owner, xs);
  }
  f.plan = new Plan(
    [...byOwner].map(([owner, xs]) =>
      newPlanTask({
        id: `fix${f.fix_round}-${owner}`,
        role: owner,
        instruction: `Fix these review findings:\n${dump(xs)}`,
      }),
    ),
  );
  return startExecuting(f);
}

/** The human disagrees: the reviewer that filed the findings looks again with why. */
function onBugsRejected(f: Feature, e: Event): Action[] {
  const role = f.findings_by;
  if (role === null) throw new Error(`feature ${f.id}: no reviewer filed the findings`);
  f.state = reviewState(role);
  return [
    new RunAgent(
      role,
      `Review again. The human disagrees with these findings: ${payloadOf(e, EventKind.REJECTED).reason}\n${dump(f.findings)}${leftBy(f, role)}`,
    ),
  ];
}

function onDoneApproved(f: Feature): Action[] {
  if (f.git !== null) {
    f.state = State.SHIPPING;
    return [new ShipPR()];
  }
  f.state = State.DEPLOYING;
  return [new Deploy()];
}

function onPrOpened(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_OPENED);
  const reopened = f.pr !== null;
  const said = f.pr?.number === p.number ? "Pushed the fix to" : "Opened";
  f.pushed = f.shipped.size;
  f.state = State.WAITING_MERGE;
  f.halted = "";
  f.pr = {
    provider: p.provider,
    number: p.number,
    ref: prRef(p.provider, p.number),
    url: p.url,
    state: "open",
    branch: p.branch,
    base: p.base,
    merged_by: null,
    merged_at: null,
    merge_commit: null,
  };
  const label = prLabel(p.provider, p.number);
  const note = new Notify(`${said} ${label} (${p.url}) — waiting for merge into ${p.base}`);
  return reopened ? [note, new Repushed()] : [note];
}

/** A fix round for what a human asked (`asked`), planned like the integration findings of `onBugsConfirmed`. Every gate is a human's again. */
function fixRound(f: Feature, instruction: string, asked: string): Action[] {
  f.fix_round += 1;
  f.findings = [];
  f.findings_by = null;
  f.asked = asked;
  return startPlanning(f, `${instruction}:\n${asked}`);
}

/**
 * A reviewer asked for more on the bot's own request (see `RepoBot`): a fix round, then the same
 * branch is pushed and the same request reported.
 */
function onPrFeedback(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_FEEDBACK);
  const label = f.pr ? prLabel(f.pr.provider, f.pr.number) : "the request";
  return fixRound(f, `Plan a fix for this review of ${label} by ${p.author}`, p.text);
}

/** How the open request stands changed: kept on it, and said when it needs someone. */
function onPrHealth(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_HEALTH);
  if (f.pr === null) throw new Error(`feature ${f.id} has no request to merge`);
  const was = f.pr;
  f.pr = { ...was, head: p.head, checks: p.checks ?? undefined, conflict: p.conflict };
  const label = prLabel(was.provider, was.number);
  const said: string[] = [];
  if (p.checks === "failed" && (was.checks !== "failed" || was.head !== p.head)) {
    said.push(`the checks of ${label} failed (${p.failed.join(", ")})`);
  }
  if (p.conflict && !was.conflict) said.push(`${label} conflicts with ${was.base}`);
  if (said.length > 0) {
    return [new Notify(`${said.join("; ")}: /fix ${f.id} starts a fix round (${was.url})`)];
  }
  return was.checks === "failed" && p.checks === "passed"
    ? [new Notify(`the checks of ${label} pass now`)]
    : [];
}

function onPrFailed(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_FAILED);
  f.state = State.SHIP_FAILED;
  f.halted = p.reason;
  return [new Notify(`PR shipping failed: ${p.reason} (run /retry ${f.id} after fixing)`)];
}

function onPrRetry(f: Feature): Action[] {
  f.state = State.SHIPPING;
  f.halted = "";
  return [new ShipPR()];
}

function onPrMerged(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_MERGED);
  if (f.pr !== null) {
    f.pr = {
      ...f.pr,
      state: "merged",
      merged_by: p.merged_by,
      merged_at: p.merged_at,
      merge_commit: p.merge_commit,
    };
  }
  f.state = State.DEPLOYING;
  const label = f.pr ? prLabel(f.pr.provider, f.pr.number) : "PR";
  const who = p.merged_by ? ` by ${p.merged_by}` : "";
  return [new Notify(`${label} merged${who}`), new Deploy(), new DropWorktree()];
}

function onPrClosed(f: Feature, e: Event): Action[] {
  const p = payloadOf(e, EventKind.PR_CLOSED);
  if (f.pr !== null) {
    f.pr = { ...f.pr, state: "closed" };
  }
  return decline(f, p.reason || "MR/PR closed without merging");
}

function onDeployed(f: Feature): Action[] {
  f.state = State.DEPLOYED;
  const said = new Notify(
    `${f.id} is done: approved at the done gate (the deploy itself is yours)`,
  );
  // Git features already wrote and committed their record into the worktree during ShipPR.
  return f.git === null ? [said, new DropUndo(), new WriteRecord()] : [said, new DropUndo()];
}

/** Sent back with what to change: a fix round. With no word of it (and in older logs) the feature ends. */
function onDoneRejected(f: Feature, e: Event): Action[] {
  const { reason, redo } = payloadOf(e, EventKind.REJECTED);
  if (redo && reason) {
    return fixRound(
      f,
      "Plan a fix for what the human asks after seeing the finished change",
      reason,
    );
  }
  return decline(f, reason || "no reason given", " at the done gate");
}

const HANDLERS = new Map<string, Handler>([
  [`${State.HALTED}|${EventKind.RETRY}`, onRetry],
  [`${State.NEW}|${EventKind.REQUESTED}`, onRequested],
  [`${State.SPEC_DRAFTING}|${EventKind.AGENT_FINISHED}`, onSpecDone],
  [`${State.SPEC_GATE}|${EventKind.APPROVED}`, onSpecApproved],
  [`${State.SPEC_GATE}|${EventKind.REJECTED}`, onSpecRejected],
  [`${State.PLANNING}|${EventKind.AGENT_FINISHED}`, onPlanDone],
  [`${State.PLAN_GATE}|${EventKind.APPROVED}`, onPlanApproved],
  [`${State.PLAN_GATE}|${EventKind.REJECTED}`, onPlanRejected],
  [`${State.EXECUTING}|${EventKind.AGENT_FINISHED}`, onChangeDone],
  [`${State.EXECUTING}|${EventKind.APPROVED}`, onChangeApproved],
  [`${State.EXECUTING}|${EventKind.REJECTED}`, onChangeRejected],
  [`${State.STAGING}|${EventKind.STAGING_READY}`, onStagingReady],
  [`${State.QA}|${EventKind.AGENT_FINISHED}`, onReviewDone],
  [`${State.SECURITY}|${EventKind.AGENT_FINISHED}`, onReviewDone],
  [`${State.BUGS_GATE}|${EventKind.APPROVED}`, onBugsConfirmed],
  [`${State.BUGS_GATE}|${EventKind.REJECTED}`, onBugsRejected],
  [`${State.DONE_GATE}|${EventKind.APPROVED}`, onDoneApproved],
  [`${State.DONE_GATE}|${EventKind.REJECTED}`, onDoneRejected],
  [`${State.SHIPPING}|${EventKind.PR_OPENED}`, onPrOpened],
  [`${State.SHIPPING}|${EventKind.PR_FAILED}`, onPrFailed],
  [`${State.SHIP_FAILED}|${EventKind.PR_RETRY}`, onPrRetry],
  [`${State.WAITING_MERGE}|${EventKind.PR_MERGED}`, onPrMerged],
  [`${State.WAITING_MERGE}|${EventKind.PR_CLOSED}`, onPrClosed],
  [`${State.WAITING_MERGE}|${EventKind.PR_FEEDBACK}`, onPrFeedback],
  [`${State.WAITING_MERGE}|${EventKind.PR_HEALTH}`, onPrHealth],
  [`${State.DEPLOYING}|${EventKind.DEPLOYED}`, onDeployed],
]);
