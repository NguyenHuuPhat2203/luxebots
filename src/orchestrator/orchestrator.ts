/**
 * Orchestrator service: event in → persist → step → execute actions → events out.
 *
 * Per-feature lock keeps a feature's events ordered; different features run concurrently.
 * Only the gated flow lives here: an agent job is `AgentRunner`, lobby chat is `lobby`,
 * context windows are `context`.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { Meter } from "../brains/meter.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { Canvas } from "../chat/canvas.ts";
import { CODER_ROLES, type Effort, Role, type Toolkit, type TraceEvent } from "../core/domain.ts";
import { type CheckResult, checksFileIn, type Flow } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { Settings } from "../core/settings.ts";
import type { Memory } from "../memory/index.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import { Undo } from "../repo/undo.ts";
import { isAbort, Lock, sleep as realSleep, type Slots } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import { errorText, InvalidValueError, type Json, pyRepr } from "../std/compat.ts";
import { RepoBot } from "./bot.ts";
import { Conductor, taskHolder } from "./conductor.ts";
import { MemoryFeed } from "./feed.ts";
import { Finish } from "./finish.ts";
import type { Humans } from "./ports.ts";
import { AgentRunner, type AgentWorkplace, type ChecksRun, cutOff, type Sleep } from "./runner.ts";
import { Shipping } from "./ship.ts";
import {
  type Action,
  DEFAULT_LIMITS,
  type Event,
  EventKind,
  Feature,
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
  State,
  step,
  waitingGates,
} from "./state.ts";
import { type EventStore, Links } from "./store.ts";

/** Why a feature records an agent run a human stopped alone (`stopRun`). */
const STOPPED = "stopped by the human";

/**
 * Python's `copy.deepcopy` for a feature: Maps, Sets, arrays and plain objects copied, class
 * instances (a `Plan` has methods) keep their prototype. `structuredClone` would drop it.
 */
function cloneFeature<T>(x: T): T {
  if (x === null || typeof x !== "object") return x;
  if (x instanceof Map)
    return new Map([...x].map(([k, v]) => [cloneFeature(k), cloneFeature(v)])) as T;
  if (x instanceof Set) return new Set([...x].map(cloneFeature)) as T;
  if (Array.isArray(x)) return x.map(cloneFeature) as T;
  const out = Object.create(Object.getPrototypeOf(x));
  for (const [k, v] of Object.entries(x)) out[k] = cloneFeature(v);
  return out;
}

interface OrchestratorOptions {
  limits?: Limits;
  /** how many agents work at once, shared by every project of the process; default: no limit */
  slots?: Slots;
  /** the provider's quota, shared by every project of the process; default: its own */
  meter?: Meter;
  onTrace?: ((featureId: string, role: Role, ev: TraceEvent, taskId: string | null) => void) | null;
  /**
   * Called after every event with the feature in its new state, before the actions
   * the event sets off (so a UI sees the state, then what follows from it).
   */
  onState?: ((feature: Feature, event: Event) => void) | null;
  settings: Settings;
  background?: Background;
  roster: Roster;
  links?: Links;
  /** QA's screenshots of the running app go to <shots>/<feature>/; null: QA only reads. */
  shots?: string | null;
  memory?: Memory | null;
  /** Where the figures an agent makes are shown; default: nowhere. */
  canvas?: Pick<Canvas, "tool"> | null;
  /** The auto memory notes, journaled when a feature agent's run ends; null: not kept. */
  journal?: Pick<NotesJournal, "sync"> | null;
  /** Company server (see `Orchestrator.remote`). */
  remote?: boolean;
  /** Waits out an agent's retry back-off and the quota window; a test passes one that does not wait. */
  sleep?: Sleep;
  /** chat -> the tools its editor lends, or null: the server's editor endpoint */
  editorKit?: (chat: string) => Toolkit | null;
  /** Whether the repo's human trusts it (see `Trust`); null: nothing here to trust. */
  trust?: Trust | null;
  /** The owner's git hosts: a feature gets a worktree and a request to merge (see `Shipping`); null: none here. */
  git?: GitConfig | null;
  /** ms since the epoch, for how often merges are looked for; default: the clock */
  now?: () => number;
}

