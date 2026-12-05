/**
 * Orchestrator service: event in → persist → step → execute actions → events out.
 *
 * Per-feature lock keeps a feature's events ordered; different features run concurrently.
 * Only the gated flow lives here: an agent job is `AgentRunner`, lobby chat is `lobby`,
 * context windows are `context`.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { CODER_ROLES, type Effort, Role, type Toolkit, type TraceEvent } from "../core/domain.ts";
import { type CheckResult, checksFileIn, type Flow } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { Settings } from "../core/settings.ts";
import type { RateLimit } from "../core/wire.ts";
import type { HarnessMemory, Memory } from "../memory/index.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import { Undo } from "../repo/undo.ts";
import { isAbort, Lock, sleep as realSleep } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import {
  errorText,
  isOSError,
  type Json,
  pyRepr,
  relativeTo,
  resolveReal,
  ValueError,
} from "../std/compat.ts";
import { RepoBot } from "./bot.ts";
import { Conductor, taskHolder } from "./conductor.ts";
import type { Humans } from "./ports.ts";
import { PATH, record } from "./record.ts";
import { AgentRunner, type ChecksRun, cutOff, type Place, type Sleep } from "./runner.ts";
import { FEATURE_ID, Shipping } from "./ship.ts";
import {
  type Action,
  By,
  DEFAULT_LIMITS,
  type Event,
  EventKind,
  Feature,
  Gate,
  holding,
  type IssueRef,
  inFlight,
  isOpen,
  type Limits,
  newEvent,
  type Payloads,
  State,
  step,
  title,
  waitingGates,
} from "./state.ts";
import { type EventStore, Links } from "./store.ts";

/** Why a feature records an agent run a human stopped alone (`stopRun`). */
const STOPPED = "stopped by the human";

/**
 * Python's `copy.deepcopy` for a feature: Maps, Sets, arrays and plain objects copied, class
 * instances (a `Plan` has methods) keep their prototype. `structuredClone` would drop it.
 */
function deepcopy<T>(x: T): T {
  if (x === null || typeof x !== "object") return x;
  if (x instanceof Map) return new Map([...x].map(([k, v]) => [deepcopy(k), deepcopy(v)])) as T;
  if (x instanceof Set) return new Set([...x].map(deepcopy)) as T;
  if (Array.isArray(x)) return x.map(deepcopy) as T;
  const out = Object.create(Object.getPrototypeOf(x));
  for (const [k, v] of Object.entries(x)) out[k] = deepcopy(v);
  return out;
}

