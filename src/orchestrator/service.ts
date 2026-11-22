/**
 * Orchestrator service: event in → persist → step → execute actions → events out.
 *
 * Per-feature lock keeps a feature's events ordered; different features run concurrently.
 * Only the gated flow lives here: lobby chat is `lobby`, context windows are `context`.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Agent, AgentError, type AgentOptions, agent } from "../agents.ts";
import { isAbort, Lock, sleep } from "../aio.ts";
import { Background } from "../background.ts";
import { type Brain, BrainError } from "../brain.ts";
import { Browser, BrowserError, NOTE } from "../browser.ts";
import * as checks from "../checks.ts";
import {
  errorText,
  isOSError,
  type Json,
  pyRepr,
  pyRound,
  splitLines,
  ValueError,
} from "../compat.ts";
import {
  CODER_ROLES,
  newTask,
  Plan,
  planToDict,
  Role,
  type Task,
  type Toolkit,
  type TraceEvent,
} from "../domain.ts";
import type { CheckResult, Flow } from "../flow.ts";
import { home, projectDir } from "../home.ts";
import { type Graph, Who } from "../memory.ts";
import { memoryTools } from "../memory_tools.ts";
import { mapOf } from "../repo.ts";
import { Roster } from "../roster.ts";
import type { SessionStore } from "../sessions.ts";
import { Settings } from "../settings.ts";
import { signals, Undo } from "../undo.ts";
import type { RateLimit } from "../wire.ts";
import type { HumanChannel } from "./ports.ts";
import { PATH, record } from "./record.ts";
import { criterionLine } from "./slips.ts";
import {
  type Action,
  By,
  type Change,
  DEFAULT_LIMITS,
  type Event,
  EventKind,
  Feature,
  Gate,
  inFlight,
  type Limits,
  newEvent,
  type Review,
  RunAgent,
  type RunRecord,
  State,
  step,
  waitingGates,
} from "./state.ts";
import { type EventStore, Links } from "./store.ts";

// Added to the instruction of an agent run that a restart cut off.
const CUT_OFF =
  "\n\n(The harness restarted while you were on this. Whatever you already wrote is still" +
  " on disk: read what is in place before you redo any of it.)";
// Added once to a coder's instruction when its run is tried again (it failed or was stopped).
const RETRY =
  "\n\n(Your last attempt on this ended early. Whatever it already wrote is still on disk:" +
  " read what is in place before you redo any of it.)";
// Added to an agent's first turn in a feature (`repo.mapOf`).
const MAP =
  "\n\nThe repository's files, listed by the harness (no need to list folders yourself;" +
  " ignored files such as dependencies are left out):\n```\n{files}\n```";
// What `checks.FILE` falls back to (see `checks.load`): a change to either gets no check run.
const OLD_FILE = ".hrstcrew/checks.toml";

/**
 * What keeps a change at its gate for a human even when it could pass on its own (the
 * repo's `[change_gate]` on every file the task wrote, what its diff shows), and what is
 * only worth knowing. A change made with an editor's tools has no kept copies: no diff.
 */
function marks(repo: string, files: string[], kept: Undo | null): Pick<Change, "held" | "hints"> {
  let [held, hints] = kept ? signals(kept.diffs()) : [[], []];
  try {
    held = [...checks.load(repo).change_gate.held(files), ...held]; // a broken file is on the slip already, as checks
  } catch (e) {
    if (!(e instanceof ValueError)) throw e;
  }
  const out: Pick<Change, "held" | "hints"> = {};
  if (held.length > 0) out.held = held;
  if (hints.length > 0) out.hints = hints;
  return out;
}

/** What `brief` prepares for an agent job: the task as told, what the harness keeps, whether it resumes. */
interface Brief {
  task: Task;
  /** a coder's files as they were before the task (null: no undo for this run) */
  kept: Undo | null;
  /** the agent has a session to resume */
  resumed: boolean;
}

/** One agent run: its output, cost, the screenshots it took (null: no browser was lent), the agent, when it began (epoch seconds). */
interface Ran {
  output: unknown;
  cost: number;
  shots: string[] | null;
  agent: Agent<unknown>;
  start: number;
}

