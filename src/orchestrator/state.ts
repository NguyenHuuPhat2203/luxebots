import {
  asEffort,
  BugKind,
  type Changeset,
  type Criterion,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  describeForHumans,
  type Effort,
  enumMember,
  type FeatureSpec,
  type Finding,
  newPlanTask,
  Plan,
  type PlanTask,
  parsePlan,
  type ReviewReport,
  Role,
  type Usage,
  Verifier,
} from "../core/domain.ts";
import {
  type CheckResult,
  checksText,
  GATES,
  gateName,
  STEPS,
  type Step,
  selfPass,
} from "../core/flow.ts";
import { filesDisjoint } from "../core/plan_rules.ts";
import type { GitProvider, MergeRequest, Question, SquadKind, TaskSummary } from "../core/wire.ts";
import { prLabel, prRef } from "../integrations/git_contract.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import { decimals } from "../std/text.ts";
import type { Json } from "../std/values.ts";
import {
  changeText,
  doneText,
  earlierReviewNotes,
  isBlocking,
  oneLine,
  promptJson,
  reviewText,
  SQUAD_SLIPS,
  specText,
} from "./slips.ts";

export const State = {
  NEW: "new",
  SPEC_DRAFTING: "spec_drafting",
  SPEC_GATE: "spec_gate",
  PLANNING: "planning",
  PLAN_GATE: "plan_gate",
  EXECUTING: "executing",
  STAGING: "staging",
  QA: "qa",
  SECURITY: "security",
  BUGS_GATE: "bugs_gate",
  DONE_GATE: "done_gate",
  SHIPPING: "shipping",
  SHIP_FAILED: "ship_failed",
  WAITING_MERGE: "waiting_merge",
  DEPLOYING: "deploying",
  DEPLOYED: "deployed",
  HALTED: "halted",
  DECLINED: "declined",
} as const;
export type State = (typeof State)[keyof typeof State];

export type Gate = (typeof GATES)[number];
export const Gate: { readonly [K in Gate as Uppercase<K>]: K } = {
  SPEC: "spec",
  PLAN: "plan",
  CHANGE: "change",
  BUGS: "bugs",
  DONE: "done",
};

export const DecisionSource = { HUMAN: "human", CHECKS: "checks", FLOW: "flow" } as const;
export type DecisionSource = (typeof DecisionSource)[keyof typeof DecisionSource];