interface StartOptions {
  model?: string | null;
  effort?: Effort | null;
  bypass?: boolean;
  chat?: string;
  editor?: boolean;
  flow?: string;
  /** the issue of a git host it answers (`RepoBot`) */
  issue?: IssueRef;
}

interface DecideOptions {
  reason?: string;
  /** the (gate, task) answered; default the oldest waiting */
  at?: [Gate, string | null];
  /** the chat it was answered in; absent: the web card */
  chat?: string;
  /** the chat's editor lends its tools to the agents this sets off */
  editor?: boolean;
  /** the spec or plan as the human edited it */
  output?: Json;
}

/** What a way into the gated flow answers while `/settings flows` is off. */
export const FLOWS_OFF = "the feature flow is off: turn it on with /settings flows on";

const actionName = (a: Action): string => (a.kind === "run_agent" ? a.role : a.kind);

export class Orchestrator {
  readonly background: Background;
  /** QA's screenshots of the running app go to <shots>/<feature>/; null: QA only reads. */
  readonly shots: string | null;
  /** Which job holds which file of the repo, across the features and the chats (see `Conductor`). */
  readonly conductor: Conductor;

  private readonly settings: Settings;
  private readonly store: EventStore;
  private readonly sessions: SessionStore;
  private readonly human: Humans;
  private readonly repos: Partial<Record<Role, string>>;
  private readonly limits: Limits;
  private readonly onState: OrchestratorOptions["onState"];
  private readonly memory: Memory | null;
  /** Whether the repo's human trusts it; null: nothing here to trust. */
  private readonly trust: Trust | null;
  /**
   * Request origin rules the tools: a feature last started/decided from an editor chat
   * runs its agents with that editor's tools (`links.editor`: feature -> chat;
   * the `editorKit` option: chat -> its Toolkit). Else: built-ins.
   */
  private readonly links: Links;
  private readonly _remote: boolean;
  /** The git side of the features that have one: worktree, push, request to merge (see `Shipping`). */
  readonly shipping: Shipping;
  /** Acts on the comments addressed to `@luxebots` in the repo's issues and on its own requests to merge. */
  readonly bot: RepoBot;
  private readonly runner: AgentRunner;
  private readonly locks = new Map<string, Lock>();
  /** feature -> the actions `execute` was asked for while the flow was off, for `resume()` to run. */
  private readonly frozen = new Map<string, Action[]>();
  /** What the events teach the project's memory (null: it has none). */
  private readonly feed: MemoryFeed | null;
  private readonly finish: Finish;
  /** feature -> the handles of those jobs, so deleting the feature can stop them */
  private readonly jobs = new Map<string, Set<{ abort(): void; promise: Promise<void> }>>();
  /** feature -> run id (its task's id, else its role) -> what stops that one agent run alone */
  private readonly halts = new Map<string, Map<string, AbortController>>();
  /**
   * feature -> (the store's mark when it was built, its state): replayed only when the
   * log has moved past what this process has seen.
   */
  private readonly _features = new Map<string, [[number, number], Feature]>();