/** A review's output with only what has its screenshot counted as seen in the app. */
function onlySeen(report: Review, seen: readonly string[]): object {
  const verified = (report.verified as { criterion: number; shot: string }[])
    .map((v) => ({ criterion: v.criterion, shot: `${v.shot.replace(/\.png$/, "")}.png` }))
    .filter((v) => seen.includes(v.shot));
  return { ...report, shots: seen, verified };
}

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

export interface OrchestratorOptions {
  limits?: Limits;
  onTrace?: ((feature_id: string, role: Role, ev: TraceEvent) => void) | null;
  /**
   * Called after every event with the feature in its new state, before the actions
   * the event sets off (so a UI sees the state, then what follows from it).
   */
  onState?: ((feature: Feature, event: Event) => void) | null;
  settings?: Settings;
  background?: Background;
  roster?: Roster;
  links?: Links;
  /** QA's screenshots of the running app go to <shots>/<feature>/; null: QA only reads. */
  shots?: string | null;
  memory?: Graph | null;
  /** Company server (see `Orchestrator.pinned`). */
  pinned?: boolean;
}

export interface StartOptions {
  model?: string | null;
  effort?: string | null;
  bypass?: boolean;
  chat?: string;
  editor?: boolean;
  flow?: string;
}

export interface DecideOptions {
  reason?: string;
  at?: [Gate, string | null] | null;
  chat?: string | null;
  editor?: boolean;
  output?: Json | null;
}

export class Orchestrator {
  readonly memory: Graph | null;
  readonly background: Background;
  readonly settings: Settings;
  readonly roster: Roster;
  /**
   * Request origin rules the tools: a feature last started/decided from an editor chat
   * runs its agents with that editor's tools (`links.editor`: feature -> chat;
   * `useEditor`: chat -> its Toolkit, set by the server). Else: built-ins.
   */
  readonly links: Links;
  /**
   * Company server: a feature keeps the editor chat that started it, wherever its
   * gates are answered (there are no built-ins to move to).
   */
  readonly pinned: boolean;
  /** QA's screenshots of the running app go to <shots>/<feature>/; null: QA only reads. */
  readonly shots: string | null;

  private readonly store: EventStore;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly human: HumanChannel;
  private readonly repos: Partial<Record<Role, string>>;
  private readonly limits: Limits;
  private readonly onTrace: OrchestratorOptions["onTrace"];
  private readonly onState: OrchestratorOptions["onState"];
  /** chat -> the tools its editor lends; set once the server has its editor endpoint */
  private editorKit: ((chat: string) => Toolkit | null) | null = null;
  /** last RateLimitEvent seen, any agent */
  private limit: RateLimit | null = null;
  private readonly locks = new Map<string, Lock>();
  /** feature -> agent and event jobs in flight */
  private readonly _running = new Map<string, number>();
  /** feature -> the handles of those jobs, so deleting the feature can stop them */
  private readonly jobs = new Map<string, Set<{ abort(): void; promise: Promise<void> }>>();
  /** one run of the repo's checks at a time */
  private readonly checking = new Lock();
  /** one app of the repo at a time: they share its port */
  private readonly staging = new Lock();
  /**
   * feature -> (the store's mark when it was built, its state): replayed only when the
   * log has moved past what this process has seen.
   */
  private readonly _features = new Map<string, [[number, number], Feature]>();

  constructor(
    store: EventStore,
    brain: Brain,
    sessions: SessionStore,
    human: HumanChannel,
    repos: Partial<Record<Role, string>>,
    opts: OrchestratorOptions = {},
  ) {
    this.store = store;
    this.memory = opts.memory ?? null;
    this.brain = brain;
    this.sessions = sessions;
    this.human = human;
    this.repos = repos;
    this.limits = opts.limits ?? DEFAULT_LIMITS;
    this.onTrace = opts.onTrace ?? null;
    this.onState = opts.onState ?? null;
    this.pinned = opts.pinned ?? false;
    this.background = opts.background ?? new Background();
    this.settings = opts.settings ?? new Settings(path.join(home(), "settings.json"));
    this.roster = opts.roster ?? new Roster();
    this.links = opts.links ?? new Links();
    this.shots = opts.shots ?? null;
  }