export const EventKind = {
  REQUESTED: "requested",
  AGENT_FINISHED: "agent_finished",
  AGENT_FAILED: "agent_failed",
  RETRY: "retry",
  CANCELLED: "cancelled",
  URGENT: "urgent",
  APPROVED: "approved",
  REJECTED: "rejected",
  STAGING_READY: "staging_ready",
  PR_OPENED: "pr_opened",
  PR_MERGED: "pr_merged",
  PR_CLOSED: "pr_closed",
  PR_FAILED: "pr_failed",
  PR_RETRY: "pr_retry",
  PR_FEEDBACK: "pr_feedback",
  PR_HEALTH: "pr_health",
  DEPLOYED: "deployed",
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

export const asGate = (value: unknown): Gate => enumMember("Gate", Gate, value);
export const asEventKind = (value: unknown): EventKind => enumMember("EventKind", EventKind, value);

export interface FeatureEvent {
  readonly featureId: string;
  readonly kind: EventKind;
  readonly payload: Json;
}

export type Payloads = {
  requested: Requested;
  agent_finished: Finished;
  agent_failed: Failed;
  retry: { reason?: string; budget?: number };
  cancelled: { reason?: string };
  urgent: { on: boolean };
  approved: Answered & { gate: Gate };
  rejected: Answered & { gate: Gate; redo?: boolean };
  staging_ready: Record<string, never>;
  pr_opened: { provider: GitProvider; number: number; url: string; branch: string; base: string };
  pr_merged: { mergedBy: string | null; mergedAt: string | null; mergeCommit: string | null };
  pr_closed: { reason?: string };
  pr_failed: { reason: string };
  pr_retry: Record<string, never>;
  pr_feedback: { author: string; text: string; url: string };
  pr_health: {
    head: string;
    checks: "passed" | "failed" | null;
    conflict: boolean;
    failed: string[];
  };
  deployed: Record<string, never>;
};

export interface IssueRef {
  readonly provider: GitProvider;
  readonly number: number;
  readonly url: string;
}

export interface FeatureGit {
  readonly branch: string;
  readonly base: string;
  readonly remote: string;
}

export function newEvent<K extends EventKind>(
  featureId: string,
  kind: K,
  ...[payload]: Record<string, never> extends Payloads[K] ? [Payloads[K]?] : [Payloads[K]]
): FeatureEvent {
  return { featureId, kind, payload: payload ?? {} };
}

type Requested = {
  request: string;
  bypass?: boolean;
  model?: string | null;
  effort?: Effort | null;
  flow?: { name: string; steps: string[]; gates: unknown[] };
  git?: FeatureGit;
  issue?: IssueRef;
  budget?: number;
  squad?: SquadKind;
};
type Finished = {
  role: Role;
  taskId?: string | null;
  output: unknown;
  costUsd?: number;
  run?: RunRecord;
  auto?: boolean;
};
type Failed = { role: Role; taskId?: string | null; reason: string; costUsd?: number };
type Answered = { taskId?: string | null; reason?: string; output?: unknown };

export function payloadOf<K extends EventKind>(event: FeatureEvent, kind: K): Payloads[K] {
  if (event.kind !== kind) {
    throw new Error(`feature ${event.featureId}: ${event.kind} event read as ${kind}`);
  }
  return event.payload as Payloads[K];
}

export const RETRIED: string =
  "\n\n(Your last attempt on this ended early. Whatever it already wrote is still on disk:" +
  " read what is in place before you redo any of it.)";

export interface AgentRunOrder {
  readonly role: Role;
  readonly instruction: string;
  readonly taskId?: string | null;
  readonly undoFirst?: boolean;
}

export class RunAgent {
  readonly kind = "run_agent";
  readonly role: Role;
  readonly instruction: string;
  readonly taskId: string | null;
  readonly undoFirst: boolean;
  constructor({ role, instruction, taskId = null, undoFirst = false }: AgentRunOrder) {
    this.role = role;
    this.instruction = instruction;
    this.taskId = taskId;
    this.undoFirst = undoFirst;
  }
}

export interface GateQuestion {
  readonly gate: Gate;
  readonly text: string;
  readonly taskId?: string | null;
  readonly editable?: Json | null;
}

export class AskHuman {
  readonly kind = "ask_human";
  readonly gate: Gate;
  readonly text: string;
  readonly taskId: string | null;
  readonly editable: Json | null;
  constructor({ gate, text, taskId = null, editable = null }: GateQuestion) {
    this.gate = gate;
    this.text = text;
    this.taskId = taskId;
    this.editable = editable;
  }
}

export class BringUpStaging {
  readonly kind = "staging";
}

export class ShipPR {
  readonly kind = "ship_pr";
}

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

export class DropUndo {
  readonly kind = "drop_undo";
}

export class WriteRecord {
  readonly kind = "write_record";
}

export class DropWorktree {
  readonly kind = "drop_worktree";
}

export class Repushed {
  readonly kind = "repushed";
}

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

export function restartedRun(action: RunAgent, note: string): RunAgent {
  const { role, instruction, taskId } = action;
  return new RunAgent({ role, instruction: instruction + note, taskId });
}

export interface Limits {
  readonly maxFixRounds: number;
  readonly maxCostUsd: number;
  readonly retryDelaysS: readonly number[];
  readonly blockPriority: number;
  readonly blockConfidence: number;
  readonly maxCheckRounds: number;
}

const DEFAULT_MAX_FIX_ROUNDS = 3;
const DEFAULT_MAX_COST_USD = 50;
const DEFAULT_RETRY_DELAYS_S: readonly number[] = [5, 20, 60];
const BLOCKS_AT_PRIORITY_P1 = 1;
const BLOCKS_AT_CONFIDENCE = 0.8;
const DEFAULT_MAX_CHECK_ROUNDS = 2;

export function newLimits(overrides: Partial<Limits> = {}): Limits {
  return {
    maxFixRounds: DEFAULT_MAX_FIX_ROUNDS,
    maxCostUsd: DEFAULT_MAX_COST_USD,
    retryDelaysS: DEFAULT_RETRY_DELAYS_S,
    blockPriority: BLOCKS_AT_PRIORITY_P1,
    blockConfidence: BLOCKS_AT_CONFIDENCE,
    maxCheckRounds: DEFAULT_MAX_CHECK_ROUNDS,
    ...overrides,
  };
}

export const DEFAULT_LIMITS: Limits = newLimits();

export interface TaskChange extends Changeset {
  checks?: CheckResult[];
  held?: string[];
  hints?: string[];
}

export interface Review extends ReviewReport {
  shots?: string[];
}

export interface Decision {
  gate: Gate;
  taskId: string | null;
  approved: boolean;
  reason: string;
  passedBy: DecisionSource;
  role?: Role;
}

export interface RunRecord {
  start: number;
  at: number;
  resumed: boolean;
  usage: Partial<Usage>;
  model: string;
  tools: string[];
  changed: string[];
}

export interface FinishedRun extends RunRecord {
  role: Role;
  taskId: string | null;
}

export type Stopped =
  | { readonly kind: "running" }
  | { readonly kind: "halted"; readonly state: State; readonly late: FeatureEvent[] }
  | { readonly kind: "unreplayable" };

const SQUAD_STEPS: Record<SquadKind, readonly Step[]> = {
  software: STEPS,
  research: ["spec", "plan", "code", "qa"],
};

export class Feature {
  id: string;
  squad: SquadKind = "software";
  request: string = "";
  bypass: boolean = false;
  model: string = DEFAULT_MODEL;
  effort: Effort = DEFAULT_EFFORT;
  state: State = State.NEW;
  spec: FeatureSpec | null = null;
  plan: Plan | null = null;
  doneTasks: Set<string> = new Set();
  dispatched: Set<string> = new Set();
  lanes: Map<string, number> = new Map();
  changes: Map<string, TaskChange> = new Map();
  shipped: Map<string, TaskChange> = new Map();
  reports: [Role, Review][] = [];
  findings: Finding[] = [];
  findingsBy: Role | null = null;
  fixRound: number = 0;
  costUsd: number = 0;
  stopReason: string = "";
  approvedPlan: Plan | null = null;
  fixPlans: Plan[] = [];
  touched: Map<string, string[]> = new Map();
  checkRounds: Map<string, number> = new Map();
  checkFailed: string[] = [];
  decisions: Decision[] = [];
  flow: string = "";
  steps: ReadonlySet<string> = new Set(STEPS);
  gates: ReadonlySet<Gate> = new Set<Gate>(GATES);
  runs: FinishedRun[] = [];
  git: FeatureGit | null = null;
  mergeRequest: MergeRequest | null = null;
  pushedChanges: number = 0;
  issue: IssueRef | null = null;
  humanFixRequest: string = "";
  budget: number | null = null;
  urgent: boolean = false;
  unanswered: Map<string, Action> = new Map();
  stopped: Stopped = { kind: "running" };

  constructor(id: string, initial: Partial<Omit<Feature, "id">> = {}) {
    this.id = id;
    Object.assign(this, initial);
  }

  static replay(
    featureId: string,
    events: FeatureEvent[],
    limits: Limits = DEFAULT_LIMITS,
  ): Feature {
    const feature = new Feature(featureId);
    for (const event of events) {
      try {
        step(feature, event, limits);
      } catch (error) {
        halt(feature, `its event log cannot be replayed: ${errorText(error)}`);
        feature.stopped = { kind: "unreplayable" };
        break;
      }
    }
    return feature;
  }
}

const spendLimit = (feature: Readonly<Feature>, limits: Limits): number =>
  feature.budget ?? limits.maxCostUsd;

export const overCost = (
  feature: Readonly<Feature>,
  limits: Limits,
  uncountedUsd: number = 0,
): boolean => feature.costUsd + uncountedUsd > spendLimit(feature, limits);

export const isOpen = (feature: Feature): boolean =>
  feature.state !== State.DEPLOYED &&
  feature.state !== State.HALTED &&
  feature.state !== State.DECLINED;

export function holding(feature: Feature): Set<string> {
  if (!isOpen(feature) || feature.state !== State.EXECUTING) return new Set();
  return new Set([...feature.dispatched].filter((taskId) => !feature.doneTasks.has(taskId)));
}

export function planOf(feature: Feature): Plan {
  if (feature.plan === null) throw new Error(`feature ${feature.id} has no plan yet`);
  return feature.plan;
}

export function taskOf(feature: Feature, id: string): PlanTask {
  const task = planOf(feature).tasks.find((candidate) => candidate.id === id);
  if (task === undefined) throw new Error(`feature ${feature.id}: its plan has no task ${id}`);
  return task;
}

export function taskFiles(feature: Feature, id: string | null, files: readonly string[]): string[] {
  const before = id === null ? [] : (feature.touched.get(id) ?? []);
  return [...new Set([...before, ...files])];
}

function outputAs<T>(payload: Finished): T {
  return payload.output as T;
}

function namedTaskId(feature: Feature, payload: { taskId?: string | null }): string {
  if (payload.taskId == null) throw new Error(`feature ${feature.id}: the event names no task`);
  return payload.taskId;
}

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

export interface WaitingGate {
  readonly gate: Gate;
  readonly taskId: string | null;
}

export function waitingGates(feature: Feature): WaitingGate[] {
  const gate = GATE_AT[feature.state];
  if (gate === Gate.CHANGE) {
    return [...feature.changes.keys()]
      .filter((taskId) => !feature.doneTasks.has(taskId))
      .map((taskId) => ({ gate, taskId }));
  }
  return gate ? [{ gate, taskId: null }] : [];
}

export function waitingGate(feature: Feature): WaitingGate | null {
  return waitingGates(feature)[0] ?? null;
}

export function taskStatus(feature: Feature, taskId: string): TaskSummary["status"] {
  if (feature.doneTasks.has(taskId)) return "done";
  if (feature.changes.has(taskId)) return "gate";
  return feature.dispatched.has(taskId) ? "running" : "pending";
}

type Handler<K extends EventKind> = (
  feature: Feature,
  payload: Payloads[K],
  limits: Limits,
) => Action[];

type AnyStateHandler<K extends EventKind> = (
  feature: Feature,
  payload: Payloads[K],
) => Action[] | null;

export function step(
  feature: Feature,
  event: FeatureEvent,
  limits: Limits = DEFAULT_LIMITS,
): Action[] {
  const actions = applyEvent(feature, event, limits);
  trackUnanswered(feature, event, actions);
  return actions;
}

function applyEvent(feature: Feature, event: FeatureEvent, limits: Limits): Action[] {
  const early =
    event.kind === EventKind.AGENT_FINISHED
      ? accountRun(feature, event, limits)
      : anyStateHandler(event.kind)?.(feature, payloadOf(event, event.kind));
  if (early) return early;
  const handler = handlerFor(feature.state, event.kind);
  if (handler === undefined) {
    return [new Notify(`ignored ${event.kind} in state ${feature.state}`)];
  }
  recordHumanAnswer(feature, event);
  return handler(feature, payloadOf(event, event.kind), limits);
}

function accountRun(feature: Feature, event: FeatureEvent, limits: Limits): Action[] | null {
  const payload = payloadOf(event, EventKind.AGENT_FINISHED);
  feature.costUsd += payload.costUsd ?? 0;
  if (payload.run) {
    feature.runs.push({ role: payload.role, taskId: payload.taskId ?? null, ...payload.run });
  }
  if (feature.state === State.HALTED && feature.stopped.kind === "halted") {
    feature.stopped.late.push(event);
    return [new Notify(`${payload.role} finished after the halt: kept for /retry ${feature.id}`)];
  }
  if (!overCost(feature, limits)) return null;
  const spent = decimals(feature.costUsd, 2);
  const limit = decimals(spendLimit(feature, limits), 2);
  const actions = halt(feature, `cost ${spent} USD over limit ${limit}`);
  if (feature.stopped.kind === "halted") feature.stopped.late.push(event);
  return actions;
}

function onAgentFailed(feature: Feature, payload: Failed): Action[] {
  feature.costUsd += payload.costUsd ?? 0;
  if (feature.state === State.DECLINED) return [];
  return halt(feature, `${payload.role} failed: ${payload.reason}`);
}

function onUrgent(feature: Feature, payload: Payloads["urgent"]): Action[] {
  feature.urgent = payload.on;
  return [new Notify(feature.urgent ? "urgent: its agents go first" : "no longer urgent")];
}

function onCancelled(feature: Feature, payload: Payloads["cancelled"]): Action[] | null {
  if (!isOpen(feature) && feature.state !== State.HALTED) return null;
  const { reason } = payload;
  const actions = decline(feature, {
    reason: reason ? `cancelled: ${reason}` : "cancelled by the human",
  });
  if (feature.mergeRequest?.state !== "open") return actions;
  const label = prLabel(feature.mergeRequest.provider, feature.mergeRequest.number);
  const stillOpen = `${label} is still open on its host (${feature.mergeRequest.url}): close it there`;
  return [...actions, new Notify(stillOpen)];
}

const ANY_STATE: { readonly [K in EventKind]?: AnyStateHandler<K> } = {
  [EventKind.AGENT_FAILED]: onAgentFailed,
  [EventKind.URGENT]: onUrgent,
  [EventKind.CANCELLED]: onCancelled,
};

function anyStateHandler<K extends EventKind>(kind: K): AnyStateHandler<K> | undefined {
  return ANY_STATE[kind];
}

function recordHumanAnswer(feature: Feature, event: FeatureEvent): void {
  const gate = GATE_AT[feature.state];
  if (gate === undefined) return;
  if (event.kind !== EventKind.APPROVED && event.kind !== EventKind.REJECTED) return;
  const payload = payloadOf(event, event.kind);
  recordAnswer(feature, {
    gate,
    taskId: payload.taskId ?? null,
    approved: event.kind === EventKind.APPROVED,
    reason: payload.reason || "",
    passedBy: DecisionSource.HUMAN,
  });
}

const unansweredRunKey = (role: string, taskId: string | null | undefined): string =>
  JSON.stringify([role, taskId ?? null]);

const AWAITED_EVENT: Readonly<Record<Exclude<Action["kind"], "run_agent">, EventKind | null>> = {
  ask_human: null,
  staging: EventKind.STAGING_READY,
  ship_pr: EventKind.PR_OPENED,
  deploy: EventKind.DEPLOYED,
  notify: null,
  drop_undo: null,
  write_record: null,
  drop_worktree: null,
  repushed: null,
};

function answeredKey(event: FeatureEvent): string {
  if (event.kind === EventKind.AGENT_FINISHED) {
    const payload = payloadOf(event, EventKind.AGENT_FINISHED);
    return unansweredRunKey(payload.role, payload.taskId);
  }
  return event.kind === EventKind.PR_FAILED ? EventKind.PR_OPENED : event.kind;
}

function trackUnanswered(feature: Feature, event: FeatureEvent, actions: readonly Action[]): void {
  feature.unanswered.delete(answeredKey(event));
  for (const action of actions) {
    const key =
      action.kind === "run_agent"
        ? unansweredRunKey(action.role, action.taskId)
        : AWAITED_EVENT[action.kind];
    if (key !== null) feature.unanswered.set(key, action);
  }
}

export const inFlight = (feature: Readonly<Feature>): Action[] =>
  isOpen(feature) ? [...feature.unanswered.values()] : [];

function humanSignsAt(feature: Feature, gate: Gate): boolean {
  return feature.gates.has(gate) && !(feature.bypass && (gate === Gate.SPEC || gate === Gate.PLAN));
}

function recordAnswer(feature: Feature, decision: Decision): void {
  const role =
    decision.gate === Gate.CHANGE
      ? feature.plan?.tasks.find((task) => task.id === decision.taskId)?.role
      : null;
  feature.decisions.push(role ? { ...decision, role } : decision);
}

function passWithoutHuman(feature: Feature, passed: Omit<Decision, "approved" | "role">): void {
  recordAnswer(feature, { ...passed, approved: true });
}

function halt(feature: Feature, reason: string): Action[] {
  if (feature.state !== State.HALTED) {
    feature.stopped = { kind: "halted", state: feature.state, late: [] };
  }
  feature.state = State.HALTED;
  feature.stopReason = reason;
  return [new Notify(`HALTED: ${reason}`)];
}

function decline(feature: Feature, ending: { reason: string; where?: string }): Action[] {
  const { reason, where = "" } = ending;
  feature.state = State.DECLINED;
  feature.stopReason = reason;
  feature.stopped = { kind: "running" };
  return [new Notify(`DECLINED${where}: ${reason}`), new DropUndo(), new DropWorktree()];
}

function onRetry(feature: Feature, payload: Payloads["retry"], limits: Limits): Action[] {
  if (feature.stopped.kind !== "halted") {
    return [new Notify("ignored retry: its event log cannot be replayed")];
  }
  const { reason = "", budget = limits.maxCostUsd } = payload;
  const { state, late } = feature.stopped;
  const unanswered = [...feature.unanswered.values()];
  feature.state = state;
  feature.stopReason = "";
  feature.stopped = { kind: "running" };
  const raised = raiseBudget(feature, limits, budget);
  const actions = [...raised, ...applyLate(feature, late, limits), ...unanswered.map(startedAgain)];
  return reason ? tellRuns(actions, reason) : actions;
}

function raiseBudget(feature: Feature, limits: Limits, budgetUsd: number): Action[] {
  if (!overCost(feature, limits)) return [];
  feature.budget = feature.costUsd + budgetUsd;
  const allowed = decimals(feature.budget, 2);
  return [new Notify(`retried over its cost limit: it may now cost ${allowed} USD`)];
}

function applyLate(feature: Feature, late: readonly FeatureEvent[], limits: Limits): Action[] {
  return late.flatMap((done) => {
    const handler = handlerFor(feature.state, done.kind);
    return handler ? handler(feature, payloadOf(done, done.kind), limits) : [];
  });
}

function startedAgain(action: Action): Action {
  if (action.kind !== "run_agent") return action;
  return restartedRun(action, action.instruction.includes(RETRIED) ? "" : RETRIED);
}

function tellRuns(actions: readonly Action[], reason: string): Action[] {
  if (!actions.some((action) => action.kind === "run_agent")) {
    return [...actions, new Notify("no agent starts now, so none was told: say it at the gate")];
  }
  const told = `\n\nThe human says, before you go on: ${reason}`;
  return actions.map((action) =>
    action.kind === "run_agent"
      ? new RunAgent({ ...action, instruction: action.instruction + told })
      : action,
  );
}

function humanEdit(value: unknown): Record<string, unknown> | null {
  return isObject(value) && Object.keys(value).length > 0 ? value : null;
}

function sameFindingTitles(left: readonly Finding[], right: readonly Finding[]): boolean {
  const titles = (findings: readonly Finding[]): Set<string> =>
    new Set(
      findings.map((finding) => oneLine(finding.title, Number.POSITIVE_INFINITY).toLowerCase()),
    );
  const leftTitles = titles(left);
  const rightTitles = titles(right);
  return (
    leftTitles.size === rightTitles.size && [...leftTitles].every((name) => rightTitles.has(name))
  );
}

function askDone(feature: Feature, limits: Limits): Action[] {
  feature.state = State.DONE_GATE;
  const text = doneText(feature, limits);
  const editable = SQUAD_SLIPS[feature.squad].doneData(feature);
  return [new AskHuman({ gate: Gate.DONE, text, editable })];
}

function onRequested(feature: Feature, payload: Requested): Action[] {
  feature.request = payload.request;
  feature.bypass = Boolean(payload.bypass ?? false);
  feature.model = payload.model || DEFAULT_MODEL;
  feature.effort = asEffort(payload.effort) ?? DEFAULT_EFFORT;
  feature.squad = payload.squad ?? "software";
  feature.steps = new Set(SQUAD_STEPS[feature.squad]);
  snapshotSettings(feature, payload);
  if (!feature.steps.has("spec")) {
    const instruction = `Plan this request (this flow writes no spec):\n${feature.request}`;
    return startPlanning(feature, instruction);
  }
  feature.state = State.SPEC_DRAFTING;
  return [new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: feature.request })];
}