  constructor(
    store: EventStore,
    brain: Brain,
    sessions: SessionStore,
    human: Humans,
    repos: Partial<Record<Role, string>>,
    opts: OrchestratorOptions,
  ) {
    this.settings = opts.settings;
    this.store = store;
    this.memory = opts.memory ?? null;
    this.feed = this.memory === null ? null : new MemoryFeed(this.memory);
    this.trust = opts.trust ?? null;
    this.sessions = sessions;
    this.human = human;
    this.repos = repos;
    this.limits = opts.limits ?? DEFAULT_LIMITS;
    this.onState = opts.onState ?? null;
    this._remote = opts.remote ?? false;
    this.finish = new Finish({
      repos,
      limits: this.limits,
      remote: this._remote,
      notify: (fid, text) => human.notify(fid, text),
    });
    const sleep = opts.sleep ?? realSleep;
    this.background = opts.background ?? new Background();
    this.links = opts.links ?? new Links();
    this.shots = opts.shots ?? null;
    this.conductor = new Conductor({ off: this._remote, now: opts.now });
    this.runner = new AgentRunner({
      brain,
      sessions,
      roster: opts.roster,
      settings: opts.settings,
      memory: this.memory,
      canvas: opts.canvas,
      journal: opts.journal ?? null,
      links: this.links,
      repos,
      conductor: this.conductor,
      limits: this.limits,
      slots: opts.slots,
      meter: opts.meter,
      shots: this.shots,
      remote: this._remote,
      notify: (fid, text) => human.notify(fid, text),
      job: (fid, j) => human.job(fid, j),
      feature: (fid) => this.feature(fid),
      onTrace: opts.onTrace ?? null,
      sleep: opts.sleep,
      now: opts.now,
      editorKit: opts.editorKit,
      place: async (fid, role, signal) => {
        const place = this.where(this.feature(fid), role);
        if (place.own) await this.shipping.worktree(fid, signal);
        return place;
      },
    });
    const repo = this.mainRepo();
    this.shipping = new Shipping({
      git: this._remote ? null : (opts.git ?? null),
      repo: this._remote ? null : repo,
      feature: (fid) => this.feature(fid),
      features: () => this.features(),
      notify: (fid, text) => human.notify(fid, text),
      record: (f, dir) => this.finish.writeRecord(f, dir),
      limits: this.limits,
      sleep,
      now: opts.now,
      trust: this.trust,
    });
    this.bot = new RepoBot({
      git: this._remote ? null : (opts.git ?? null),
      file: this._remote || repo === null ? null : path.join(projectDir(repo), "bot.json"),
      resolve: () => this.shipping.resolved(),
      features: () => this.features(),
      start: (request, issue) => this.startFeature(request, { issue }),
      handle: (event) => this.handle(event),
      notify: (fid, text) => human.notify(fid, text),
      now: opts.now,
    });
  }

  /** Whether the gated flow is on (`/settings flows`), read live. */
  get flowsOn(): boolean {
    return this.settings.flowsOn();
  }

  /**
   * Company server: a feature keeps the editor chat that started it, wherever its
   * gates are answered (there are no built-ins to move to).
   */
  get remote(): boolean {
    return this._remote;
  }

  /**
   * The repo's declared checks, one run at a time in the whole project (a coder's change
   * and the lobby developer's turn share it); `report` hears of each as a job. A red run while
   * another job was writing is run again once it has stopped (see `AgentRunner.runChecks`).
   */
  runChecks(repo: string, declared: checks.Checks, run: ChecksRun = {}): Promise<CheckResult[]> {
    return this.runner.runChecks(repo, declared, run);
  }

  /** The id of every feature of this project, oldest first. */
  featureIds(): string[] {
    return this.store.featureIds();
  }

  /** The provider session the feature's agent of `role` resumes, or null. */
  session(featureId: string, role: Role): string | null {
    return this.sessions.get(featureId, role);
  }

  /**
   * The feature's state as its log says. Shared, not copied: `Readonly` says what the
   * callers may do (`handle` steps a copy and keeps that).
   */
  feature(featureId: string): Readonly<Feature> {
    const mark = this.store.mark(featureId);
    let hit = this._features.get(featureId);
    if (hit === undefined || hit[0][0] !== mark[0] || hit[0][1] !== mark[1]) {
      const f = Feature.replay(featureId, this.store.load(featureId), this.limits);
      hit = [mark, f];
      this._features.set(featureId, hit);
    }
    return hit[1];
  }

  /** Every feature of this project, oldest first. */
  features(): Readonly<Feature>[] {
    return this.store.featureIds().map((fid) => this.feature(fid));
  }

  /** Feature -> when its first and its last event were logged (epoch seconds). */
  spans(): Map<string, [number, number]> {
    return this.store.spans();
  }

  /** The flows this project's repo declares; a broken file raises ValueError. */
  declaredFlows(): Map<string, Flow> {
    const repo = this.repos[Role.TECH_LEAD];
    return repo ? checks.load(repo).flows : new Map();
  }

