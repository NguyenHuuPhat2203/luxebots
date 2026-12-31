import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { Meter } from "../brains/meter.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { Canvas } from "../chat/canvas.ts";
import {
  CODER_ROLES,
  type Effort,
  FEATURE_ID_BYTES,
  type Role,
  type Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import { type CheckResult, checksFileIn, type Flow } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { Settings } from "../core/settings.ts";
import type { SquadKind } from "../core/wire.ts";
import type { Memory } from "../memory/index.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import { TaskUndo } from "../repo/undo.ts";
import { isAbort, Lock, sleep as realSleep, type Slots, type TaskHandle } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { RepoBot } from "./bot.ts";
import { Conductor, taskHolder } from "./conductor.ts";
import { MemoryFeed } from "./feed.ts";
import { Finish } from "./finish.ts";
import type { Humans } from "./ports.ts";
import { AgentRunner, type AgentWorkplace, type ChecksRun, cutOff, type Sleep } from "./runner.ts";
import { Shipping } from "./ship.ts";
import { featureTitle, undoneText } from "./slips.ts";
import {
  type Action,
  DEFAULT_LIMITS,
  EventKind,
  Feature,
  type FeatureEvent,
  FROZEN_WHILE_OFF,
  Gate,
  holding,
  type IssueRef,
  inFlight,
  isOpen,
  type Limits,
  newEvent,
  type Payloads,
  payloadOf,
  type RunAgent,
  State,
  step,
  type WaitingGate,
  waitingGates,
} from "./state.ts";
import { type EventStore, FeatureChats, type FeatureSpan } from "./store.ts";

const STOPPED_REASON = "stopped by the human";
const DEFAULT_FLOW = "default";

function deepCopy<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Map) {
    return new Map([...value].map(([key, entry]) => [deepCopy(key), deepCopy(entry)])) as T;
  }
  if (value instanceof Set) return new Set([...value].map(deepCopy)) as T;
  if (Array.isArray(value)) return value.map(deepCopy) as T;
  const copy = Object.create(Object.getPrototypeOf(value));
  for (const [key, entry] of Object.entries(value)) copy[key] = deepCopy(entry);
  return copy;
}

interface OrchestratorOptions {
  limits?: Limits;
  slots?: Slots;
  meter?: Meter;
  onTrace?:
    | ((featureId: string, role: Role, event: TraceEvent, taskId: string | null) => void)
    | null;
  onState?: ((feature: Feature, event: FeatureEvent) => void) | null;
  settings: Settings;
  background?: Background;
  roster: Roster;
  links?: FeatureChats;
  shots?: string | null;
  memory?: Memory | null;
  canvas?: Pick<Canvas, "tool"> | null;
  journal?: Pick<NotesJournal, "sync"> | null;
  companyServer?: boolean;
  sleep?: Sleep;
  editorKit?: (chat: string) => Toolkit | null;
  trust?: Trust | null;
  git?: GitConfig | null;
  secrets?: () => Readonly<Record<string, string>>;
  now?: () => number;
}

interface StartOptions {
  model?: string | null;
  effort?: Effort | null;
  bypass?: boolean;
  chat?: string;
  editor?: boolean;
  flow?: string;
  issue?: IssueRef;
  squad?: SquadKind;
}

interface DecideOptions {
  reason?: string;
  expectedGate?: WaitingGate;
  chat?: string;
  editor?: boolean;
  output?: Json;
}

interface OrchestratorDependencies extends OrchestratorOptions {
  store: EventStore;
  brain: Brain;
  sessions: SessionStore;
  human: Humans;
  repo: string | null;
  limits: Limits;
  links: FeatureChats;
  sleep: Sleep;
}

interface CachedFeature {
  eventCount: number;
  lastEventId: number;
  feature: Feature;
}

interface RunStop {
  runId: string;
  controller: AbortController;
}

export interface GateAnswer extends WaitingGate {
  readonly approved: boolean;
}

const RESEARCH_NOT_HERE = "a research squad runs commands on this machine: not on a company server";
const RESEARCH_UNTRUSTED = "a research squad runs commands in this folder: /trust on first";

export const FLOWS_OFF = "the feature flow is off: turn it on with /settings flows on";

const actionName = (action: Action): string =>
  action.kind === "run_agent" ? action.role : action.kind;