function snapshotSettings(feature: Feature, payload: Requested): void {
  const { flow, git, budget, issue } = payload;
  if (flow) {
    feature.flow = flow.name;
    feature.steps = new Set(flow.steps);
    feature.gates = new Set(flow.gates.map(asGate));
  }
  if (git) feature.git = { branch: git.branch, base: git.base, remote: git.remote };
  if (budget) feature.budget = budget;
  if (issue) feature.issue = { provider: issue.provider, number: issue.number, url: issue.url };
}

interface SpecReading {
  spec: FeatureSpec;
  refused: string | null;
}

class SpecFields {
  readonly refusals: string[] = [];
  private readonly source: Record<string, unknown>;

  constructor(value: unknown) {
    this.source = isObject(value) ? value : {};
  }

  title(): string {
    const { title: given } = this.source;
    if (typeof given === "string") return given;
    if (given !== undefined && given !== null) this.refusals.push("title must be a string");
    return "";
  }

  list(key: string): unknown[] {
    const items = this.source[key];
    if (items === undefined || items === null) return [];
    if (Array.isArray(items)) return items;
    this.refusals.push(`${key} must be a list`);
    return [];
  }

  keep<T>(items: unknown[], isWanted: (item: unknown) => item is T, refusal: string): T[] {
    const kept = items.filter(isWanted);
    if (kept.length < items.length) this.refusals.push(refusal);
    return kept;
  }
}