  /**
   * Start again the work a stopped process left unanswered (an agent run, staging, a
   * deploy) -> how many jobs. For when the process starts; a feature with work in
   * flight here is left alone. An agent is told it was cut off: its session is as its
   * last finished turn left it, and what it wrote since is still on disk. Not on a
   * company server: its agents work with an editor's tools, gone with the connection.
   * Also when `/settings flows on` turns the flow back on: the actions held while it was
   * off run first, even with a job in flight, and on a company server too.
   */
  async resume(): Promise<number> {
    if (!this.settings.flowsOn()) return 0; // frozen while the flow is off
    this.rememberAll();
    this.rehold();
    let started = 0;
    // What was asked while the flow was off, whether or not the feature has a job running:
    // the log alone cannot say it (a job in flight still counts it as dispatched).
    const held = [...this.frozen];
    this.frozen.clear();
    for (const [fid, actions] of held) {
      const feature = this.feature(fid);
      if (!isOpen(feature)) continue;
      await this.human.notify(fid, `continuing: ${actions.map(actionName).join(", ")}`);
      for (const a of actions) await this.execute(feature, a);
      started += actions.length;
    }
    for (const fid of this._remote ? [] : this.store.featureIds()) {
      if (held.some(([id]) => id === fid)) continue;
      // A feature that ended has nothing in flight; one whose log cannot be replayed is halted by `feature`.
      const actions = inFlight(this.feature(fid));
      if (actions.length === 0 || this.running(fid)) continue;
      await this.human.notify(
        fid,
        `picking up after a restart: ${actions.map(actionName).join(", ")}`,
      );
      const feature = this.feature(fid);
      for (const a of actions) await this.execute(feature, a.kind === "run_agent" ? cutOff(a) : a);
      started += actions.length;
    }
    return started;
  }

  /**
   * The tasks whose change was not decided hold again what they wrote before the process
   * stopped (their kept files, what their runs reported) and what they declared: the conductor
   * keeps its holds in memory. A task that never ran holds nothing until it starts again.
   */
  private rehold(): void {
    if (this._remote) return;
    for (const f of this.features()) {
      const tasks = holding(f);
      for (const t of f.plan?.tasks ?? []) {
        if (!tasks.has(t.id) || !CODER_ROLES.has(t.role)) continue;
        const { cwd, state } = this.where(f, t.role);
        const kept = new Undo(path.join(state, "undo", f.id, t.id), cwd).files();
        const wrote = [...kept, ...(f.touched.get(t.id) ?? [])];
        if (wrote.length > 0)
          this.conductor.hold(taskHolder(f.id, t.id), [...t.files, ...wrote], cwd);
      }
    }
  }