function answeredGate(
  feature: Readonly<Feature>,
  requested: DecideOptions["expectedGate"],
): WaitingGate | null {
  const waiting = waitingGates(feature);
  if (!requested) return waiting[0] ?? null;
  const isWaiting = waiting.some(
    ({ gate, taskId }) => gate === requested.gate && taskId === requested.taskId,
  );
  return isWaiting ? requested : null;
}

export class Orchestrator {
  readonly background: Background;
  readonly shots: string | null;
  readonly conductor: Conductor;
  readonly shipping: Shipping;
  readonly bot: RepoBot;

  readonly companyServer: boolean;

  private readonly dependencies: OrchestratorDependencies;
  private readonly runner: AgentRunner;
  private readonly locks = new Map<string, Lock>();
  private readonly heldWhileOff = new Map<string, Action[]>();
  private readonly memoryFeed: MemoryFeed | null;
  private readonly finish: Finish;
  private readonly jobs = new Map<string, Set<TaskHandle<void>>>();
  private readonly runStops = new Map<string, Map<string, AbortController>>();
  private readonly cache = new Map<string, CachedFeature>();
  private readonly notify = (featureId: string, text: string): Promise<void> =>
    this.dependencies.human.notify(featureId, text);
  private readonly readFeature = (featureId: string): Readonly<Feature> => this.feature(featureId);
  private readonly readFeatures = (): Readonly<Feature>[] => this.features();

  constructor(
    store: EventStore,
    brain: Brain,
    sessions: SessionStore,
    human: Humans,
    repo: string | null,
    options: OrchestratorOptions,
  ) {
    this.dependencies = {
      ...options,
      store,
      brain,
      sessions,
      human,
      repo,
      limits: options.limits ?? DEFAULT_LIMITS,
      links: options.links ?? new FeatureChats(),
      sleep: options.sleep ?? realSleep,
    };
    this.companyServer = options.companyServer ?? false;
    this.background = options.background ?? new Background();
    this.shots = options.shots ?? null;
    this.conductor = new Conductor({ off: this.companyServer, now: options.now });
    this.memoryFeed = options.memory ? new MemoryFeed(options.memory) : null;
    this.finish = new Finish({
      repo,
      limits: this.dependencies.limits,
      isCompanyServer: this.companyServer,
      secrets: this.dependencies.secrets,
      notify: this.notify,
    });
    this.runner = this.createRunner();
    this.shipping = this.createShipping();
    this.bot = this.createBot();
  }

  private createRunner(): AgentRunner {
    const { human, repo, links, memory, onTrace, journal, sleep, ...rest } = this.dependencies;
    return new AgentRunner({
      refusal: rest.trust?.refusal ?? checks.NEVER_REFUSED,
      brain: rest.brain,
      sessions: rest.sessions,
      roster: rest.roster,
      settings: rest.settings,
      memory: memory ?? null,
      canvas: rest.canvas,
      journal: journal ?? null,
      links,
      repo,
      conductor: this.conductor,
      limits: rest.limits,
      slots: rest.slots,
      meter: rest.meter,
      shots: this.shots,
      isCompanyServer: this.companyServer,
      notify: this.notify,
      job: (featureId: string, job: checks.JobUpdate): void => human.job(featureId, job),
      feature: this.readFeature,
      onTrace: onTrace ?? null,
      sleep,
      now: rest.now,
      editorKit: rest.editorKit,
      place: async (featureId: string, signal?: AbortSignal): Promise<AgentWorkplace> => {
        const place = this.workplace(this.feature(featureId));
        if (place.isOwnWorktree) await this.shipping.worktree(featureId, signal);
        return place;
      },
    });
  }

  private createShipping(): Shipping {
    const { git, limits, sleep, now, trust } = this.dependencies;
    return new Shipping({
      git: this.companyServer ? null : (git ?? null),
      repo: this.companyServer ? null : this.dependencies.repo,
      feature: this.readFeature,
      features: this.readFeatures,
      notify: this.notify,
      record: (feature: Readonly<Feature>, folder: string): Promise<void> =>
        this.finish.writeRecord(feature, folder),
      limits,
      sleep,
      now,
      trust: trust ?? null,
      secrets: this.dependencies.secrets,
    });
  }