interface OrchestratorOptions {
  limits?: Limits;
  onTrace?:
    | ((feature_id: string, role: Role, ev: TraceEvent, task_id: string | null) => void)
    | null;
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
  at?: [Gate, string | null] | null;
  chat?: string | null;
  editor?: boolean;
  output?: Json | null;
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
  private remembered = false;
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
    this.trust = opts.trust ?? null;
    this.sessions = sessions;
    this.human = human;
    this.repos = repos;
    this.limits = opts.limits ?? DEFAULT_LIMITS;
    this.onState = opts.onState ?? null;
    this._remote = opts.remote ?? false;
    const sleep = opts.sleep ?? realSleep;
    this.background = opts.background ?? new Background();
    this.links = opts.links ?? new Links();
    this.shots = opts.shots ?? null;
    this.conductor = new Conductor({ off: this._remote });
    this.runner = new AgentRunner({
      brain,
      sessions,
      roster: opts.roster,
      settings: opts.settings,
      memory: this.memory,
      links: this.links,
      repos,
      conductor: this.conductor,
      limits: this.limits,
      shots: this.shots,
      remote: this._remote,
      notify: (fid, text) => human.notify(fid, text),
      job: (fid, j) => human.job(fid, j),
      feature: (fid) => this.feature(fid),
      onTrace: opts.onTrace ?? null,
      sleep: opts.sleep,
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
      record: (f, dir) => this.writeRecord(f, dir),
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

  /** The last quota reading any agent reported (`RateLimitEvent`), or null. */
  rateLimit(): RateLimit | null {
    return this.runner.rateLimit();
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
  session(feature_id: string, role: Role): string | null {
    return this.sessions.get(feature_id, role);
  }

  /**
   * The feature's state as its log says. Shared, not copied: `Readonly` says what the
   * callers may do (`handle` steps a copy and keeps that).
   */
  feature(feature_id: string): Readonly<Feature> {
    const mark = this.store.mark(feature_id);
    let hit = this._features.get(feature_id);
    if (hit === undefined || hit[0][0] !== mark[0] || hit[0][1] !== mark[1]) {
      const f = Feature.replay(feature_id, this.store.load(feature_id), this.limits);
      hit = [mark, f];
      this._features.set(feature_id, hit);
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
      if (!isOpen(this.feature(fid))) continue;
      const actions = inFlight(fid, this.store.load(fid), this.limits);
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
    const fid = event.feature_id;
    let lock = this.locks.get(fid);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(fid, lock);
    }
    const { feature, before, planned, actions, reopened } = await lock.run(async () => {
      // A copy: the cached state may be in the hands of a reader right now.
      const feature = deepcopy(this.feature(fid));
      const before = feature.decisions.length;
      const reopened = event.kind === EventKind.PR_OPENED && feature.pr !== null;
      const planned = feature.planned !== null;
      // Step first: an event the state machine refuses (a hand-edited spec of the wrong
      // type) is thrown to the caller and never written, or no replay of the log could pass it.
      const actions = step(feature, event, this.limits);
      this.store.append(event);
      this._features.set(fid, [this.store.mark(fid), feature]);
      return { feature, before, planned, actions, reopened };
    });
    this.conductor.settle(fid, holding(feature)); // a change decided, or the feature moved on: its files go back
    if (this.memory) this.remember(this.memory.harness, feature, { before, planned });
    if (this.onState) this.onState(feature, event);
    for (const action of actions) await this.execute(feature, action);
    if (event.kind === EventKind.DEPLOYED && feature.state === State.DEPLOYED) {
      this.dropUndo(feature.id);
      // Git features already wrote and committed their record into the worktree during ShipPR.
      if (feature.git === null) await this.writeRecord(feature);
    }
    if (
      event.kind === EventKind.PR_MERGED ||
      event.kind === EventKind.PR_CLOSED ||
      (event.kind === EventKind.REJECTED && feature.state === State.DECLINED)
    ) {
      await this.shipping.drop(feature);
    }
    if (reopened) await this.bot.pushed(feature);
  }

  /**
   * Rebuild the memory from the event log, once: when its file is new (the first open
   * of the graph; a company server never resumes). An older graph is not replayed, so what
   * the human deleted from it stays deleted; live events feed it as they come.
   */
  rememberAll(): void {
    if (this.remembered) return; // once: a later call would bring back what the human deleted
    this.remembered = true;
    if (this.memory?.fresh) {
      for (const f of this.features()) {
        this.remember(this.memory.harness, f, { before: 0, settle: false });
      }
    }
  }

  /**
   * What the feature's new events teach the memory: its name and request, the plan's
   * tasks and files (once it has one, approved by a human or not asked), the changes
   * approved, every human answer at a gate (`decided` keeps the rejections and the
   * answers given with a reason). `planned`: the plan was already recorded. `settle` is off
   * when rebuilding from the log: those gates were answered long ago, and the facts written
   * since belong to the gates still to come.
   */
  private remember(
    h: HarnessMemory,
    f: Readonly<Feature>,
    {
      before,
      planned = false,
      settle = true,
    }: { before: number; planned?: boolean; settle?: boolean },
  ): void {
    h.feature(f.id, title(f), f.request);
    if (f.planned && !planned) {
      h.planned(
        f.id,
        f.planned.tasks.map((t) => [t.id, String(t.role), t.files]),
      );
    }
    for (let n = before; n < f.decisions.length; n++) {
      const d = f.decisions[n];
      const task: string | null = d.task_id;
      let files = task ? [...(f.touched.get(task) ?? [])] : [];
      if (task && files.length === 0 && f.planned) {
        files = [...(f.planned.tasks.find((t) => t.id === task)?.files ?? [])];
      }
      h.decided(
        f.id,
        n,
        { gate: d.gate, task, approved: d.approved, by: d.by, reason: d.reason },
        files,
      );
      if (settle) h.settle(f.id, task, { approved: d.approved, human: d.by === By.HUMAN });
      if (d.approved && d.gate === Gate.CHANGE && task) {
        const shipped = f.shipped.get(task)?.files;
        h.changed(f.id, task, shipped && shipped.length > 0 ? shipped : files);
      }
    }
  }

  /**
   * The files a feature's tasks kept for an undo: none is coming once it is deployed,
   * or when it starts over.
   */
  private dropUndo(feature_id: string): void {
    for (const root of new Set(Object.values(this.repos))) {
      rmSync(path.join(projectDir(root), "undo", feature_id), { recursive: true, force: true });
    }
  }

  /**
   * A deployed feature leaves its record in the repo (see `record`). Not on a company
   * server: the repo is not on this disk.
   */
  private async writeRecord(f: Readonly<Feature>, targetRepo?: string): Promise<void> {
    const repo = targetRepo ?? this.repos[Role.TECH_LEAD];
    if (repo === undefined || this._remote) return;
    if (!FEATURE_ID.test(f.id)) return;
    const rel = PATH.replace("{id}", f.id);
    const full = path.join(repo, rel);
    if (relativeTo(resolveReal(repo), resolveReal(full)) === null) return;
    try {
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, record(f, this.limits), "utf-8");
    } catch (e) {
      if (!isOSError(e)) throw e;
      await this.human.notify(f.id, `record not written: ${errorText(e)}`);
      return;
    }
    await this.human.notify(f.id, `record written: ${rel}`);
  }

  private mainRepo(): string | null {
    return this.repos[Role.TECH_LEAD] ?? Object.values(this.repos)[0] ?? null;
  }

  /**
   * Where an agent of `f` works (see `Place`): the feature's own worktree when it has a git
   * side, else the role's repo. Its undo is kept under the repo's project either way.
   */
  private where(f: Readonly<Feature>, role: Role): Place {
    const repo = this.repos[role] ?? process.cwd();
    if (f.git === null || this._remote) return { cwd: repo, state: projectDir(repo), own: false };
    const state = projectDir(this.mainRepo() ?? repo);
    return { cwd: this.shipping.dir(f.id), state, own: true };
  }

  /**
   * Ship again a feature whose push or request failed for good (`ship_failed`). A `ValueError`
   * when there is no such feature, it is in another state, or the flow is off.
   */
  async retryShip(feature_id: string): Promise<void> {
    if (!this.settings.flowsOn()) throw new ValueError(FLOWS_OFF);
    if (!this.store.featureIds().includes(feature_id)) {
      throw new ValueError(`no feature ${feature_id}`);
    }
    const f = this.feature(feature_id);
    if (f.state !== State.SHIP_FAILED) {
      throw new ValueError(`feature ${feature_id} is ${f.state}, not ship_failed`);
    }
    await this.handle(newEvent(feature_id, EventKind.PR_RETRY));
  }

  /**
   * Look for the merge of every feature that waits for one (see `Shipping.poll`) -> how many
   * were merged or closed. `force`: now, whatever the poll interval. Nothing while the flow is off.
   */
  async pollPRs(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    if (!this.settings.flowsOn()) return 0;
    const merged = await this.shipping.poll((event) => this.handle(event), opts);
    return merged + (await this.bot.poll(opts));
  }

  /**
   * An agent, staging or deploy job of this feature is in flight in this process (after a
   * restart: once `resume` has started its cut-off work again).
   */
  running(feature_id: string): boolean {
    return (this.jobs.get(feature_id)?.size ?? 0) > 0;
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
    if (!this.settings.flowsOn()) throw new ValueError(FLOWS_OFF);
    const { model = null, effort = null, bypass = false, chat = "", editor = false } = opts;
    const flow = opts.flow ?? "";
    let declared: Map<string, Flow>;
    let broken = "";
    try {
      declared = this.declaredFlows();
    } catch (e) {
      if (!(e instanceof ValueError)) throw e;
      if (flow) throw e;
      declared = new Map();
      broken = `${e.message}; the built-in flow is used`;
    }
    const picked = declared.get(flow || "default");
    if (flow && picked === undefined) {
      throw new ValueError(
        `no flow ${pyRepr(flow)}; the repo declares: ${[...declared.keys()].join(", ") || "none"}`,
      );
    }
    const fid = randomBytes(4).toString("hex");
    this.links.touch(chat, fid, editor);
    const payload: Payloads["requested"] = { request, bypass, model, effort };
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
   * for the agents this sets off), null = the web card; `output` = the spec/plan as
   * the human edited it. A `ValueError` (`FLOWS_OFF`) while the flow is off, as `startFeature`.
   */
  async decide(
    feature_id: string,
    approved: boolean,
    opts: DecideOptions = {},
  ): Promise<string | null> {
    if (!this.settings.flowsOn()) throw new ValueError(FLOWS_OFF);
    const { reason = "", at = null, chat = null, editor = false, output = null } = opts;
    const waiting = waitingGates(this.feature(feature_id));
    if (waiting.length === 0 || (at && !waiting.some((w) => w[0] === at[0] && w[1] === at[1]))) {
      return null;
    }
    const [gate, task_id] = at ?? waiting[0];
    if (this._remote) {
      // the feature keeps the chat that started it
    } else if (chat === null) {
      this.links.web(feature_id);
    } else {
      this.links.touch(chat, feature_id, editor);
    }
    const payload: Payloads["approved"] = { gate, task_id, reason };
    if (output !== null) payload.output = output;
    const kind = approved ? EventKind.APPROVED : EventKind.REJECTED;
    const files = task_id ? (this.feature(feature_id).changes.get(task_id)?.files ?? []) : [];
    await this.handle(newEvent(feature_id, kind, payload));
    // a human read the change that edits the checks file: it is the one that counts now
    if (approved && gate === Gate.CHANGE && checksFileIn(files) !== null) {
      const { cwd, own } = this.where(this.feature(feature_id), Role.TECH_LEAD);
      this.trust?.pin(own ? cwd : undefined);
    }
    const what = `${gate}${task_id ? ` (task ${task_id})` : ""}`;
    return approved ? `${what} approved` : `${what} rejected: ${reason}`;
  }

  /**
   * Forget the feature's events (state, cost) and sessions, then restart it in place
   * from its original request. Returns false when there was nothing to restart. An agent
   * still working on it is stopped first, and has stopped when its events are forgotten.
   */
  async restart(feature_id: string): Promise<boolean> {
    const exists = this.store.featureIds().includes(feature_id);
    const current = exists ? this.feature(feature_id) : null;
    if (
      current !== null &&
      (current.state === State.SHIPPING || current.state === State.WAITING_MERGE)
    ) {
      throw new ValueError(
        "cannot delete a feature with an open MR/PR: close the open MR/PR on remote first, or wait for it to merge",
      );
    }
    for (let live = this.live(feature_id); live.length > 0; live = this.live(feature_id)) {
      for (const job of live) job.abort();
      await Promise.allSettled(live.map((job) => job.promise));
    }
    this.conductor.settle(feature_id, new Set());
    if (current) await this.shipping.drop(current);
    const first = this.store.load(feature_id).find((e) => e.kind === EventKind.REQUESTED);
    this.sessions.clearAll(feature_id);
    this.store.delete(feature_id);
    this.frozen.delete(feature_id);
    this._features.delete(feature_id);
    this.dropUndo(feature_id);
    if (this.memory) this.memory.harness.dropFeature(feature_id);
    if (first === undefined) return false;
    const req = { ...(first.payload as Payloads["requested"]) };
    delete req.git;
    const freshGit = await this.shipping.snapshot(req.request, feature_id);
    if (freshGit) req.git = freshGit;
    await this.handle(newEvent(feature_id, EventKind.REQUESTED, req));
    return true;
  }

  async waitIdle(): Promise<void> {
    await this.background.waitIdle();
  }

  private live(feature_id: string): { abort(): void; promise: Promise<void> }[] {
    return [...(this.jobs.get(feature_id) ?? [])];
  }

  private spawn(
    feature_id: string,
    job: (signal: AbortSignal) => Promise<void>,
    own?: { id: string; halt: AbortController },
  ): void {
    const handle = this.background.spawn(async (signal) => {
      try {
        await job(signal);
      } finally {
        this.jobs.get(feature_id)?.delete(handle);
        if (own && this.halts.get(feature_id)?.get(own.id) === own.halt) {
          this.halts.get(feature_id)?.delete(own.id);
        }
      }
    });
    let mine = this.jobs.get(feature_id);
    if (mine === undefined) {
      mine = new Set();
      this.jobs.set(feature_id, mine);
    }
    mine.add(handle);
    if (own) {
      const halts = this.halts.get(feature_id) ?? new Map<string, AbortController>();
      this.halts.set(feature_id, halts);
      halts.set(own.id, own.halt);
    }
  }

  /**
   * Stop the agent run `id` of the feature alone: a plan task's id, or the role of a run that is
   * none. The feature records it as that agent's failure (`stopped by the human`), as for any
   * agent that fails; the feature's other runs are not touched. False: no such run is in flight.
   */
  stopRun(feature_id: string, id: string): boolean {
    const halt = this.halts.get(feature_id)?.get(id);
    if (halt === undefined) return false;
    halt.abort();
    return true;
  }

  private async execute(feature: Readonly<Feature>, action: Action): Promise<void> {
    const fid = feature.id;
    // Frozen while the flow is off: no agent, staging, deploy or slip. The event stays in the
    // log, so `resume()` re-derives the work when the flow is on again.
    if (!this.settings.flowsOn() && action.kind !== "notify") {
      this.frozen.set(fid, [...(this.frozen.get(fid) ?? []), action]);
      return;
    }
    switch (action.kind) {
      case "run_agent": {
        const own = { id: action.task_id ?? String(action.role), halt: new AbortController() };
        this.spawn(
          fid,
          async (signal) => {
            const { role, task_id } = action;
            try {
              await this.handle(
                await this.runner.run(fid, action, AbortSignal.any([signal, own.halt.signal])),
              );
            } catch (e) {
              // only this run was stopped: the feature records it as a failed agent. The app's own stop (signal) goes on up.
              if (!isAbort(e) || signal.aborted || !own.halt.signal.aborted) throw e;
              await this.handle(
                newEvent(fid, EventKind.AGENT_FAILED, { role, task_id, reason: STOPPED }),
              );
            }
          },
          own,
        );
        break;
      }

      case "ask_human": {
        let text = action.text;
        const more = this.memory ? this.memory.harness.pendingText(fid, action.task_id) : "";
        if (more) text = `${text}\n\n${more}`;
        await this.human.ask(fid, action.gate, text, action.task_id, action.data);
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
      default: {
        const unreachable: never = action;
        throw new Error(`unhandled action ${JSON.stringify(unreachable)}`);
      }
    }
  }
}