  async handle(event: Event): Promise<void> {
    const fid = event.featureId;
    let lock = this.locks.get(fid);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(fid, lock);
    }
    const { feature, before, planned, actions } = await lock.run(async () => {
      // A copy: the cached state may be in the hands of a reader right now.
      const feature = cloneFeature(this.feature(fid));
      const before = feature.decisions.length;
      const planned = feature.planned !== null;
      // Step first: an event the state machine refuses (a hand-edited spec of the wrong
      // type) is thrown to the caller and never written, or no replay of the log could pass it.
      const actions = step(feature, event, this.limits);
      this.store.append(event);
      this._features.set(fid, [this.store.mark(fid), feature]);
      return { feature, before, planned, actions };
    });
    this.conductor.settle(fid, holding(feature)); // a change decided, or the feature moved on: its files go back
    this.feed?.feed(feature, { before, planned });
    if (this.onState) this.onState(feature, event);
    for (const action of actions) await this.execute(feature, action);
  }

  /** Rebuild the memory from the event log, once (see `MemoryFeed.rebuild`). */
  rememberAll(): void {
    this.feed?.rebuild(this.features());
  }

  private mainRepo(): string | null {
    return this.repos[Role.TECH_LEAD] ?? Object.values(this.repos)[0] ?? null;
  }

  /**
   * Where an agent of `f` works (see `Place`): the feature's own worktree when it has a git
   * side, else the role's repo. Its undo is kept under the repo's project either way.
   */
  private where(f: Readonly<Feature>, role: Role): AgentWorkplace {
    const repo = this.repos[role] ?? process.cwd();
    if (f.git === null || this._remote) return { cwd: repo, state: projectDir(repo), own: false };
    const state = projectDir(this.mainRepo() ?? repo);
    return { cwd: this.shipping.dir(f.id), state, own: true };
  }

  /** The feature a human's command names; a `ValueError` when there is none, or the flow is off. */
  private named(featureId: string): Readonly<Feature> {
    if (!this.settings.flowsOn()) throw new InvalidValueError(FLOWS_OFF);
    if (!this.store.featureIds().includes(featureId)) {
      throw new InvalidValueError(`no feature ${featureId}`);
    }
    return this.feature(featureId);
  }

  /**
   * Start again what stopped a feature: the runs that failed of one that halted (what finished
   * meanwhile is kept, one over its cost limit may spend that much again, and `reason` is told to
   * the agents that start), the push or the request of one that failed to ship. A `ValueError` when
   * nothing of it can be retried.
   */
  async retry(featureId: string, reason = ""): Promise<void> {
    const f = this.named(featureId);
    if (f.state === State.SHIP_FAILED) {
      if (reason)
        throw new InvalidValueError("only its push is tried again: no agent runs to be told that");
      return this.handle(newEvent(featureId, EventKind.PR_RETRY));
    }
    if (f.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${f.state}: nothing of it failed`);
    }
    if (f.stopped === null) {
      throw new InvalidValueError(
        `feature ${featureId} cannot go on (${f.halted}): /delete starts it anew`,
      );
    }
    const payload = { ...(reason && { reason }), ...this.budget() };
    await this.handle(newEvent(featureId, EventKind.RETRY, payload));
    this.rehold(); // a halted feature held no file: what its undecided tasks wrote is theirs again
  }

  /**
   * Puts the feature's agents ahead of the other features' in the line for a place to work
   * (`/settings parallel`), or back in turn. A `ValueError` when it is over.
   */
  async urgent(featureId: string, on: boolean): Promise<void> {
    const f = this.named(featureId);
    if (!isOpen(f) && f.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${f.state} already`);
    }
    if (f.urgent !== on) await this.handle(newEvent(featureId, EventKind.URGENT, { on }));
  }

  /** What a feature may cost, for its log: a later `/settings cost` must not change how it replays. */
  private budget(): { budget?: number } {
    const budget = this.settings.costLimit();
    return budget === null ? {} : { budget };
  }

  /**
   * End a feature where it is (`declined`): its agents are stopped, and what its undecided tasks
   * wrote is put back (its approved changes stay, unless they are in a worktree of its own, which
   * goes). A `ValueError` when it is over, or its request to merge is open: that one is closed on
   * its host.
   */
  async cancel(featureId: string, reason = ""): Promise<void> {
    const f = this.named(featureId);
    if (f.state === State.SHIPPING || f.state === State.WAITING_MERGE) {
      throw new InvalidValueError(
        "cannot cancel a feature with an open MR/PR: close it on the host, that ends the feature",
      );
    }
    if (!isOpen(f) && f.state !== State.HALTED) {
      throw new InvalidValueError(`feature ${featureId} is ${f.state} already`);
    }
    await this.stopJobs(featureId);
    this.frozen.delete(featureId);
    await this.putBack(featureId);
    await this.handle(newEvent(featureId, EventKind.CANCELLED, { reason }));
  }

  /** The files the feature's undecided tasks wrote, back as they were before each (said). */
  private async putBack(featureId: string): Promise<void> {
    if (this._remote) return;
    const f = this.feature(featureId);
    const put: string[] = [];
    const left: string[] = [];
    for (const t of f.plan?.tasks ?? []) {
      if (!f.dispatched.has(t.id) || f.doneTasks.has(t.id) || !CODER_ROLES.has(t.role)) continue;
      const { cwd, state } = this.where(f, t.role);
      const kept = new Undo(path.join(state, "undo", f.id, t.id), cwd);
      // cut off mid-run: what is there now is what it left (a finished run sealed its own)
      if (!f.changes.has(t.id)) kept.seal();
      const done = kept.restore();
      put.push(...done.put);
      left.push(...done.left);
    }
    const said = [
      ...(put.length > 0 ? [`${put.join(", ")} put back as before`] : []),
      ...(left.length > 0 ? [`${left.join(", ")} left as is (changed after the coder's run)`] : []),
    ];
    if (said.length > 0) await this.human.notify(featureId, `undecided work: ${said.join("; ")}`);
  }

  /**
   * Look for the merge of every feature that waits for one (see `Shipping.poll`) -> how many
   * were merged or closed. `force`: now, whatever the poll interval. Nothing while the flow is off.
   * With the repo bot on, a request whose CI failed or that conflicts starts a fix round by
   * itself, as long as `max_fix_rounds` are not used up.
   */
  async pollPRs(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    if (!this.settings.flowsOn()) return 0;
    const merged = await this.shipping.poll(async (event) => {
      await this.handle(event);
      if (event.kind === EventKind.PR_HEALTH) await this.fixUnasked(event.featureId, opts.signal);
    }, opts);
    return merged + (await this.bot.poll(opts));
  }

  private async fixUnasked(featureId: string, signal?: AbortSignal): Promise<void> {
    const { pr, fixRound } = this.feature(featureId);
    if (!this.bot.on() || !(pr?.checks === "failed" || pr?.conflict)) return;
    if (fixRound >= this.limits.maxFixRounds) return; // said already, with `/fix`
    await this.human.notify(featureId, "the repo bot is on: starting a fix round for it");
    try {
      await this.fix(featureId, "", signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      await this.human.notify(featureId, `the fix round did not start: ${errorText(e)}`);
    }
  }

  /**
   * A fix round on a feature whose request to merge is open: for what the human says (`asked`),
   * and for what is wrong with the request itself (its CI, its conflicts: `Shipping.trouble`).
   * The same branch is pushed after the done gate. A `ValueError` when the feature waits for no
   * merge, or nothing is asked and nothing is wrong.
   */
  async fix(featureId: string, asked = "", signal?: AbortSignal): Promise<void> {
    const f = this.named(featureId);
    if (f.state !== State.WAITING_MERGE || f.pr === null) {
      throw new InvalidValueError(
        `feature ${featureId} is ${f.state}: only one with an open MR/PR is fixed`,
      );
    }
    const wrong = await this.shipping.trouble(f, signal);
    if (!asked && !wrong) {
      throw new InvalidValueError(`nothing is wrong with ${f.pr.ref}: say what to fix`);
    }
    const payload = {
      author: asked ? "the human" : "its host",
      text: [asked, wrong].filter(Boolean).join("\n\n"),
      url: f.pr.url,
    };
    await this.handle(newEvent(featureId, EventKind.PR_FEEDBACK, payload));
  }

  /**
   * An agent, staging or deploy job of this feature is in flight in this process (after a
   * restart: once `resume` has started its cut-off work again).
   */
  running(featureId: string): boolean {
    return (this.jobs.get(featureId)?.size ?? 0) > 0;
  }

  /** The chat's features, latest touched first; a chat with none: every feature, newest first. */
  chatFeatures(chat: string): Readonly<Feature>[] {
    const mine = this.links.features(chat);
    const ids = mine.length > 0 ? mine : [...this.store.featureIds()].reverse();
    return ids.map((fid) => this.feature(fid));
  }

  /**
   * Enter the gated flow. Returns the new feature id (random hex, no prefix).
   * `chat` = the chat that asked; `editor`: it is an editor lending its tools; `flow` =
   * one of the repo's flows by name (ValueError when it declares none by that name).
   * None named: the repo's `default` flow when it declares one, else the built-in.
   * The flow is written into the feature's first event: a later edit of the file does
   * not move a feature that is already running.
   */
  async startFeature(request: string, opts: StartOptions = {}): Promise<string> {
    if (!this.settings.flowsOn()) throw new InvalidValueError(FLOWS_OFF);
    const { model = null, effort = null, bypass = false, chat = "", editor = false } = opts;
    const flow = opts.flow ?? "";
    let declared: Map<string, Flow>;
    let broken = "";
    try {
      declared = this.declaredFlows();
    } catch (e) {
      if (!(e instanceof InvalidValueError)) throw e;
      if (flow) throw e;
      declared = new Map();
      broken = `${e.message}; the built-in flow is used`;
    }
    const picked = declared.get(flow || "default");
    if (flow && picked === undefined) {
      throw new InvalidValueError(
        `no flow ${pyRepr(flow)}; the repo declares: ${[...declared.keys()].join(", ") || "none"}`,
      );
    }
    const fid = randomBytes(4).toString("hex");
    this.links.touch(chat, fid, editor);
    const payload: Payloads["requested"] = {
      request,
      bypass,
      model,
      effort,
      ...this.budget(),
    };
    if (picked) {
      payload.flow = {
        name: flow || "default",
        steps: [...picked.steps],
        gates: [...picked.gates],
      };
    }
    const git = await this.shipping.snapshot(request, fid);
    if (git) payload.git = git;
    if (opts.issue) payload.issue = opts.issue;
    if (broken) await this.human.notify(fid, broken);
    await this.handle(newEvent(fid, EventKind.REQUESTED, payload));
    return fid;
  }

  /**
   * A human's answer to a gate -> what was decided ("plan approved"), or null when
   * the feature does not wait there. `at` = the (gate, task) answered, default the
   * oldest waiting; `chat` = the chat it was answered in (`editor`: with its tools
   * for the agents this sets off), absent = the web card; `output` = the spec/plan as
   * the human edited it. A no at the done gate that says what to change starts a fix round; one
   * that says nothing ends the feature. A `ValueError` (`FLOWS_OFF`) while the flow is off, as
   * `startFeature`.
   */
  async decide(
    featureId: string,
    approved: boolean,
    opts: DecideOptions = {},
  ): Promise<string | null> {
    if (!this.settings.flowsOn()) throw new InvalidValueError(FLOWS_OFF);
    const { reason = "", at, chat, editor = false, output } = opts;
    const waiting = waitingGates(this.feature(featureId));
    if (waiting.length === 0 || (at && !waiting.some((w) => w[0] === at[0] && w[1] === at[1]))) {
      return null;
    }
    const [gate, taskId] = at ?? waiting[0];
    if (this._remote) {
      // the feature keeps the chat that started it
    } else if (chat === undefined) {
      this.links.web(featureId);
    } else {
      this.links.touch(chat, featureId, editor);
    }
    const payload: Payloads["rejected"] = { gate, taskId, reason };
    if (output !== undefined) payload.output = output;
    if (!approved && gate === Gate.DONE && reason.trim()) payload.redo = true;
    const kind = approved ? EventKind.APPROVED : EventKind.REJECTED;
    const files = taskId ? (this.feature(featureId).changes.get(taskId)?.files ?? []) : [];
    await this.handle(newEvent(featureId, kind, payload));
    // a human read the change that edits the checks file: it is the one that counts now
    if (approved && gate === Gate.CHANGE && checksFileIn(files) !== null) {
      const { cwd, own } = this.where(this.feature(featureId), Role.TECH_LEAD);
      this.trust?.pin(own ? cwd : undefined);
    }
    const what = `${gate}${taskId ? ` (task ${taskId})` : ""}`;
    return approved ? `${what} approved` : `${what} rejected: ${reason}`;
  }

  /**
   * Forget the feature's events (state, cost) and sessions, then restart it in place
   * from its original request. Returns false when there was nothing to restart. An agent
   * still working on it is stopped first, and has stopped when its events are forgotten.
   */
  async restart(featureId: string): Promise<boolean> {
    const exists = this.store.featureIds().includes(featureId);
    const current = exists ? this.feature(featureId) : null;
    if (
      current !== null &&
      (current.state === State.SHIPPING || current.state === State.WAITING_MERGE)
    ) {
      throw new InvalidValueError(
        "cannot delete a feature with an open MR/PR: close the open MR/PR on remote first, or wait for it to merge",
      );
    }
    await this.stopJobs(featureId);
    this.conductor.settle(featureId, new Set());
    if (current) await this.shipping.drop(current);
    const first = this.store.load(featureId).find((e) => e.kind === EventKind.REQUESTED);
    this.sessions.clearAll(featureId);
    this.store.delete(featureId);
    this.frozen.delete(featureId);
    this._features.delete(featureId);
    this.finish.dropUndo(featureId);
    if (this.memory) this.memory.harness.dropFeature(featureId);
    if (first === undefined) return false;
    const req = { ...payloadOf(first, EventKind.REQUESTED) };
    delete req.git;
    delete req.budget;
    Object.assign(req, this.budget());
    const freshGit = await this.shipping.snapshot(req.request, featureId);
    if (freshGit) req.git = freshGit;
    await this.handle(newEvent(featureId, EventKind.REQUESTED, req));
    return true;
  }

  async waitIdle(): Promise<void> {
    await this.background.waitIdle();
  }

  /** Every job of the feature aborted, and over: none is left writing. */
  private async stopJobs(featureId: string): Promise<void> {
    const live = () => [...(this.jobs.get(featureId) ?? [])];
    for (let jobs = live(); jobs.length > 0; jobs = live()) {
      for (const job of jobs) job.abort();
      await Promise.allSettled(jobs.map((job) => job.promise));
    }
  }

  private spawn(
    featureId: string,
    job: (signal: AbortSignal) => Promise<void>,
    own?: { id: string; halt: AbortController },
  ): void {
    const handle = this.background.spawn(async (signal) => {
      try {
        await job(signal);
      } finally {
        this.jobs.get(featureId)?.delete(handle);
        if (own) this.over(featureId, own);
      }
    });
    let mine = this.jobs.get(featureId);
    if (mine === undefined) {
      mine = new Set();
      this.jobs.set(featureId, mine);
    }
    mine.add(handle);
    if (own) {
      const halts = this.halts.get(featureId) ?? new Map<string, AbortController>();
      this.halts.set(featureId, halts);
      halts.set(own.id, own.halt);
    }
  }

  /** The agent run is over: nothing of it is left to stop, and the same work may start again. */
  private over(featureId: string, run: { id: string; halt: AbortController }): void {
    const halts = this.halts.get(featureId);
    if (halts?.get(run.id) === run.halt) halts.delete(run.id);
  }

  /**
   * Stop the agent run `id` of the feature alone: a plan task's id, or the role of a run that is
   * none. The feature records it as that agent's failure (`stopped by the human`), as for any
   * agent that fails; the feature's other runs are not touched. False: no such run is in flight.
   */
  stopRun(featureId: string, id: string): boolean {
    const halt = this.halts.get(featureId)?.get(id);
    if (halt === undefined) return false;
    halt.abort();
    return true;
  }

  private async execute(feature: Readonly<Feature>, action: Action): Promise<void> {
    const fid = feature.id;
    // Frozen while the flow is off: no agent, staging, deploy or slip. The event stays in the
    // log, so `resume()` re-derives the work when the flow is on again.
    if (!this.settings.flowsOn() && FROZEN_WHILE_OFF[action.kind]) {
      this.frozen.set(fid, [...(this.frozen.get(fid) ?? []), action]);
      return;
    }
    switch (action.kind) {
      case "run_agent": {
        const own = { id: action.taskId ?? String(action.role), halt: new AbortController() };
        // a retry asks for every run that was not answered: one that is still at work goes on
        if (this.halts.get(fid)?.has(own.id)) break;
        this.spawn(
          fid,
          async (signal) => {
            const { role, taskId } = action;
            let event: Event;
            try {
              event = await this.runner.run(
                fid,
                action,
                AbortSignal.any([signal, own.halt.signal]),
              );
            } catch (e) {
              // only this run was stopped: the feature records it as a failed agent. The app's own stop (signal) goes on up.
              if (!isAbort(e) || signal.aborted || !own.halt.signal.aborted) throw e;
              event = newEvent(fid, EventKind.AGENT_FAILED, { role, taskId, reason: STOPPED });
            }
            this.over(fid, own);
            await this.handle(event);
          },
          own,
        );
        break;
      }

      case "ask_human": {
        let text = action.text;
        const more = this.memory ? this.memory.harness.pendingText(fid, action.taskId) : "";
        if (more) text = `${text}\n\n${more}`;
        await this.human.ask(fid, action.gate, text, action.taskId, action.data);
        break;
      }
      // Nothing outside to wait for: QA starts the repo's own app for its run (`AgentRunner`), and
      // a deploy is a human's act. Both are done as soon as their job runs; the job keeps
      // the feature counted as busy until the event is handled.
      case "staging":
        this.spawn(fid, () => this.handle(newEvent(fid, EventKind.STAGING_READY)));
        break;
      case "ship_pr":
        this.spawn(fid, async (signal) => this.handle(await this.shipping.ship(fid, signal)));
        break;
      case "deploy":
        this.spawn(fid, () => this.handle(newEvent(fid, EventKind.DEPLOYED)));
        break;
      case "notify":
        await this.human.notify(fid, action.text);
        break;
      case "drop_undo":
        this.finish.dropUndo(fid);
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
}