  private createBot(): RepoBot {
    const { git, now, repo } = this.dependencies;
    const hasFile = !this.companyServer && repo !== null;
    return new RepoBot({
      git: this.companyServer ? null : (git ?? null),
      file: hasFile ? path.join(projectDir(repo), "bot.json") : null,
      resolve: (): ReturnType<Shipping["resolvedRemote"]> => this.shipping.resolvedRemote(),
      feature: this.readFeature,
      features: this.readFeatures,
      start: (request: string, issue: IssueRef): Promise<string> =>
        this.startFeature(request, { issue }),
      handle: (event: FeatureEvent): Promise<void> => this.handle(event),
      notify: this.notify,
      now,
    });
  }

  get flowsOn(): boolean {
    return this.dependencies.settings.flowsOn();
  }

  runChecks(repo: string, declared: checks.Checks, run: ChecksRun = {}): Promise<CheckResult[]> {
    return this.runner.runChecks(repo, declared, run);
  }

  featureIds(): string[] {
    return this.dependencies.store.featureIds();
  }

  sessionSnapshot(): (featureId: string, role: Role) => string | null {
    return this.dependencies.sessions.snapshot();
  }

  feature(featureId: string): Readonly<Feature> {
    const { store, limits } = this.dependencies;
    const { count: eventCount, lastId: lastEventId } = store.version(featureId);
    let hit = this.cache.get(featureId);
    if (hit?.eventCount !== eventCount || hit.lastEventId !== lastEventId) {
      const feature = Feature.replay(featureId, store.load(featureId), limits);
      hit = { eventCount, lastEventId, feature };
      this.cache.set(featureId, hit);
    }
    return hit.feature;
  }

  features(): Readonly<Feature>[] {
    return this.featureIds().map((featureId) => this.feature(featureId));
  }

  spans(): Map<string, FeatureSpan> {
    return this.dependencies.store.spans();
  }

  declaredFlows(): Map<string, Flow> {
    const { repo } = this.dependencies;
    const refusal = this.dependencies.trust?.refusal ?? checks.NEVER_REFUSED;
    return repo ? checks.load(repo, { refusal }).flows : new Map();
  }

  async resume(): Promise<number> {
    if (!this.flowsOn) return 0;
    this.rememberAll();
    this.rehold();
    const held = [...this.heldWhileOff];
    this.heldWhileOff.clear();
    const released = await this.resumeHeld(held);
    if (this.companyServer) return released;
    return released + (await this.resumeCutOff(new Set(held.map(([featureId]) => featureId))));
  }

  private async resumeHeld(held: readonly [string, Action[]][]): Promise<number> {
    let started = 0;
    for (const [featureId, actions] of held) {
      const feature = this.feature(featureId);
      if (!isOpen(feature)) continue;
      const names = actions.map(actionName).join(", ");
      await this.dependencies.human.notify(featureId, `continuing: ${names}`);
      for (const action of actions) await this.execute(feature, action);
      started += actions.length;
    }
    return started;
  }

  private async resumeCutOff(resumed: ReadonlySet<string>): Promise<number> {
    let started = 0;
    for (const featureId of this.featureIds()) {
      if (resumed.has(featureId)) continue;
      const actions = inFlight(this.feature(featureId));
      if (actions.length === 0 || this.running(featureId)) continue;
      const names = actions.map(actionName).join(", ");
      await this.dependencies.human.notify(featureId, `picking up after a restart: ${names}`);
      const feature = this.feature(featureId);
      for (const action of actions) {
        await this.execute(feature, action.kind === "run_agent" ? cutOff(action) : action);
      }
      started += actions.length;
    }
    return started;
  }

  private rehold(): void {
    if (this.companyServer) return;
    for (const feature of this.features()) {
      const tasks = holding(feature);
      for (const task of feature.plan?.tasks ?? []) {
        if (!tasks.has(task.id) || !CODER_ROLES.has(task.role)) continue;
        const { cwd, state } = this.workplace(feature);
        const kept = new TaskUndo(path.join(state, "undo", feature.id, task.id), cwd).files();
        const wrote = [...kept, ...(feature.touched.get(task.id) ?? [])];
        if (wrote.length > 0) {
          const holder = taskHolder(feature.id, task.id);
          this.conductor.hold(holder, [...task.files, ...wrote], cwd);
        }
      }
    }
  }