  /** From now on a feature started from an editor chat runs its agents with `kit(chat)`'s tools. */
  useEditor(kit: (chat: string) => Toolkit | null): void {
    this.editorKit = kit;
  }

  /** The last quota reading any agent reported (`RateLimitEvent`), or null. */
  rateLimit(): RateLimit | null {
    return this.limit;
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
   * The feature's state as its log says. Shared, not copied: read it, never change it
   * (`handle` steps a copy and keeps that).
   */
  feature(feature_id: string): Feature {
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
  features(): Feature[] {
    return this.store.featureIds().map((fid) => this.feature(fid));
  }

  /** Feature -> when its first and its last event were logged (epoch seconds). */
  spans(): Map<string, [number, number]> {
    return this.store.spans();
  }

  /** The flows this project's repo declares; a broken file raises ValueError. */
  flows(): Map<string, Flow> {
    const repo = this.repos[Role.TECH_LEAD];
    return repo ? checks.load(repo).flows : new Map();
  }

  /**
   * Start again the work a stopped process left unanswered (an agent run, staging, a
   * deploy) -> how many jobs. For when the process starts; a feature with work in
   * flight here is left alone. An agent is told it was cut off: its session is as its
   * last finished turn left it, and what it wrote since is still on disk. Not on a
   * company server: its agents work with an editor's tools, gone with the connection.
   */
  async resume(): Promise<number> {
    this.rememberAll();
    let started = 0;
    for (const fid of this.pinned ? [] : this.store.featureIds()) {
      const actions = inFlight(fid, this.store.load(fid), this.limits);
      if (actions.length === 0 || this.running(fid)) continue;
      const names = actions.map((a) => (a.kind === "run_agent" ? a.role : a.kind)).join(", ");
      await this.human.notify(fid, `picking up after a restart: ${names}`);
      const feature = this.feature(fid);
      for (let a of actions) {
        if (a.kind === "run_agent") {
          // A reject's undo ran when the rework started: again, it would undo
          // the rework's own writes.
          a = new RunAgent(a.role, a.instruction + CUT_OFF, a.task_id, false);
        }
        await this.execute(feature, a);
      }
      started += actions.length;
    }
    return started;
  }

  async handle(event: Event): Promise<void> {
    const fid = event.feature_id;
    let lock = this.locks.get(fid);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(fid, lock);
    }
    const { feature, before, planned, actions } = await lock.run(async () => {
      // A copy: the cached state may be in the hands of a reader right now.
      const feature = deepcopy(this.feature(fid));
      this.store.append(event);
      const before = feature.decisions.length;
      const planned = feature.planned !== null;
      const actions = step(feature, event, this.limits);
      this._features.set(fid, [this.store.mark(fid), feature]);
      return { feature, before, planned, actions };
    });
    if (this.memory) this.remember(this.memory, feature, before, planned);
    if (this.onState) this.onState(feature, event);
    for (const action of actions) await this.execute(feature, action);
    if (event.kind === EventKind.DEPLOYED && feature.state === State.DEPLOYED) {
      this.dropUndo(feature.id);
      await this.record(feature);
    }
  }

  /**
   * Rebuild the memory from the event log, once: when its file is new (the first open
   * of the graph; a company server never resumes). An older graph is not replayed, so what
   * the human deleted from it stays deleted; live events feed it as they come.
   */
  rememberAll(): void {
    if (this.memory?.fresh) {
      for (const f of this.features()) this.remember(this.memory, f, 0, false, false);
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
  private remember(g: Graph, f: Feature, before: number, planned = false, settle = true): void {
    const request = f.request.trim();
    const name = f.spec?.title || (request === "" ? f.id : splitLines(request)[0]);
    g.feature(f.id, name, f.request);
    if (f.planned && !planned) {
      g.planned(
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
      g.decided(f.id, n, d.gate, task, d.approved, d.by, d.reason, files);
      if (settle) g.settle(f.id, task, d.approved, d.by === By.HUMAN);
      if (d.approved && d.gate === Gate.CHANGE && task) {
        const shipped = f.shipped.get(task)?.files;
        g.changed(f.id, task, shipped && shipped.length > 0 ? shipped : files);
      }
    }
  }

  /**
   * What the human wrote to this feature: its request and every reason they gave at a
   * gate (the words a `said` fact may quote).
   */
  private heard(feature_id: string): string {
    const f = this.feature(feature_id);
    const said = f.decisions.filter((d) => d.by === By.HUMAN && d.reason).map((d) => d.reason);
    return [f.request, ...said].join("\n");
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
  private async record(f: Feature): Promise<void> {
    const repo = this.repos[Role.TECH_LEAD];
    if (repo === undefined || this.pinned) return;
    const rel = PATH.replace("{id}", f.id);
    try {
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      writeFileSync(path.join(repo, rel), record(f, this.limits), "utf-8");
    } catch (e) {
      if (!isOSError(e)) throw e;
      await this.human.notify(f.id, `record not written: ${(e as Error).message}`);
      return;
    }
    await this.human.notify(f.id, `record written: ${rel}`);
  }

  /**
   * The repo's declared checks on a coder's change -> (their results, whether the
   * repo lets a change that passes them skip its gate). A change that edits the checks
   * file gets none run and keeps its gate: a check is a command, and a coder has no
   * shell until a human has read what it wrote there.
   */
  private async checks(
    feature_id: string,
    repo: string,
    files: readonly string[],
  ): Promise<[CheckResult[], boolean]> {
    let declared: checks.Checks;
    try {
      declared = checks.load(repo);
    } catch (e) {
      if (!(e instanceof ValueError)) throw e;
      return [[{ name: "checks", ok: null, output: e.message }], false];
    }
    const edited = files.map((f) => f.replaceAll("\\", "/").toLowerCase());
    if (edited.some((f) => f === checks.FILE || f === OLD_FILE)) {
      const said = `this change edits ${checks.FILE}: not run, the gate stays`;
      return [[{ name: "checks", ok: null, output: said }], false];
    }
    if (declared.commands.size === 0) return [[], false];
    await this.human.notify(
      feature_id,
      `running checks: ${[...declared.commands.keys()].join(", ")}`,
    );
    return [await this.runChecks(repo, declared), declared.auto_approve_change];
  }

  /**
   * The repo's declared checks, one run at a time in the whole project: a coder's and
   * the lobby developer's would share a port, a database, a build folder.
   */
  async runChecks(
    repo: string,
    declared: checks.Checks,
    signal?: AbortSignal,
  ): Promise<CheckResult[]> {
    return this.checking.run(() => checks.run(repo, declared, signal), signal);
  }

  /**
   * An agent, staging or deploy job of this feature is in flight in this process (after a
   * restart: once `resume` has started its cut-off work again).
   */
  running(feature_id: string): boolean {
    return (this._running.get(feature_id) ?? 0) > 0;
  }

  /** The chat's features, latest touched first; a chat with none: every feature, newest first. */
  chatFeatures(chat: string): Feature[] {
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
    const { model = null, effort = null, bypass = false, chat = "", editor = false } = opts;
    const flow = opts.flow ?? "";
    let declared: Map<string, Flow>;
    let broken = "";
    try {
      declared = this.flows();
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
    const payload: Json = { request, bypass, model, effort };
    if (picked) {
      payload.flow = {
        name: flow || "default",
        steps: [...picked.steps],
        gates: [...picked.gates],
      };
    }
    if (broken) await this.human.notify(fid, broken);
    await this.handle(newEvent(fid, EventKind.REQUESTED, payload));
    return fid;
  }

  /**
   * A human's answer to a gate -> what was decided ("plan approved"), or null when
   * the feature does not wait there. `at` = the (gate, task) answered, default the
   * oldest waiting; `chat` = the chat it was answered in (`editor`: with its tools
   * for the agents this sets off), null = the web card; `output` = the spec/plan as
   * the human edited it.
   */
  async decide(
    feature_id: string,
    approved: boolean,
    opts: DecideOptions = {},
  ): Promise<string | null> {
    const { reason = "", at = null, chat = null, editor = false, output = null } = opts;
    const waiting = waitingGates(this.feature(feature_id));
    if (waiting.length === 0 || (at && !waiting.some((w) => w[0] === at[0] && w[1] === at[1]))) {
      return null;
    }
    const [gate, task_id] = at ?? waiting[0];
    if (this.pinned) {
      // the feature keeps the chat that started it
    } else if (chat === null) {
      this.links.web(feature_id);
    } else {
      this.links.touch(chat, feature_id, editor);
    }
    const payload: Json = { gate, task_id, reason };
    if (output !== null) payload.output = output;
    const kind = approved ? EventKind.APPROVED : EventKind.REJECTED;
    await this.handle(newEvent(feature_id, kind, payload));
    const what = `${gate}${task_id ? ` (task ${task_id})` : ""}`;
    return approved ? `${what} approved` : `${what} rejected: ${reason}`;
  }

  /**
   * Forget the feature's events (state, cost) and sessions, then restart it in place
   * from its original request. Returns false when there was nothing to restart. An agent
   * still working on it is stopped first, and has stopped when its events are forgotten.
   */
  async delete(feature_id: string): Promise<boolean> {
    for (let live = this.live(feature_id); live.length > 0; live = this.live(feature_id)) {
      for (const job of live) job.abort();
      await Promise.allSettled(live.map((job) => job.promise));
    }
    const events = this.store.load(feature_id);
    const request = events.find((e) => e.kind === EventKind.REQUESTED)?.payload ?? null;
    this.sessions.clearAll(feature_id);
    this.store.delete(feature_id);
    this._features.delete(feature_id);
    this.dropUndo(feature_id);
    if (this.memory) this.memory.dropFeature(feature_id);
    if (request === null) return false;
    await this.handle(newEvent(feature_id, EventKind.REQUESTED, request));
    return true;
  }

  async waitIdle(): Promise<void> {
    await this.background.waitIdle();
  }

  /** Model precedence: /settings override for the role > the feature's pick. */
  task(feature_id: string, instruction: string, role: Role): Task {
    const f = this.feature(feature_id);
    const o = this.settings.role(role);
    const cwd = this.repos[role] ?? process.cwd();
    return newTask({
      feature_id,
      instruction,
      cwd,
      model: o.model || f.model,
      effort: o.effort || f.effort,
    });
  }

  private live(feature_id: string): { abort(): void; promise: Promise<void> }[] {
    return [...(this.jobs.get(feature_id) ?? [])];
  }

  private spawn(feature_id: string, job: (signal: AbortSignal) => Promise<void>): void {
    this._running.set(feature_id, (this._running.get(feature_id) ?? 0) + 1);
    const handle = this.background.spawn(async (signal) => {
      try {
        await job(signal);
      } finally {
        this._running.set(feature_id, (this._running.get(feature_id) ?? 1) - 1);
        this.jobs.get(feature_id)?.delete(handle);
      }
    });
    let mine = this.jobs.get(feature_id);
    if (mine === undefined) {
      mine = new Set();
      this.jobs.set(feature_id, mine);
    }
    mine.add(handle);
  }

  private async execute(feature: Feature, action: Action): Promise<void> {
    const fid = feature.id;
    switch (action.kind) {
      case "run_agent": {
        const { role, instruction, task_id, undo } = action;
        this.spawn(fid, (signal) => this.runAgent(fid, role, instruction, task_id, undo, signal));
        break;
      }
      case "ask_human": {
        let text = action.text;
        const more = this.memory ? this.memory.pendingText(fid, action.task_id) : "";
        if (more) text = `${text}\n\n${more}`;
        await this.human.ask(fid, action.gate, text, action.task_id, action.data);
        break;
      }
      // Nothing outside to wait for: QA starts the repo's own app for its run (`inApp`), and
      // a deploy is a human's act. Both are done as soon as their job runs; the job keeps
      // the feature counted as busy until the event is handled.
      case "staging":
        this.spawn(fid, () => this.handle(newEvent(fid, EventKind.STAGING_READY)));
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

  /** Subscription quota hit: sleep until the window resets instead of burning retries. */
  private async waitRateLimit(feature_id: string, signal: AbortSignal): Promise<void> {
    const rl = this.limit;
    if (rl?.status === "rejected" && rl.resets_at) {
      const wait = rl.resets_at - Date.now() / 1000;
      if (wait > 0) {
        await this.human.notify(
          feature_id,
          `rate limit hit (${rl.type}); waiting ${pyRound(wait / 60).toFixed(0)} min`,
        );
        await sleep(wait * 1000, signal);
      }
    }
  }

  /** `extra`: what only this run has (a browser's tools, the undo's `beforeWrite`). */
  private agent(
    role: Role,
    feature_id = "",
    task_id: string | null = null,
    extra: Pick<AgentOptions, "functions" | "beforeWrite"> = {},
  ): Agent<unknown> {
    const [name, prompt] = this.roster.persona(role);
    const chat = this.links.editor(feature_id);
    const kit = chat && this.editorKit ? this.editorKit(chat) : null;
    const who = new Who(role, {
      feature: feature_id,
      task: task_id,
      pending: true,
      heard: () => this.heard(feature_id),
    });
    const remembering = this.memory ? memoryTools(this.memory, who, !kit?.readonly) : [];
    return agent(role, this.brain, this.sessions, {
      name,
      prompt,
      kit,
      subagents: role === Role.TECH_LEAD ? this.roster.team() : undefined,
      cacheTtl: this.settings.cacheTtl(),
      functions: [...remembering, ...(extra.functions ?? [])],
      beforeWrite: extra.beforeWrite,
    });
  }

  /**
   * The app to start for this run: QA's, when the repo declares one. Not on a company
   * server: neither the repo nor its app is on this machine.
   */
  private stage(role: Role, repo: string): checks.Staging | null {
    if (role !== Role.QUALITY_ASSURANCE || this.pinned || this.shots === null) return null;
    try {
      return checks.load(repo).staging;
    } catch (e) {
      if (!(e instanceof ValueError)) throw e;
      return null;
    }
  }

  /**
   * One agent run. QA gets the repo's app, running for as long as its run, and a browser on
   * it (`inApp`); an app or a browser that does not start is said and QA reads only.
   */
  private async run(
    feature_id: string,
    role: Role,
    task: Task,
    trace: (ev: TraceEvent) => void,
    keep: ((file: string) => void) | null,
    task_id: string | null,
    signal: AbortSignal,
  ): Promise<Ran> {
    const start = Date.now() / 1000;
    const stage = this.stage(role, task.cwd);
    if (stage !== null && this.shots !== null) {
      const app = { feature_id, role, task_id, stage, shots: this.shots };
      const ran = await this.inApp(app, task, trace, signal);
      if (ran !== null) return { ...ran, start };
    }
    const a = this.agent(role, feature_id, task_id, { beforeWrite: keep });
    const [output, cost] = await a.run(task, trace, signal);
    return { output, cost, shots: null, agent: a, start };
  }

  /**
   * QA's run in the repo's app, kept up for as long as the run, with a browser on it ->
   * null when the app or the browser does not start (said). `shots`: where its screenshots go.
   */
  private async inApp(
    app: {
      feature_id: string;
      role: Role;
      task_id: string | null;
      stage: checks.Staging;
      shots: string;
    },
    task: Task,
    trace: (ev: TraceEvent) => void,
    signal: AbortSignal,
  ): Promise<Omit<Ran, "start"> | null> {
    const { feature_id, role, task_id, stage } = app;
    const criteria = this.feature(feature_id).spec?.acceptance_criteria ?? [];
    const numbered = criteria.map((c, i) => criterionLine(c, `${i + 1}.`)).join("\n");
    const asked = {
      ...task,
      instruction: `${task.instruction}${NOTE}Acceptance criteria by number:\n${numbered}`,
    };
    const browsing = async (): Promise<Omit<Ran, "start">> => {
      const browser = new Browser(stage.url, path.join(app.shots, feature_id));
      await browser.start();
      try {
        const a = this.agent(role, feature_id, task_id, { functions: browser.tools() });
        const [output, cost] = await a.run(asked, trace, signal);
        return { output, cost, shots: browser.shots, agent: a };
      } finally {
        await browser.stop();
      }
    };
    return this.staging.run(async () => {
      try {
        return await checks.serve(task.cwd, stage, browsing, signal);
      } catch (e) {
        if (!(e instanceof checks.StagingError || e instanceof BrowserError)) throw e;
        await this.human.notify(feature_id, `QA reads only, the app was not started: ${e.message}`);
        return null;
      }
    });
  }

  /**
   * A rejected change undone -> what its coder is told about it; the human is told
   * which files were put back.
   */
  private async putBack(feature_id: string, task_id: string, kept: Undo): Promise<string> {
    const [put, left] = kept.restore();
    if (put.length === 0 && left.length === 0) {
      // nothing kept: an editor's tools made it, or nothing changed
      return "\n\n(Your rejected change is still in the files: change what it asks for.)";
    }
    const said: string[] = [];
    if (put.length > 0) said.push(`${put.join(", ")} put back as before the task`);
    if (left.length > 0) said.push(`${left.join(", ")} left as is (changed after the coder's run)`);
    await this.human.notify(feature_id, `change (task ${task_id}) undone: ${said.join("; ")}`);
    let told = `The harness undid your rejected change: ${put.join(", ") || "no file"} back as`;
    told += " they were before this task.";
    if (left.length > 0) {
      told += ` ${left.join(", ")} changed after your run, so they were left as they are.`;
    }
    return `\n\n(${told} Read what is there now before you start.)`;
  }

  /**
   * One agent job: what the agent is told (`brief`), the run, tried again when the provider
   * fails; `finished` turns what a run returns into an event.
   */
  private async runAgent(
    feature_id: string,
    role: Role,
    instruction: string,
    task_id: string | null,
    undo: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const trace = (ev: TraceEvent): void => {
      if (ev.kind === "rate_limit") this.limit = ev.input as RateLimit | null;
      if (this.onTrace) this.onTrace(feature_id, role, ev);
    };
    const told = await this.brief(feature_id, role, instruction, task_id, undo);
    const { kept } = told;
    let task = told.task;
    const backoff = this.limits.retry_backoff_s;
    const meta = { role, task_id };
    for (const [attempt, delay] of [...backoff, null].entries()) {
      let ran: Ran;
      try {
        await this.waitRateLimit(feature_id, signal);
        const keep = kept ? (file: string) => kept.keep(file) : null;
        ran = await this.run(feature_id, role, task, trace, keep, task_id, signal);
      } catch (e) {
        if (isAbort(e)) throw e;
        const reason = errorText(e);
        // Provider-side failures (rate limit, auth flag, crash) are usually transient,
        // and so is a run stopped for showing no sign of work (`Agent.idleS`). Bad
        // output or a parse error is not retried: halt.
        if (!(e instanceof AgentError || e instanceof BrainError) || delay === null) {
          await this.handle(newEvent(feature_id, EventKind.AGENT_FAILED, { ...meta, reason }));
          return;
        }
        // `:g` of a number of seconds: six significant digits, no trailing zeros
        const wait = String(Number(delay.toPrecision(6)));
        const note = `${role} failed (${reason}); retry ${attempt + 1}/${backoff.length} in ${wait}s`;
        await this.human.notify(feature_id, note);
        await sleep(delay * 1000, signal);
        if (CODER_ROLES.has(role) && !task.instruction.includes(RETRY)) {
          task = { ...task, instruction: task.instruction + RETRY };
        }
        continue;
      }
      await this.finished(feature_id, role, task_id, task, told, ran);
      return;
    }
  }

  /**
   * What the agent is told beyond its instruction (a rejected change's undo, the repo's
   * files on a first turn, what the memory holds) and what the harness keeps for the run:
   * a coder's task keeps each file it writes as it was before, until the change is decided
   * (a Reject puts them back before the rework starts). `resumed`: it has a session.
   */
  private async brief(
    feature_id: string,
    role: Role,
    instruction: string,
    task_id: string | null,
    undo: boolean,
  ): Promise<Brief> {
    let task = this.task(feature_id, instruction, role);
    let kept: Undo | null = null;
    if (CODER_ROLES.has(role) && task_id && !this.pinned) {
      kept = new Undo(path.join(projectDir(task.cwd), "undo", feature_id, task_id), task.cwd);
      if (undo) {
        const told = await this.putBack(feature_id, task_id, kept);
        task = { ...task, instruction: task.instruction + told };
      }
    }
    const resumed = this.sessions.get(feature_id, role) !== null;
    if (!resumed && this.repos[role] !== undefined && !this.pinned) {
      // A first turn gets the repo's files listed: one map instead of each agent
      // listing folders with tools (kept while the files stay the same).
      const files = await mapOf(task.cwd);
      task = { ...task, instruction: task.instruction + MAP.replace("{files}", () => files) };
    }
    const block = this.recalled(feature_id, role, task_id, undo, resumed);
    if (block) task = { ...task, instruction: `${task.instruction}\n\n${block}` };
    return { task, kept, resumed };
  }

  /** What the memory tells a run before it starts (`Graph.brief`); "" when nothing. */
  private recalled(
    feature_id: string,
    role: Role,
    task_id: string | null,
    undo: boolean,
    resumed: boolean,
  ): string {
    if (!this.memory) return "";
    const f = this.feature(feature_id);
    const who = new Who(role, { feature: feature_id, task: task_id });
    if (CODER_ROLES.has(role)) {
      if (!task_id || f.touched.has(task_id) || undo) return "";
      const planned = f.plan ? f.plan.tasks : [];
      return this.memory.brief(who, planned.find((t) => t.id === task_id)?.files ?? []);
    }
    return resumed ? "" : this.memory.brief(who, [], `${f.spec?.title ?? ""}\n${f.request}`);
  }

  /**
   * A run that ended well becomes the event the flow goes on from: the output as a plain
   * object, a review's `verified` cut to what has its screenshot, a coder's change with the
   * repo's checks run on it and what keeps it at its gate.
   */
  private async finished(
    feature_id: string,
    role: Role,
    task_id: string | null,
    task: Task,
    brief: Brief,
    ran: Ran,
  ): Promise<void> {
    const { output, cost, shots, agent: a, start } = ran;
    const run = await this.runRecord(feature_id, a, task, brief.resumed, start);
    // `asdict(output)`: the plan is a class, the other outputs are plain objects
    const body = output instanceof Plan ? planToDict(output) : { ...(output as object) };
    let out: object = body;
    const extra: { run: RunRecord; auto?: boolean } = { run };
    if (Object.hasOwn(body, "verified")) out = onlySeen(body as Review, shots ?? []);
    if (CODER_ROLES.has(role) && (body as Change).status === "changed") {
      const change = body as Change;
      const [results, auto] = await this.checks(feature_id, task.cwd, change.files);
      const before = this.feature(feature_id).touched.get(task_id ?? "") ?? [];
      const files = [...new Set([...before, ...change.files])];
      out = {
        ...change,
        ...(results.length > 0 && { checks: results }),
        ...marks(task.cwd, files, brief.kept),
      };
      if (results.length > 0) extra.auto = auto;
    }
    brief.kept?.seal();
    const payload = { role, task_id, output: out, cost_usd: cost, ...extra };
    await this.handle(newEvent(feature_id, EventKind.AGENT_FINISHED, payload));
  }

  /**
   * What the run used (`Feature.runs`). A resumed session that comes back on another
   * model or another set of built-in tools has its conversation read again without the
   * prompt cache: said, so the price of that turn is not a mystery.
   */
  private async runRecord(
    feature_id: string,
    a: Agent<unknown>,
    task: Task,
    resumed: boolean,
    start: number,
  ): Promise<RunRecord> {
    const last = this.feature(feature_id).runs.findLast((r) => r.role === a.role);
    const tools = [...a.tools];
    const changed: string[] = [];
    if (resumed && last) {
      if (last.model !== task.model) changed.push(`model (${last.model} → ${task.model})`);
      if (JSON.stringify(last.tools) !== JSON.stringify(tools)) {
        const was = new Set<string>(last.tools);
        const now = new Set(tools);
        const apart = [...was]
          .filter((t) => !now.has(t))
          .concat([...now].filter((t) => !was.has(t)));
        changed.push(`tools (${apart.sort().join(", ")})`);
      }
    }
    if (changed.length > 0) {
      const said = `${a.role} came back with other ${changed.join(" and ")}: its conversation was`;
      await this.human.notify(feature_id, `${said} read again without the prompt cache`);
    }
    return {
      start,
      at: Date.now() / 1000,
      resumed,
      usage: a.usage,
      model: task.model,
      tools,
      changed,
    };
  }
}