function readSpec(value: unknown): SpecReading {
  const fields = new SpecFields(value);
  const specTitle = fields.title();
  const userStories = fields.keep(
    fields.list("userStories"),
    isString,
    "userStories must be strings",
  );
  const criteria = fields.keep(
    fields.list("acceptanceCriteria").filter((criterion) => typeof criterion !== "string"),
    isCriterion,
    "each criterion needs a text and a verify of read, run or human",
  );
  const questions = fields.keep(
    fields.list("questions"),
    isQuestion,
    "each question needs a question, string options and a recommended index into them",
  );
  const spec: FeatureSpec = {
    title: specTitle,
    userStories,
    acceptanceCriteria: criteria.map(({ text, verify }) => ({ text, verify })),
    questions: questions.map(copyQuestion),
  };
  return { spec, refused: fields.refusals[0] ?? null };
}

function copyQuestion({ question, options, recommended, answer }: Question): Question {
  return {
    question,
    options: [...options],
    recommended,
    ...(typeof answer === "string" && { answer }),
  };
}

export function cleanSpec(value: unknown): FeatureSpec {
  return readSpec(value).spec;
}

export function specFromDict(value: Record<string, unknown>): FeatureSpec {
  const { spec, refused } = readSpec(value);
  if (refused !== null) throw new InvalidValueError(`invalid spec: ${refused}`);
  return spec;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCriterion(value: unknown): value is Criterion {
  return (
    isObject(value) &&
    typeof value.text === "string" &&
    Object.values(Verifier).some((verifier) => verifier === value.verify)
  );
}

function isQuestion(value: unknown): value is Question {
  return (
    isObject(value) &&
    typeof value.question === "string" &&
    Array.isArray(value.options) &&
    value.options.every(isString) &&
    isOptionIndex(value.recommended, value.options.length)
  );
}

function isOptionIndex(value: unknown, optionCount: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < optionCount;
}

function onSpecDone(feature: Feature, payload: Finished): Action[] {
  const spec = cleanSpec(payload.output);
  feature.spec = spec;
  if (!humanSignsAt(feature, Gate.SPEC)) {
    return startPlanning(feature, `Plan the approved spec:\n${promptJson(spec)}`);
  }
  feature.state = State.SPEC_GATE;
  const editable = SQUAD_SLIPS[feature.squad].gateData(spec);
  return [new AskHuman({ gate: Gate.SPEC, text: specText(spec, feature.squad), editable })];
}

function onSpecApproved(feature: Feature, payload: Payloads["approved"]): Action[] {
  const edit = humanEdit(payload.output);
  if (edit) feature.spec = cleanSpec(edit);
  return startPlanning(feature, `Plan the approved spec:\n${promptJson(feature.spec)}`);
}

function onSpecRejected(feature: Feature, payload: Payloads["rejected"]): Action[] {
  feature.state = State.SPEC_DRAFTING;
  const instruction = `Revise the spec. Reviewer feedback: ${payload.reason}`;
  return [new RunAgent({ role: Role.BUSINESS_ANALYST, instruction })];
}

function startPlanning(feature: Feature, instruction: string): Action[] {
  feature.state = State.PLANNING;
  return [new RunAgent({ role: Role.TECH_LEAD, instruction })];
}

function onPlanDone(feature: Feature, payload: Finished): Action[] {
  const output = outputAs<Json>(payload);
  feature.plan = parsePlan(output);
  if (!humanSignsAt(feature, Gate.PLAN)) return startExecuting(feature);
  feature.state = State.PLAN_GATE;
  const editable = SQUAD_SLIPS[feature.squad].gateData(output);
  return [new AskHuman({ gate: Gate.PLAN, text: describeForHumans(output), editable })];
}

function onPlanApproved(feature: Feature, payload: Payloads["approved"]): Action[] {
  const edit = humanEdit(payload.output);
  if (edit) feature.plan = parsePlan(edit);
  return startExecuting(feature);
}

function onPlanRejected(feature: Feature, payload: Payloads["rejected"]): Action[] {
  return startPlanning(feature, `Revise the plan. Reviewer feedback: ${payload.reason}`);
}

function startExecuting(feature: Feature): Action[] {
  const plan = planOf(feature);
  feature.state = State.EXECUTING;
  if (feature.fixRound) feature.fixPlans.push(plan);
  else feature.approvedPlan = plan;
  feature.doneTasks = new Set();
  feature.dispatched = new Set();
  feature.changes = new Map();
  if (!feature.fixRound) return dispatchReady(feature);
  for (const { id } of plan.tasks) {
    feature.touched.delete(id);
    feature.checkRounds.delete(id);
  }
  return [new DropUndo(), ...dispatchReady(feature)];
}

const FIRST_LANE = 1;

function freeLane(feature: Feature, sameRole: readonly PlanTask[]): number {
  const taken = new Set(sameRole.map((task) => feature.lanes.get(task.id) ?? FIRST_LANE));
  let lane = FIRST_LANE;
  while (taken.has(lane)) lane += 1;
  return lane;
}

function dispatchReady(feature: Feature): Action[] {
  const plan = planOf(feature);
  const busy = plan.tasks.filter(
    (task) => feature.dispatched.has(task.id) && !feature.doneTasks.has(task.id),
  );
  const starting: PlanTask[] = [];
  for (const task of plan.ready(feature.doneTasks)) {
    if (feature.dispatched.has(task.id)) continue;
    if (!busy.every((other) => filesDisjoint(task, other))) continue;
    const sameRole = busy.filter((other) => other.role === task.role);
    feature.lanes.set(task.id, freeLane(feature, sameRole));
    busy.push(task);
    starting.push(task);
  }
  for (const task of starting) feature.dispatched.add(task.id);
  return starting.map(
    ({ role, instruction, id }) => new RunAgent({ role, instruction, taskId: id }),
  );
}

function onChangeDone(feature: Feature, payload: Finished, limits: Limits): Action[] {
  const taskId = namedTaskId(feature, payload);
  const task = taskOf(feature, taskId);
  const reported = outputAs<TaskChange>(payload);
  const files = taskFiles(feature, taskId, reported.files ?? []);
  feature.touched.set(taskId, files);
  const change: TaskChange = { ...reported, files };
  const failed = (change.checks ?? []).filter((check) => check.ok === false);
  feature.checkFailed.push(...failed.map((check) => check.name));
  const roundsUsed = feature.checkRounds.get(taskId) ?? 0;
  if (failed.length > 0 && roundsUsed < limits.maxCheckRounds) {
    feature.checkRounds.set(taskId, roundsUsed + 1);
    const instruction =
      "The repo's checks failed on your change. Fix the code so they pass; do not" +
      ` weaken, skip or delete a check.\n${checksText(failed)}`;
    return [new RunAgent({ role: task.role, instruction, taskId })];
  }
  feature.changes.set(taskId, change);
  return judgeChange(feature, { taskId, change, auto: payload.auto === true }, limits);
}

interface FinishedChange {
  taskId: string;
  change: TaskChange;
  auto: boolean;
}

function judgeChange(feature: Feature, finished: FinishedChange, limits: Limits): Action[] {
  const { taskId, change, auto } = finished;
  const results = change.checks ?? [];
  const verdict = selfPass({
    changed: change.status === "changed",
    results,
    autoApprove: auto,
    keepsGate: humanSignsAt(feature, Gate.CHANGE),
    held: change.held ?? [],
  });
  const passedBy: DecisionSource | null = verdict.ground;
  const why =
    passedBy === DecisionSource.FLOW
      ? `the ${feature.flow} flow keeps no change gate`
      : verdict.reason;
  if (passedBy === null || !verdict.pass) {
    const text = changeText(change, why);
    const editable = SQUAD_SLIPS[feature.squad].gateData(null);
    return [new AskHuman({ gate: Gate.CHANGE, text, taskId, editable })];
  }
  passWithoutHuman(feature, { gate: Gate.CHANGE, taskId, reason: why, passedBy: passedBy });
  const names = results.map((check) => check.name).join(", ");
  const said = passedBy === DecisionSource.CHECKS ? `checks passed (${names})` : why;
  const note = `change (task ${taskId}): ${said}; the gate passed on its own`;
  return [new Notify(note), ...changeApproved(feature, taskId, limits)];
}

function onChangeApproved(
  feature: Feature,
  payload: Payloads["approved"],
  limits: Limits,
): Action[] {
  return changeApproved(feature, namedTaskId(feature, payload), limits);
}

function changeApproved(feature: Feature, taskId: string, limits: Limits): Action[] {
  const plan = planOf(feature);
  const change = feature.changes.get(taskId);
  if (change === undefined) {
    throw new Error(`feature ${feature.id}: task ${taskId} has no change to approve`);
  }
  feature.doneTasks.add(taskId);
  const shippedAs = feature.shipped.has(taskId) ? `${taskId} (fix ${feature.fixRound})` : taskId;
  feature.shipped.set(shippedAs, change);
  if (feature.doneTasks.size < plan.tasks.length) return dispatchReady(feature);
  if (!(feature.steps.has("qa") || feature.steps.has("security"))) return askDone(feature, limits);
  feature.state = State.STAGING;
  return [new BringUpStaging()];
}

function onChangeRejected(feature: Feature, payload: Payloads["rejected"]): Action[] {
  const taskId = namedTaskId(feature, payload);
  const task = taskOf(feature, taskId);
  feature.changes.delete(taskId);
  feature.checkRounds.delete(taskId);
  const instruction = `Rework. Lead feedback: ${payload.reason}`;
  return [new RunAgent({ role: task.role, instruction, taskId, undoFirst: true })];
}

function onStagingReady(feature: Feature): Action[] {
  const first = feature.steps.has("qa") ? Role.QUALITY_ASSURANCE : Role.DEVOPS_ENGINEER;
  return review(feature, first);
}

function review(feature: Feature, role: Role): Action[] {
  feature.state = reviewState(role);
  const instruction = reviewText(feature, role) + earlierReviewNotes(feature, role);
  return [new RunAgent({ role, instruction })];
}

interface Blocking {
  role: Role;
  blocking: Finding[];
}

function onReviewDone(feature: Feature, payload: Finished, limits: Limits): Action[] {
  const { role } = payload;
  const report = outputAs<Review>(payload);
  feature.reports.push([role, report]);
  const blocking = report.findings.filter((finding) => isBlocking(finding, limits));
  if (blocking.length === 0) return afterReview(feature, role, limits);
  const stuck = whyNoFixRound(feature, { role, blocking }, limits);
  if (stuck) {
    const note = new Notify(`${stuck}; moving on, the done gate lists them`);
    return [note, ...afterReview(feature, role, limits)];
  }
  return raiseBugs(feature, { role, blocking, report });
}

function whyNoFixRound(feature: Feature, found: Blocking, limits: Limits): string | null {
  const { role, blocking } = found;
  const before = feature.findings.filter((finding) => isBlocking(finding, limits));
  const unchanged =
    feature.fixRound > 0 && feature.findingsBy === role && sameFindingTitles(blocking, before);
  if (unchanged) return `${role}: the last fix round changed none of its findings`;
  if (feature.fixRound >= limits.maxFixRounds) {
    return `${role}: all ${limits.maxFixRounds} fix rounds used`;
  }
  return null;
}

function raiseBugs(feature: Feature, found: Blocking & { report: Review }): Action[] {
  const { role, blocking, report } = found;
  const words = SQUAD_SLIPS[feature.squad];
  feature.findings = words.sentBack(report, blocking);
  feature.findingsBy = role;
  if (!humanSignsAt(feature, Gate.BUGS)) {
    const why = `the ${feature.flow} flow keeps no bugs gate`;
    passWithoutHuman(feature, {
      gate: Gate.BUGS,
      taskId: null,
      reason: why,
      passedBy: DecisionSource.FLOW,
    });
    const said = `bugs: ${why}; fixing ${blocking.length} finding(s)`;
    return [new Notify(said), ...startFixRound(feature)];
  }
  feature.state = State.BUGS_GATE;
  const { text, data } = words.bugs(feature, { role, blocking, report });
  return [new AskHuman({ gate: Gate.BUGS, text, editable: data })];
}

function afterReview(feature: Feature, role: Role, limits: Limits): Action[] {
  if (role === Role.QUALITY_ASSURANCE && feature.steps.has("security")) {
    return review(feature, Role.DEVOPS_ENGINEER);
  }
  return askDone(feature, limits);
}

function bugsAnswer(output: unknown): unknown {
  return isObject(output) ? output.answer : undefined;
}

function onBugsConfirmed(
  feature: Feature,
  payload: Payloads["approved"],
  limits: Limits,
): Action[] {
  const role = feature.findingsBy;
  if (role !== null && bugsAnswer(payload.output) === "accept") {
    return afterReview(feature, role, limits);
  }
  return startFixRound(feature);
}

function startFixRound(feature: Feature): Action[] {
  feature.fixRound += 1;
  feature.humanFixRequest = "";
  if (feature.findings.some((finding) => finding.kind === BugKind.INTEGRATION)) {
    const findings = promptJson(feature.findings);
    return startPlanning(feature, `Plan a joint fix for these integration findings:\n${findings}`);
  }
  const byOwner = Map.groupBy(feature.findings, (finding) => finding.owner);
  feature.plan = new Plan(
    [...byOwner].map(([owner, findings]) =>
      newPlanTask({
        id: `fix${feature.fixRound}-${owner}`,
        role: owner,
        instruction: SQUAD_SLIPS[feature.squad].fixInstruction(promptJson(findings)),
      }),
    ),
  );
  return startExecuting(feature);
}

function onBugsRejected(feature: Feature, payload: Payloads["rejected"]): Action[] {
  if (bugsAnswer(payload.output) === "drop") {
    const where = ` at the ${gateName(Gate.BUGS, feature.squad)}`;
    return decline(feature, { reason: payload.reason || "no reason given", where });
  }
  const role = feature.findingsBy;
  if (role === null) throw new Error(`feature ${feature.id}: no reviewer filed the findings`);
  feature.state = reviewState(role);
  const instruction =
    `Review again. The human disagrees with these findings: ${payload.reason}\n` +
    `${promptJson(feature.findings)}${earlierReviewNotes(feature, role)}`;
  return [new RunAgent({ role, instruction })];
}

function onDoneApproved(feature: Feature): Action[] {
  if (feature.git !== null) {
    feature.state = State.SHIPPING;
    return [new ShipPR()];
  }
  feature.state = State.DEPLOYING;
  return [new Deploy()];
}

function onPrOpened(feature: Feature, payload: Payloads["pr_opened"]): Action[] {
  const { provider, number, url, branch, base } = payload;
  const reopened = feature.mergeRequest !== null;
  const said = feature.mergeRequest?.number === number ? "Pushed the fix to" : "Opened";
  feature.pushedChanges = feature.shipped.size;
  feature.state = State.WAITING_MERGE;
  feature.stopReason = "";
  feature.mergeRequest = {
    provider,
    number,
    ref: prRef(provider, number),
    url,
    state: "open",
    branch,
    base,
    mergedBy: null,
    mergedAt: null,
    mergeCommit: null,
  };
  const label = prLabel(provider, number);
  const note = new Notify(`${said} ${label} (${url}) — waiting for merge into ${base}`);
  return reopened ? [note, new Repushed()] : [note];
}

function startHumanFixRound(feature: Feature, fix: { plan: string; asked: string }): Action[] {
  feature.fixRound += 1;
  feature.findings = [];
  feature.findingsBy = null;
  feature.humanFixRequest = fix.asked;
  return startPlanning(feature, `${fix.plan}:\n${fix.asked}`);
}

function onPrFeedback(feature: Feature, payload: Payloads["pr_feedback"]): Action[] {
  const label = feature.mergeRequest
    ? prLabel(feature.mergeRequest.provider, feature.mergeRequest.number)
    : "the request";
  const plan = `Plan a fix for this review of ${label} by ${payload.author}`;
  return startHumanFixRound(feature, { plan, asked: payload.text });
}

function onPrHealth(feature: Feature, payload: Payloads["pr_health"]): Action[] {
  const before = feature.mergeRequest;
  if (before === null) throw new Error(`feature ${feature.id} has no request to merge`);
  const { head, checks, conflict } = payload;
  feature.mergeRequest = { ...before, head, checks: checks ?? undefined, conflict };
  const label = prLabel(before.provider, before.number);
  const troubles = newTroubles(before, payload, label);
  if (troubles.length > 0) {
    const told = `${troubles.join("; ")}: /fix ${feature.id} starts a fix round (${before.url})`;
    return [new Notify(told)];
  }
  if (before.checks !== "failed" || checks !== "passed") return [];
  return [new Notify(`the checks of ${label} pass now`)];
}

function newTroubles(before: MergeRequest, now: Payloads["pr_health"], label: string): string[] {
  const troubles: string[] = [];
  if (now.checks === "failed" && (before.checks !== "failed" || before.head !== now.head)) {
    troubles.push(`the checks of ${label} failed (${now.failed.join(", ")})`);
  }
  if (now.conflict && !before.conflict) troubles.push(`${label} conflicts with ${before.base}`);
  return troubles;
}

function onPrFailed(feature: Feature, payload: Payloads["pr_failed"]): Action[] {
  feature.state = State.SHIP_FAILED;
  feature.stopReason = payload.reason;
  const told = `PR shipping failed: ${payload.reason} (run /retry ${feature.id} after fixing)`;
  return [new Notify(told)];
}

function onPrRetry(feature: Feature): Action[] {
  feature.state = State.SHIPPING;
  feature.stopReason = "";
  return [new ShipPR()];
}

function onPrMerged(feature: Feature, payload: Payloads["pr_merged"]): Action[] {
  const { mergedBy, mergedAt, mergeCommit } = payload;
  if (feature.mergeRequest !== null) {
    feature.mergeRequest = {
      ...feature.mergeRequest,
      state: "merged",
      mergedBy,
      mergedAt,
      mergeCommit,
    };
  }
  feature.state = State.DEPLOYING;
  const label = feature.mergeRequest
    ? prLabel(feature.mergeRequest.provider, feature.mergeRequest.number)
    : "PR";
  const who = mergedBy ? ` by ${mergedBy}` : "";
  return [new Notify(`${label} merged${who}`), new Deploy(), new DropWorktree()];
}

function onPrClosed(feature: Feature, payload: Payloads["pr_closed"]): Action[] {
  if (feature.mergeRequest !== null)
    feature.mergeRequest = { ...feature.mergeRequest, state: "closed" };
  return decline(feature, { reason: payload.reason || "MR/PR closed without merging" });
}

function onDeployed(feature: Feature): Action[] {
  feature.state = State.DEPLOYED;
  const said = new Notify(
    `${feature.id} is done: approved at the done gate (the deploy itself is yours)`,
  );
  if (feature.git !== null) return [said, new DropUndo()];
  return [said, new DropUndo(), new WriteRecord()];
}

function onDoneRejected(feature: Feature, payload: Payloads["rejected"]): Action[] {
  const { reason, redo } = payload;
  if (redo && reason) {
    const plan = "Plan a fix for what the human asks after seeing the finished change";
    return startHumanFixRound(feature, { plan, asked: reason });
  }
  return decline(feature, { reason: reason || "no reason given", where: " at the done gate" });
}

interface AcceptedEvents {
  [State.NEW]: typeof EventKind.REQUESTED;
  [State.SPEC_DRAFTING]: typeof EventKind.AGENT_FINISHED;
  [State.SPEC_GATE]: typeof EventKind.APPROVED | typeof EventKind.REJECTED;
  [State.PLANNING]: typeof EventKind.AGENT_FINISHED;
  [State.PLAN_GATE]: typeof EventKind.APPROVED | typeof EventKind.REJECTED;
  [State.EXECUTING]:
    | typeof EventKind.AGENT_FINISHED
    | typeof EventKind.APPROVED
    | typeof EventKind.REJECTED;
  [State.STAGING]: typeof EventKind.STAGING_READY;
  [State.QA]: typeof EventKind.AGENT_FINISHED;
  [State.SECURITY]: typeof EventKind.AGENT_FINISHED;
  [State.BUGS_GATE]: typeof EventKind.APPROVED | typeof EventKind.REJECTED;
  [State.DONE_GATE]: typeof EventKind.APPROVED | typeof EventKind.REJECTED;
  [State.SHIPPING]: typeof EventKind.PR_OPENED | typeof EventKind.PR_FAILED;
  [State.SHIP_FAILED]: typeof EventKind.PR_RETRY;
  [State.WAITING_MERGE]:
    | typeof EventKind.PR_MERGED
    | typeof EventKind.PR_CLOSED
    | typeof EventKind.PR_FEEDBACK
    | typeof EventKind.PR_HEALTH;
  [State.DEPLOYING]: typeof EventKind.DEPLOYED;
  [State.DEPLOYED]: never;
  [State.HALTED]: typeof EventKind.RETRY;
  [State.DECLINED]: never;
}

type Handlers = { readonly [S in State]: { readonly [K in AcceptedEvents[S]]: Handler<K> } };

type HandlersByKind = { readonly [K in EventKind]?: Handler<K> };

const HANDLERS: Handlers = {
  [State.NEW]: { [EventKind.REQUESTED]: onRequested },
  [State.SPEC_DRAFTING]: { [EventKind.AGENT_FINISHED]: onSpecDone },
  [State.SPEC_GATE]: {
    [EventKind.APPROVED]: onSpecApproved,
    [EventKind.REJECTED]: onSpecRejected,
  },
  [State.PLANNING]: { [EventKind.AGENT_FINISHED]: onPlanDone },
  [State.PLAN_GATE]: {
    [EventKind.APPROVED]: onPlanApproved,
    [EventKind.REJECTED]: onPlanRejected,
  },
  [State.EXECUTING]: {
    [EventKind.AGENT_FINISHED]: onChangeDone,
    [EventKind.APPROVED]: onChangeApproved,
    [EventKind.REJECTED]: onChangeRejected,
  },
  [State.STAGING]: { [EventKind.STAGING_READY]: onStagingReady },
  [State.QA]: { [EventKind.AGENT_FINISHED]: onReviewDone },
  [State.SECURITY]: { [EventKind.AGENT_FINISHED]: onReviewDone },
  [State.BUGS_GATE]: {
    [EventKind.APPROVED]: onBugsConfirmed,
    [EventKind.REJECTED]: onBugsRejected,
  },
  [State.DONE_GATE]: {
    [EventKind.APPROVED]: onDoneApproved,
    [EventKind.REJECTED]: onDoneRejected,
  },
  [State.SHIPPING]: {
    [EventKind.PR_OPENED]: onPrOpened,
    [EventKind.PR_FAILED]: onPrFailed,
  },
  [State.SHIP_FAILED]: { [EventKind.PR_RETRY]: onPrRetry },
  [State.WAITING_MERGE]: {
    [EventKind.PR_MERGED]: onPrMerged,
    [EventKind.PR_CLOSED]: onPrClosed,
    [EventKind.PR_FEEDBACK]: onPrFeedback,
    [EventKind.PR_HEALTH]: onPrHealth,
  },
  [State.DEPLOYING]: { [EventKind.DEPLOYED]: onDeployed },
  [State.DEPLOYED]: {},
  [State.HALTED]: { [EventKind.RETRY]: onRetry },
  [State.DECLINED]: {},
};

function handlerFor<K extends EventKind>(state: State, kind: K): Handler<K> | undefined {
  const byKind: HandlersByKind = HANDLERS[state];
  return byKind[kind];
}