  async handle(event: FeatureEvent): Promise<void> {
    const { featureId } = event;
    let lock = this.locks.get(featureId);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(featureId, lock);
    }
    const { feature, decisionCount, isPlanFed, isRenamed, actions } = await lock.run(async () =>
      this.apply(event),
    );
    this.conductor.settle(featureId, holding(feature));
    this.memoryFeed?.feed(feature, { decisionCount, isPlanFed, isRenamed });
    this.dependencies.onState?.(feature, event);
    for (const action of actions) await this.execute(feature, action);
  }

  private apply(event: FeatureEvent): {
    feature: Feature;
    decisionCount: number;
    isPlanFed: boolean;
    isRenamed: boolean;
    actions: Action[];
  } {
    const { store, limits } = this.dependencies;
    const feature = deepCopy<Feature>(this.feature(event.featureId));
    const decisionCount = feature.decisions.length;
    const isPlanFed = feature.approvedPlan !== null;
    const titleBefore = featureTitle(feature);
    const requestBefore = feature.request;
    const actions = step(feature, event, limits);
    store.append(event);
    const { count: eventCount, lastId: lastEventId } = store.version(event.featureId);
    this.cache.set(event.featureId, { eventCount, lastEventId, feature });
    const isRenamed = featureTitle(feature) !== titleBefore || feature.request !== requestBefore;
    return { feature, decisionCount, isPlanFed, isRenamed, actions };
  }

  rememberAll(): void {
    this.memoryFeed?.rebuild(this.features());
  }

  private workplace(feature: Readonly<Feature>): AgentWorkplace {
    const repo = this.dependencies.repo ?? process.cwd();
    const state = projectDir(repo);
    if (feature.git === null || this.companyServer) {
      return { cwd: repo, state, isOwnWorktree: false };
    }
    return { cwd: this.shipping.dir(feature.id), state, isOwnWorktree: true };
  }

  private requireFlowsOn(): void {
    if (!this.flowsOn) throw new InvalidValueError(FLOWS_OFF);
  }

  private hasFeature(featureId: string): boolean {
    return this.dependencies.store.version(featureId).count > 0;
  }

  private commandedFeature(featureId: string): Readonly<Feature> {
    this.requireFlowsOn();
    if (!this.hasFeature(featureId)) throw new InvalidValueError(`no feature ${featureId}`);
    return this.feature(featureId);
  }

  async retry(featureId: string, reason = ""): Promise<void> {
    const feature = this.commandedFeature(featureId);
    if (feature.state === State.SHIP_FAILED) {
      if (reason)
        throw new InvalidValueError("only its push is tried again: no agent runs to be told that");
      return this.handle(newEvent(featureId, EventKind.PR_RETRY));
    }
    if (feature.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${feature.state}: nothing of it failed`);
    }
    if (feature.stopped.kind !== "halted") {
      throw new InvalidValueError(
        `feature ${featureId} cannot go on (${feature.stopReason}): /delete starts it anew`,
      );
    }
    const payload = { ...(reason && { reason }), ...this.budget() };
    await this.handle(newEvent(featureId, EventKind.RETRY, payload));
    this.rehold();
  }

  async urgent(featureId: string, isUrgent: boolean): Promise<void> {
    const feature = this.commandedFeature(featureId);
    if (!isOpen(feature) && feature.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${feature.state} already`);
    }
    if (feature.urgent !== isUrgent) {
      await this.handle(newEvent(featureId, EventKind.URGENT, { on: isUrgent }));
    }
  }

  private budget(): { budget?: number } {
    const budget = this.dependencies.settings.costLimit();
    return budget === null ? {} : { budget };
  }

  async cancel(featureId: string, reason = ""): Promise<void> {
    const feature = this.commandedFeature(featureId);
    if (feature.state === State.SHIPPING || feature.state === State.WAITING_MERGE) {
      throw new InvalidValueError(
        "cannot cancel a feature with an open MR/PR: close it on the host, that ends the feature",
      );
    }
    if (!isOpen(feature) && feature.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${feature.state} already`);
    }
    await this.stopJobs(featureId);
    this.heldWhileOff.delete(featureId);
    await this.putBack(featureId);
    await this.handle(newEvent(featureId, EventKind.CANCELLED, { reason }));
  }

  private async putBack(featureId: string): Promise<void> {
    if (this.companyServer) return;
    const feature = this.feature(featureId);
    const put: string[] = [];
    const left: string[] = [];
    for (const task of feature.plan?.tasks ?? []) {
      const isUndecided = feature.dispatched.has(task.id) && !feature.doneTasks.has(task.id);
      if (!isUndecided || !CODER_ROLES.has(task.role)) continue;
      const { cwd, state } = this.workplace(feature);
      const kept = new TaskUndo(path.join(state, "undo", feature.id, task.id), cwd);
      if (!feature.changes.has(task.id)) kept.recordAfterRun();
      const undone = kept.restore();
      put.push(...undone.put);
      left.push(...undone.left);
    }
    const said = undoneText({ put, left }, "before");
    if (said) await this.dependencies.human.notify(featureId, `undecided work: ${said}`);
  }

  async pollPRs(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    if (!this.flowsOn) return 0;
    const merged = await this.shipping.poll(async (event) => {
      await this.handle(event);
      if (event.kind === EventKind.PR_HEALTH) {
        await this.autoFixRound(event.featureId, options.signal);
      }
    }, options);
    return merged + (await this.bot.poll(options));
  }

  private async autoFixRound(featureId: string, signal?: AbortSignal): Promise<void> {
    const { mergeRequest: request, fixRound } = this.feature(featureId);
    if (!this.bot.isOn() || !(request?.checks === "failed" || request?.conflict)) return;
    if (fixRound >= this.dependencies.limits.maxFixRounds) return;
    const { human } = this.dependencies;
    await human.notify(featureId, "the repo bot is on: starting a fix round for it");
    try {
      await this.fix(featureId, "", signal);
    } catch (error) {
      if (isAbort(error)) throw error;
      await human.notify(featureId, `the fix round did not start: ${errorText(error)}`);
    }
  }

  async fix(featureId: string, asked = "", signal?: AbortSignal): Promise<void> {
    const feature = this.commandedFeature(featureId);
    if (feature.state !== State.WAITING_MERGE || feature.mergeRequest === null) {
      throw new InvalidValueError(
        `feature ${featureId} is ${feature.state}: only one with an open MR/PR is fixed`,
      );
    }
    const wrong = await this.shipping.requestProblems(feature, signal);
    if (!asked && !wrong) {
      throw new InvalidValueError(
        `nothing is wrong with ${feature.mergeRequest.ref}: say what to fix`,
      );
    }
    const payload = {
      author: asked ? "the human" : "its host",
      text: [asked, wrong].filter(Boolean).join("\n\n"),
      url: feature.mergeRequest.url,
    };
    await this.handle(newEvent(featureId, EventKind.PR_FEEDBACK, payload));
  }

  running(featureId: string): boolean {
    return (this.jobs.get(featureId)?.size ?? 0) > 0;
  }

  chatFeatures(chat: string): Readonly<Feature>[] {
    return this.dependencies.links.featuresOf(chat).map((featureId) => this.feature(featureId));
  }

  private pickFlow(name: string): { flow?: Payloads["requested"]["flow"]; broken: string } {
    let declared: Map<string, Flow> = new Map();
    let broken = "";
    try {
      declared = this.declaredFlows();
    } catch (error) {
      if (!(error instanceof InvalidValueError) || name) throw error;
      broken = `${error.message}; the built-in flow is used`;
    }
    const picked = declared.get(name || DEFAULT_FLOW);
    if (picked === undefined) {
      if (!name) return { broken };
      const names = [...declared.keys()].join(", ") || "none";
      throw new InvalidValueError(`no flow ${JSON.stringify(name)}; the repo declares: ${names}`);
    }
    const flow = { name: name || DEFAULT_FLOW, steps: [...picked.steps], gates: [...picked.gates] };
    return { flow, broken };
  }

  private requireCommandsAllowed(): void {
    if (this.companyServer) throw new InvalidValueError(RESEARCH_NOT_HERE);
    if (this.dependencies.trust?.isTrusted === false) {
      throw new InvalidValueError(RESEARCH_UNTRUSTED);
    }
  }

  private flowFor(squad: SquadKind, name: string): ReturnType<Orchestrator["pickFlow"]> {
    if (squad === "software") return this.pickFlow(name);
    this.requireCommandsAllowed();
    return { broken: "" };
  }

  async startFeature(request: string, options: StartOptions = {}): Promise<string> {
    this.requireFlowsOn();
    const { model = null, effort = null, bypass = false, chat = "", editor = false } = options;
    const { squad = "software" } = options;
    const { flow, broken } = this.flowFor(squad, options.flow ?? "");
    const featureId = randomBytes(FEATURE_ID_BYTES).toString("hex");
    this.dependencies.links.touch(chat, featureId, { editor });
    const payload: Payloads["requested"] = { request, bypass, model, effort, ...this.budget() };
    if (flow) payload.flow = flow;
    if (squad !== "software") payload.squad = squad;
    const git = await this.shipping.snapshot(request, featureId);
    if (git) payload.git = git;
    if (options.issue) payload.issue = options.issue;
    if (broken) await this.dependencies.human.notify(featureId, broken);
    await this.handle(newEvent(featureId, EventKind.REQUESTED, payload));
    return featureId;
  }

  private relink(featureId: string, chat: string | undefined, editor: boolean): void {
    if (this.companyServer) return;
    if (chat === undefined) this.dependencies.links.decidedOnWeb(featureId);
    else this.dependencies.links.touch(chat, featureId, { editor });
  }

  private answerEvent(
    featureId: string,
    gating: WaitingGate,
    approved: boolean,
    options: DecideOptions,
  ): FeatureEvent {
    const { reason = "", output } = options;
    const answer: Payloads["approved"] = { ...gating, reason };
    if (output !== undefined) answer.output = output;
    if (approved) return newEvent(featureId, EventKind.APPROVED, answer);
    const rejection: Payloads["rejected"] = answer;
    if (gating.gate === Gate.DONE && reason.trim()) rejection.redo = true;
    return newEvent(featureId, EventKind.REJECTED, rejection);
  }

  private pinEditedChecks(featureId: string, files: readonly string[]): void {
    if (checksFileIn(files) === null) return;
    const { cwd, isOwnWorktree } = this.workplace(this.feature(featureId));
    this.dependencies.trust?.pin(isOwnWorktree ? cwd : undefined);
  }

  async decide(
    featureId: string,
    approved: boolean,
    options: DecideOptions = {},
  ): Promise<GateAnswer | null> {
    this.requireFlowsOn();
    const { expectedGate: answeredAt, chat, editor = false } = options;
    const gating = answeredGate(this.feature(featureId), answeredAt);
    if (gating === null) return null;
    const { gate, taskId } = gating;
    this.relink(featureId, chat, editor);
    const event = this.answerEvent(featureId, gating, approved, options);
    const files = taskId ? (this.feature(featureId).changes.get(taskId)?.files ?? []) : [];
    await this.handle(event);
    if (approved && gate === Gate.CHANGE) this.pinEditedChecks(featureId, files);
    return { gate, taskId, approved };
  }

  async startAnew(featureId: string): Promise<boolean> {
    const current = this.hasFeature(featureId) ? this.feature(featureId) : null;
    if (current?.state === State.SHIPPING || current?.state === State.WAITING_MERGE) {
      throw new InvalidValueError(
        "cannot delete a feature with an open MR/PR: close the open MR/PR on remote first, or wait for it to merge",
      );
    }
    await this.stopJobs(featureId);
    this.conductor.settle(featureId, new Set());
    if (current) await this.shipping.drop(current);
    const { store, links } = this.dependencies;
    const first = store.load(featureId).find((event) => event.kind === EventKind.REQUESTED);
    const chat = links.chatOf(featureId);
    const editor = links.editorOf(featureId) !== null;
    this.forget(featureId);
    if (first === undefined) return false;
    if (chat !== null) links.touch(chat, featureId, { editor });
    await this.requestAgain(featureId, first);
    return true;
  }

  private forget(featureId: string): void {
    const { sessions, store, memory } = this.dependencies;
    sessions.clearAll(featureId);
    store.delete(featureId);
    this.heldWhileOff.delete(featureId);
    this.cache.delete(featureId);
    this.dependencies.links.forget(featureId);
    this.finish.dropUndo(featureId);
    memory?.harness.dropFeature(featureId);
  }

  private async requestAgain(featureId: string, first: FeatureEvent): Promise<void> {
    const request = { ...payloadOf(first, EventKind.REQUESTED) };
    delete request.git;
    delete request.budget;
    Object.assign(request, this.budget());
    const git = await this.shipping.snapshot(request.request, featureId);
    if (git) request.git = git;
    await this.handle(newEvent(featureId, EventKind.REQUESTED, request));
  }

  async waitIdle(): Promise<void> {
    await this.background.waitIdle();
  }

  private async stopJobs(featureId: string): Promise<void> {
    const live = (): TaskHandle<void>[] => [...(this.jobs.get(featureId) ?? [])];
    for (let jobs = live(); jobs.length > 0; jobs = live()) {
      for (const job of jobs) job.abort();
      await Promise.allSettled(jobs.map((job) => job.promise));
    }
  }

  private startJob(
    featureId: string,
    job: (signal: AbortSignal) => Promise<void>,
    runStop?: RunStop,
  ): void {
    const handle: TaskHandle<void> = this.background.spawn(async (signal) => {
      try {
        await job(signal);
      } finally {
        this.jobs.get(featureId)?.delete(handle);
        if (runStop) this.forgetRunStop(featureId, runStop);
      }
    });
    let own = this.jobs.get(featureId);
    if (own === undefined) {
      own = new Set();
      this.jobs.set(featureId, own);
    }
    own.add(handle);
    if (runStop) {
      const stops = this.runStops.get(featureId) ?? new Map<string, AbortController>();
      this.runStops.set(featureId, stops);
      stops.set(runStop.runId, runStop.controller);
    }
  }

  private forgetRunStop(featureId: string, runStop: RunStop): void {
    const stops = this.runStops.get(featureId);
    if (stops?.get(runStop.runId) === runStop.controller) stops.delete(runStop.runId);
  }

  stopRun(featureId: string, runId: string): boolean {
    const controller = this.runStops.get(featureId)?.get(runId);
    if (controller === undefined) return false;
    controller.abort();
    return true;
  }

  private startAgent(featureId: string, action: RunAgent): void {
    const runStop = {
      runId: action.taskId ?? String(action.role),
      controller: new AbortController(),
    };
    if (this.runStops.get(featureId)?.has(runStop.runId)) return;
    const stopSignal = runStop.controller.signal;
    this.startJob(
      featureId,
      async (signal) => {
        const { role, taskId } = action;
        let event: FeatureEvent;
        try {
          const either = AbortSignal.any([signal, stopSignal]);
          event = await this.runner.run(featureId, action, either);
        } catch (error) {
          if (!isAbort(error) || signal.aborted || !stopSignal.aborted) throw error;
          const failure = { role, taskId, reason: STOPPED_REASON };
          event = newEvent(featureId, EventKind.AGENT_FAILED, failure);
        }
        this.forgetRunStop(featureId, runStop);
        await this.handle(event);
      },
      runStop,
    );
  }

  private async askHuman(
    featureId: string,
    action: Extract<Action, { kind: "ask_human" }>,
  ): Promise<void> {
    const { memory, human } = this.dependencies;
    const pending = memory?.harness.pendingText(featureId, action.taskId);
    const text = pending ? `${action.text}\n\n${pending}` : action.text;
    await human.ask(featureId, action.gate, text, action.taskId, action.editable);
  }

  private async execute(feature: Readonly<Feature>, action: Action): Promise<void> {
    const featureId = feature.id;
    if (!this.flowsOn && FROZEN_WHILE_OFF[action.kind]) {
      this.heldWhileOff.set(featureId, [...(this.heldWhileOff.get(featureId) ?? []), action]);
      return;
    }
    switch (action.kind) {
      case "run_agent":
        this.startAgent(featureId, action);
        break;
      case "ask_human":
        await this.askHuman(featureId, action);
        break;
      case "staging":
        this.startJob(featureId, () => this.emit(featureId, EventKind.STAGING_READY));
        break;
      case "ship_pr":
        this.startJob(featureId, async (signal) =>
          this.handle(await this.shipping.ship(featureId, signal)),
        );
        break;
      case "deploy":
        this.startJob(featureId, () => this.emit(featureId, EventKind.DEPLOYED));
        break;
      case "notify":
        await this.dependencies.human.notify(featureId, action.text);
        break;
      case "drop_undo":
        this.finish.dropUndo(featureId);
        break;
      case "write_record":
        await this.finish.writeRecord(feature);
        break;
      case "drop_worktree":
        await this.shipping.drop(feature);
        break;
      case "repushed":
        await this.bot.pushed(feature);
        break;
      default: {
        const unreachable: never = action;
        throw new Error(`unhandled action ${JSON.stringify(unreachable)}`);
      }
    }
  }

  private emit(
    featureId: string,
    kind: typeof EventKind.STAGING_READY | typeof EventKind.DEPLOYED,
  ): Promise<void> {
    return this.handle(newEvent(featureId, kind));
  }
}
