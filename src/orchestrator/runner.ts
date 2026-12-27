/**
 * One agent job of the gated flow: what the agent is told, the run itself (QA in the repo's
 * app, with a browser on it), tried again when the provider fails, and the event the flow
 * goes on from. It reads a feature through `feature` and tells the human through `notify`;
 * it never appends an event: `run` returns the one the orchestrator handles.
 */
import path from "node:path";
import {
  type Agent,
  AgentError,
  type AgentOptions,
  agent,
  type Done,
  type FlowOutput,
  type RunHooks,
  sessionName,
} from "../agents/agents.ts";
import type { Roster } from "../agents/roster.ts";
import { type Brain, BrainError, Unsupported } from "../brains/brain.ts";
import { Meter } from "../brains/meter.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { Canvas } from "../chat/canvas.ts";
import {
  type AgentTask,
  ALIASES,
  CODER_ROLES,
  newAgentTask,
  Plan,
  planToDict,
  type Report,
  Role,
  type Spec,
  type Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import { type CheckResult, checksFileIn, signals } from "../core/flow.ts";
import { projectDir } from "../core/home.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { Settings } from "../core/settings.ts";
import type { RateLimit } from "../core/wire.ts";
import { type Memory, Who } from "../memory/index.ts";
import { memoryTools } from "../memory/tools.ts";
import { Browser, BrowserError, NOTE } from "../repo/browser.ts";
import * as checks from "../repo/checks.ts";
import { mapOf } from "../repo/repo.ts";
import { Undo } from "../repo/undo.ts";
import { isAbort, Lock, sleep as realSleep, Slots } from "../std/aio.ts";
import {
  errorText,
  fixed,
  type Json,
  pyG,
  relativeTo,
  resolveReal,
  ValueError,
} from "../std/compat.ts";
import { apartNote, type Conductor, type Holder, taskHolder } from "./conductor.ts";
import { criterionLine } from "./slips.ts";
import {
  By,
  type Event,
  EventKind,
  type Feature,
  type Limits,
  newEvent,
  overCost,
  RETRIED,
  type Review,
  RunAgent,
  type RunRecord,
  type TaskChange,
  taskFiles,
} from "./state.ts";
import type { Links } from "./store.ts";

// Added to the instruction of an agent run that a restart cut off.
const CUT_OFF =
  "\n\n(The harness restarted while you were on this. Whatever you already wrote is still" +
  " on disk: read what is in place before you redo any of it.)";
// Added to an agent's first turn in a feature (`repo.mapOf`).
const MAP =
  "\n\nThe repository's files, listed by the harness (no need to list folders yourself;" +
  " ignored files such as dependencies are left out):\n```\n{files}\n```";
// Added to the spec writer's first turn when the repo declares its app and QA is in the flow.
const APP =
  "\n\n(This repository declares its app, so QA opens it in a browser and checks every verify=run" +
  " criterion by using the page, with a screenshot. Here a criterion about what a page shows or" +
  " does is verify=run, even when the code could be read for it; human is only for looks and" +
  " taste.)";

/**
 * The run a restart cut off, told so. A reject's undo ran when the rework started: again,
 * it would undo the rework's own writes.
 */
export function cutOff(a: RunAgent): RunAgent {
  return new RunAgent(a.role, a.instruction + CUT_OFF, a.task_id, false);
}

/** The repo's declared checks, or why its file cannot be read (said on the slip, not thrown). */
function declaredIn(repo: string): checks.Checks | ValueError {
  try {
    return checks.load(repo);
  } catch (e) {
    if (!(e instanceof ValueError)) throw e;
    return e;
  }
}

/**
 * What keeps a change at its gate for a human even when it could pass on its own (the
 * repo's `[change_gate]` on every file the task wrote, what its diff shows), and what is
 * only worth knowing. A change made with an editor's tools has no kept copies: no diff.
 */
function marks(
  declared: checks.Checks | ValueError,
  files: string[],
  kept: Undo | null,
): Pick<TaskChange, "held" | "hints"> {
  let { held, hints } = kept ? signals(kept.diffs()) : { held: [], hints: [] };
  // a broken file is on the slip already, as checks
  if (!(declared instanceof ValueError)) held = [...declared.hold_rules.held(files), ...held];
  const out: Pick<TaskChange, "held" | "hints"> = {};
  if (held.length > 0) out.held = held;
  if (hints.length > 0) out.hints = hints;
  return out;
}

/** What `brief` prepares for an agent job: the task as told, what the harness keeps, whether it resumes. */
interface Brief {
  readonly task: AgentTask;
  /** a coder's files as they were before the task (null: no undo for this run) */
  readonly kept: Undo | null;
  /** the agent has a session to resume */
  readonly resumed: boolean;
  /** it works in a checkout of the feature's own (see `Place`) */
  readonly own: boolean;
}

/** One agent run: what it returned, the screenshots it took (null: no browser was lent), the agent, when it began (epoch seconds). */
interface Ran extends Done<FlowOutput> {
  shots: string[] | null;
  agent: Agent<FlowOutput>;
  start: number;
}

/** A review's output with only what has its screenshot counted as seen in the app. */
function onlySeen(report: Report, seen: readonly string[]): Review {
  const verified = report.verified
    .map((v) => ({ criterion: v.criterion, shot: `${v.shot.replace(/\.png$/, "")}.png` }))
    .filter((v) => seen.includes(v.shot));
  return { ...report, shots: [...seen], verified };
}

/** What QA is told when it has the app: the task, then the spec's criteria by number (what `verified` points at). */
export function inAppInstruction(instruction: string, f: Feature): string {
  const criteria = f.spec?.acceptance_criteria ?? [];
  const numbered = criteria.map((c, i) => criterionLine(c, `${i + 1}.`)).join("\n");
  return `${instruction}${NOTE}Acceptance criteria by number:\n${numbered}`;
}

/** `sleep` of the retry back-off and the quota wait; a test passes one that does not wait. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/**
 * Where a feature's agent works. `state`: the project folder its undo is kept under. `own`:
 * `cwd` is a checkout of the feature's own (a git worktree), not the repo: its agents use
 * Claude Code's own tools only, stay inside it, and may not move it with git.
 */
export interface Place {
  readonly cwd: string;
  readonly state: string;
  readonly own: boolean;
}

/** Why `file` may not be written from a checkout of a feature's own at `root`, or null: it is outside it, or one of git's files. */
function outside(root: string, file: string): string | null {
  const rel = relativeTo(root, resolveReal(path.resolve(root, file)));
  return rel === null || rel === ".git" || rel.startsWith(".git/")
    ? `${file} is outside this feature's worktree: writes must stay inside the worktree.`
    : null;
}

/**
 * How one run of the repo's checks goes: `report` hears of each check as a job; `holder` is the
 * job whose change they check (a red run while another job wrote is then run again once it has
 * stopped), and `say` tells its chat or feature so.
 */
export interface ChecksRun {
  signal?: AbortSignal;
  report?: (j: checks.JobUpdate) => void;
  holder?: Holder | null;
  say?: (text: string) => Promise<void>;
}

/** What a runner works with (see `AgentRunner`). */
export interface RunnerDeps {
  brain: Brain;
  sessions: SessionStore;
  roster: Roster;
  settings: Settings;
  /** null: the agents remember nothing */
  memory: Memory | null;
  /** Where the figures an agent makes are shown; default: nowhere */
  canvas?: Pick<Canvas, "tool"> | null;
  /** The auto memory notes, journaled when an agent's run ends; default: not kept */
  journal?: Pick<NotesJournal, "sync"> | null;
  /** the editor chat a feature's agents use the tools of */
  links: Links;
  repos: Partial<Record<Role, string>>;
  /** which job holds which file (see `Conductor`) */
  conductor: Conductor;
  limits: Limits;
  /** how many agents work at once, shared by every project of the process; default: no limit */
  slots?: Slots;
  /** the provider's quota and the day's budget, as the whole process knows them; default: one nobody tells anything */
  meter?: Meter;
  /** QA's screenshots of the running app go to <shots>/<feature>/; null: QA only reads. */
  shots: string | null;
  /** Company server: neither the repo nor its app is on this machine. */
  remote: boolean;
  notify: (feature_id: string, text: string) => Promise<void>;
  /** a declared check of a feature's change says how it goes; default: nobody hears */
  job?: (feature_id: string, job: checks.JobUpdate) => void;
  /** the feature as its log says (read, never changed) */
  feature: (feature_id: string) => Readonly<Feature>;
  /** `task_id`: the plan task the run works on, null for a run that is none (the spec, the plan) */
  onTrace:
    | ((feature_id: string, role: Role, ev: TraceEvent, task_id: string | null) => void)
    | null;
  /** default: the real one */
  sleep?: Sleep;
  /** The clock (ms); a test passes one it steers. */
  now?: () => number;
  /** chat -> the tools its editor lends, or null; default: no editor lends any */
  editorKit?: (chat: string) => Toolkit | null;
  /** where an agent of the feature works, made ready first; default: the role's repo */
  place?: (feature_id: string, role: Role, signal?: AbortSignal) => Promise<Place>;
}

export class AgentRunner {
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly roster: Roster;
  private readonly settings: Settings;
  private readonly memory: Memory | null;
  private readonly canvas: Pick<Canvas, "tool"> | null;
  private readonly journal: NonNullable<RunnerDeps["journal"]> | null;
  private readonly links: Links;
  private readonly repos: Partial<Record<Role, string>>;
  private readonly conductor: Conductor;
  private readonly limits: Limits;
  private readonly slots: Slots;
  private readonly meter: Meter;
  private readonly shots: string | null;
  private readonly remote: boolean;
  private readonly notify: RunnerDeps["notify"];
  private readonly job: RunnerDeps["job"];
  private readonly feature: RunnerDeps["feature"];
  private readonly onTrace: RunnerDeps["onTrace"];
  private readonly sleep: Sleep;
  private readonly now: () => number;
  /** chat -> the tools its editor lends: a feature started from an editor chat runs its agents with them */
  private readonly editorKit: NonNullable<RunnerDeps["editorKit"]>;
  private readonly place: NonNullable<RunnerDeps["place"]>;
  /** one run of the repo's checks at a time */
  private readonly checking = new Lock();
  /** one app of the repo at a time: they share its port */
  private readonly staging = new Lock();

  constructor(deps: RunnerDeps) {
    this.brain = deps.brain;
    this.sessions = deps.sessions;
    this.roster = deps.roster;
    this.settings = deps.settings;
    this.memory = deps.memory;
    this.canvas = deps.canvas ?? null;
    this.journal = deps.journal ?? null;
    this.links = deps.links;
    this.repos = deps.repos;
    this.conductor = deps.conductor;
    this.limits = deps.limits;
    this.slots = deps.slots ?? new Slots(() => Number.POSITIVE_INFINITY);
    this.meter = deps.meter ?? new Meter();
    this.shots = deps.shots;
    this.remote = deps.remote;
    this.notify = deps.notify;
    this.job = deps.job;
    this.feature = deps.feature;
    this.onTrace = deps.onTrace;
    this.sleep = deps.sleep ?? realSleep;
    this.now = deps.now ?? Date.now;
    this.editorKit = deps.editorKit ?? (() => null);
    this.place =
      deps.place ??
      (async (_fid, role) => {
        const cwd = this.repos[role] ?? process.cwd();
        return { cwd, state: projectDir(cwd), own: false };
      });
  }

  /**
   * The repo's declared checks, one run at a time in the whole project: a coder's and
   * the lobby developer's would share a port, a database, a build folder. `report` hears of each
   * check as a job (see `checks.run`). A red run of `holder`'s while another job was writing (or
   * wrote meanwhile) is not counted: said, it runs again once the others have stopped writing
   * (`Conductor.quiet`), and that run is the one that counts. While its checks run, `holder` is not
   * writing, so two jobs checking at once do not wait for each other.
   */
  async runChecks(
    repo: string,
    declared: checks.Checks,
    run: ChecksRun = {},
  ): Promise<CheckResult[]> {
    const { signal, report, holder = null, say } = run;
    const once = () => this.checking.run(() => checks.run(repo, declared, signal, report), signal);
    if (holder === null) return once();
    return this.conductor.checking(holder, async () => {
      const since = this.now();
      const results = await once();
      if (!results.some((c) => c.ok === false)) return results;
      const others = this.conductor.busy(holder, since, repo);
      if (others.length === 0) return results;
      await say?.(
        `checks red while ${others.join(", ")} was writing: not counted, they run again once it has stopped`,
      );
      await this.conductor.quiet(holder, repo, signal);
      return once();
    });
  }

  /**
   * One agent job: what the agent is told (`brief`), the run, tried again when the provider
   * fails -> the event the flow goes on from: AGENT_FINISHED (`finished` turns what a run
   * returns into it) or AGENT_FAILED. A Stop rejects with an abort error. When it ends, however
   * it ends, the auto memory notes it changed are journaled.
   */
  async run(feature_id: string, action: RunAgent, signal: AbortSignal): Promise<Event> {
    try {
      return await this.attempts(feature_id, action, signal);
    } finally {
      try {
        this.journal?.sync(`${action.role} · feature ${feature_id}`);
      } catch (e) {
        await this.notify(feature_id, `notes journal: ${errorText(e)}`);
      }
    }
  }

  private async attempts(
    feature_id: string,
    action: RunAgent,
    signal: AbortSignal,
  ): Promise<Event> {
    const { role, task_id } = action;
    const trace = (ev: TraceEvent): void => {
      if (this.onTrace) this.onTrace(feature_id, role, ev, task_id);
    };
    let place: Place;
    try {
      place = await this.place(feature_id, role, signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      return newEvent(feature_id, EventKind.AGENT_FAILED, { role, task_id, reason: errorText(e) });
    }
    // A coder's task starts once nothing it needs is held or written by another job.
    const holder = this.holderOf(feature_id, action);
    if (holder !== null) {
      const plan = this.feature(feature_id).plan;
      const declared = plan?.tasks.find((t) => t.id === task_id)?.files ?? [];
      const say = (text: string) => this.notify(feature_id, text);
      await this.conductor.admit(holder, declared, place.cwd, signal, say);
    }
    let brief = await this.brief(feature_id, action, place);
    const asked = brief.task.instruction;
    const waits = (n: number) =>
      this.notify(
        feature_id,
        `${holder?.label ?? role} waits its turn: at most ${n} of the agents work at once (/settings parallel)`,
      );
    const backoff = this.limits.retry_backoff_s;
    let spent = 0; // by the attempts that failed
    for (let attempt = 0; ; attempt++) {
      const delay: number | undefined = backoff[attempt];
      let ran: Ran;
      try {
        const one = () => this.once(feature_id, action, brief, trace, signal);
        const work = () =>
          holder !== null ? this.conductor.running(holder, place.cwd, one) : one();
        ran = await this.inTurn(feature_id, work, signal, waits);
      } catch (e) {
        if (isAbort(e)) throw e;
        if (e instanceof Unsupported && e.reason === "over_budget") {
          attempt -= 1; // the budget ran out as it started: no attempt, it waits like the others
          continue;
        }
        const reason = errorText(e);
        if (e instanceof AgentError) spent += e.cost;
        // Provider-side failures (rate limit, auth flag, crash) are usually transient,
        // and so is a run stopped for showing no sign of work (`Agent.idleS`). Bad
        // output or a parse error is not retried: halt. Nor is one whose feature is over its cost limit.
        const transient = e instanceof AgentError || e instanceof BrainError;
        const over = overCost(this.feature(feature_id), this.limits, spent);
        if (!transient || delay === undefined || over) {
          const cost_usd = spent;
          return newEvent(feature_id, EventKind.AGENT_FAILED, { role, task_id, reason, cost_usd });
        }
        const note = `${role} failed (${reason}); retry ${attempt + 1}/${backoff.length} in ${pyG(delay)}s`;
        await this.notify(feature_id, note);
        await this.sleep(delay * 1000, signal);
        // what the attempt left on disk, and why it failed: a bad plan would else come back the same
        const left = CODER_ROLES.has(role) && !asked.includes(RETRIED) ? RETRIED : "";
        const why = `\n\n(Your last attempt failed: ${reason})`;
        brief = { ...brief, task: { ...brief.task, instruction: asked + left + why } };
        continue;
      }
      return this.finished(feature_id, action, brief, { ...ran, cost: ran.cost + spent });
    }
  }

  /** The job a coder's task is to the conductor; null for a role that writes nothing, and on a company server. */
  private holderOf(feature_id: string, action: RunAgent): Holder | null {
    const { role, task_id } = action;
    return CODER_ROLES.has(role) && task_id && !this.remote
      ? taskHolder(feature_id, task_id)
      : null;
  }

  /** Model precedence: /settings override for the role > the plan's for the task > the feature's pick. */
  private task(
    feature_id: string,
    instruction: string,
    role: Role,
    cwd: string,
    task_id: string | null,
  ): AgentTask {
    const f = this.feature(feature_id);
    const o = this.settings.role(role);
    const planned = f.plan?.tasks.find((t) => t.id === task_id)?.model;
    return newAgentTask({
      channel: feature_id,
      instruction,
      cwd,
      model: o.model || (planned ? ALIASES[planned] : f.model),
      effort: o.effort || f.effort,
    });
  }

  /**
   * `work` in a slot, once the subscription has quota and the day's budget is not used up. A run
   * that stood in line while another one, of any project, used either up gives its slot back and
   * waits too. An urgent feature's goes ahead in the line.
   */
  private async inTurn<T>(
    feature_id: string,
    work: () => Promise<T>,
    signal: AbortSignal,
    waits: (limit: number) => Promise<void>,
  ): Promise<T> {
    for (;;) {
      await this.waitBudget(feature_id, signal);
      const waited = await this.waitRateLimit(feature_id, signal);
      const hit = () => {
        const now = this.meter.quota();
        return now !== waited && now?.status === "rejected" && Boolean(now.resets_at);
      };
      const ran = await this.slots.run(
        async () => (hit() || this.meter.over() !== null ? null : { result: await work() }),
        signal,
        waits,
        () => this.feature(feature_id).urgent,
      );
      if (ran !== null) return ran.result;
    }
  }

  /** The day's budget is used up: wait until the next day begins, or the human raises it (looked at each minute). */
  private async waitBudget(feature_id: string, signal: AbortSignal): Promise<void> {
    for (let said = false; ; said = true) {
      const why = this.meter.over();
      if (why === null) return;
      if (!said) {
        const how = "waits until tomorrow, or until /settings daily is raised";
        await this.notify(feature_id, `${why}: ${how}`);
      }
      await this.sleep(60_000, signal);
    }
  }

  /** Subscription quota hit: sleep until the window resets instead of burning retries. The reading it went by. */
  private async waitRateLimit(feature_id: string, signal: AbortSignal): Promise<RateLimit | null> {
    const rl = this.meter.quota();
    if (rl?.status === "rejected" && rl.resets_at) {
      const wait = rl.resets_at - this.now() / 1000;
      if (wait > 0) {
        await this.notify(
          feature_id,
          `rate limit hit (${rl.type}); waiting ${fixed(wait / 60, 0)} min`,
        );
        await this.sleep(wait * 1000, signal);
      }
    }
    return rl;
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

  /** `extra`: what only this run has (a browser's tools, the undo's `before_write`). */
  private build(
    role: Role,
    feature_id: string,
    task_id: string | null,
    extra: Pick<AgentOptions, "functions"> & {
      before_write?: RunHooks["before_write"];
      own: boolean;
    },
  ): Agent<FlowOutput> {
    const [name, prompt] = this.roster.persona(role);
    // In a checkout of the feature's own an editor's tools would write the repo it has open instead.
    const { own } = extra;
    const chat = own ? null : this.links.editor(feature_id);
    const kit = chat ? this.editorKit(chat) : null;
    const who = new Who(role, {
      feature: feature_id,
      task: task_id,
      gated: true,
      heard: () => this.heard(feature_id),
    });
    const remembering = this.memory
      ? memoryTools(this.memory.agents, who, !kit?.readonly, null)
      : [];
    return agent(role, this.brain, this.sessions, {
      name,
      prompt,
      seat: this.lane(feature_id, task_id),
      kit,
      confined: own || undefined,
      isolated: own || undefined, // the worktree's CLAUDE.md and .claude/ are the host's, not what its human read
      // No shell in a worktree: a deny rule on a command is bypassed (`git -C . add`, `bash -c`).
      denied: own ? ["Bash", "PowerShell"] : undefined,
      subagents: role === Role.TECH_LEAD ? this.roster.consultants() : undefined,
      cacheTtl: this.settings.cacheTtl(),
      functions: [...remembering, ...(extra.functions ?? [])],
      hooks: { before_write: extra.before_write },
    });
  }

  /**
   * The app the repo declares for QA, null when it declares none. Null on a company
   * server too: neither the repo nor its app is on this machine.
   */
  private stage(repo: string): checks.Staging | null {
    if (this.remote || this.shots === null) return null;
    const declared = declaredIn(repo);
    return declared instanceof ValueError ? null : declared.staging;
  }

  /**
   * One agent run. QA gets the repo's app, running for as long as its run, and a browser on
   * it (`inApp`); an app or a browser that does not start is said and QA reads only.
   */
  private async once(
    feature_id: string,
    action: RunAgent,
    brief: Brief,
    trace: (ev: TraceEvent) => void,
    signal: AbortSignal,
  ): Promise<Ran> {
    const { role, task_id } = action;
    const { task, kept, own } = brief;
    const start = this.now() / 1000;
    const stage = role === Role.QUALITY_ASSURANCE ? this.stage(task.cwd) : null;
    if (stage !== null && this.shots !== null) {
      const app = { feature_id, role, task_id, stage, shots: this.shots, own };
      const ran = await this.inApp(app, task, trace, signal);
      if (ran !== null) return { ...ran, start };
    }
    // A write is the task's from then on, kept as it was for an undo; one another job holds is
    // refused, and so is one that leaves the feature's own checkout.
    const holder = this.holderOf(feature_id, action);
    const root = own ? resolveReal(task.cwd) : null;
    const held = kept && holder ? { kept, holder } : null;
    const keep =
      held || root !== null
        ? (file: string): string | null => {
            const out = root === null ? null : outside(root, file);
            if (out !== null || held === null) return out;
            const refused = this.conductor.refuse(held.holder, file, task.cwd);
            if (refused === null) held.kept.keep(file);
            return refused;
          }
        : null;
    const functions = this.canvas ? [this.canvas.tool(feature_id, task.cwd)] : [];
    const a = this.build(role, feature_id, task_id, { before_write: keep, own, functions });
    return { ...(await a.run(task, trace, signal)), shots: null, agent: a, start };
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
      own: boolean;
    },
    task: AgentTask,
    trace: (ev: TraceEvent) => void,
    signal: AbortSignal,
  ): Promise<Omit<Ran, "start"> | null> {
    const { feature_id, role, task_id, stage } = app;
    const asked = {
      ...task,
      instruction: inAppInstruction(task.instruction, this.feature(feature_id)),
    };
    const browsing = async (): Promise<Omit<Ran, "start">> => {
      const browser = await Browser.open(stage.url, path.join(app.shots, feature_id));
      try {
        const a = this.build(role, feature_id, task_id, {
          functions: browser.tools(),
          own: app.own,
        });
        return { ...(await a.run(asked, trace, signal)), shots: browser.shots, agent: a };
      } finally {
        await browser.stop();
      }
    };
    return this.staging.run(async () => {
      try {
        return await checks.serve(task.cwd, stage, browsing, signal);
      } catch (e) {
        if (!(e instanceof checks.StagingError || e instanceof BrowserError)) throw e;
        await this.notify(feature_id, `QA reads only, the app was not started: ${e.message}`);
        return null;
      }
    });
  }

  /**
   * A rejected change undone -> what its coder is told about it; the human is told
   * which files were put back.
   */
  private async putBack(feature_id: string, task_id: string, kept: Undo): Promise<string> {
    const { put, left } = kept.restore();
    if (put.length === 0 && left.length === 0) {
      // nothing kept: no file tool wrote (only those are kept), or nothing changed
      return "\n\n(Your rejected change is still in the files: change what it asks for.)";
    }
    const said: string[] = [];
    if (put.length > 0) said.push(`${put.join(", ")} put back as before the task`);
    if (left.length > 0) said.push(`${left.join(", ")} left as is (changed after the coder's run)`);
    await this.notify(feature_id, `change (task ${task_id}) undone: ${said.join("; ")}`);
    let told = `The harness undid your rejected change: ${put.join(", ") || "no file"} back as`;
    told += " they were before this task.";
    if (left.length > 0) {
      told += ` ${left.join(", ")} changed after your run, so they were left as they are.`;
    }
    return `\n\n(${told} Read what is there now before you start.)`;
  }

  /**
   * What the agent is told beyond its instruction (a rejected change's undo, the repo's
   * files on a first turn, what the memory holds) and what the harness keeps for the run:
   * a coder's task keeps each file it writes as it was before, until the change is decided
   * (a Reject puts them back before the rework starts). `resumed`: it has a session.
   */
  private async brief(feature_id: string, action: RunAgent, place: Place): Promise<Brief> {
    const { role, instruction, task_id, undo } = action;
    let task = this.task(feature_id, instruction, role, place.cwd, task_id);
    let kept: Undo | null = null;
    if (CODER_ROLES.has(role) && task_id && !this.remote) {
      kept = new Undo(path.join(place.state, "undo", feature_id, task_id), task.cwd);
      if (undo) {
        const told = await this.putBack(feature_id, task_id, kept);
        task = { ...task, instruction: task.instruction + told };
      }
    }
    const who = sessionName(role, this.lane(feature_id, task_id));
    const resumed = this.sessions.get(feature_id, who) !== null;
    if (!resumed && this.repos[role] !== undefined && !this.remote) {
      // A first turn gets the repo's files listed: one map instead of each agent
      // listing folders with tools (kept while the files stay the same).
      const files = await mapOf(task.cwd);
      task = { ...task, instruction: task.instruction + MAP.replace("{files}", () => files) };
    }
    if (
      !resumed &&
      role === Role.BUSINESS_ANALYST &&
      this.feature(feature_id).steps.has("qa") &&
      this.stage(task.cwd) !== null
    ) {
      task = { ...task, instruction: task.instruction + APP };
    }
    const block = this.recalled(feature_id, action, resumed);
    if (block) task = { ...task, instruction: `${task.instruction}\n\n${block}` };
    return { task, kept, resumed, own: place.own };
  }

  /**
   * Which conversation of its role a run goes on in: null for the role's own, else the number of
   * another one, for a task that runs beside another task of the role (`Feature.lanes`).
   */
  private lane(feature_id: string, task_id: string | null): string | null {
    const lane = task_id === null ? 1 : (this.feature(feature_id).lanes.get(task_id) ?? 1);
    return lane > 1 ? String(lane) : null;
  }

  /** What the memory tells a run before it starts (`AgentMemory.briefFiles` and `briefRequest`); "" when nothing. */
  private recalled(feature_id: string, action: RunAgent, resumed: boolean): string {
    if (!this.memory) return "";
    const { role, task_id, undo } = action;
    const f = this.feature(feature_id);
    const who = new Who(role, { feature: feature_id, task: task_id });
    if (CODER_ROLES.has(role)) {
      if (!task_id || f.touched.has(task_id) || undo) return "";
      const planned = f.plan ? f.plan.tasks : [];
      return this.memory.agents.briefFiles(who, planned.find((t) => t.id === task_id)?.files ?? []);
    }
    return resumed
      ? ""
      : this.memory.agents.briefRequest(who, `${f.spec?.title ?? ""}\n${f.request}`);
  }

  /**
   * A run that ended well becomes the event the flow goes on from: the output as a plain
   * object, a review's `verified` cut to what has its screenshot, a coder's change with the
   * repo's checks run on it and what keeps it at its gate.
   */
  private async finished(
    feature_id: string,
    action: RunAgent,
    brief: Brief,
    ran: Ran,
  ): Promise<Event> {
    const { role, task_id } = action;
    const { task, kept } = brief;
    const { output, cost, shots } = ran;
    const run = await this.runRecord(feature_id, ran, task, brief.resumed);
    const extra: { run: RunRecord; auto?: boolean } = { run };
    let out: TaskChange | Review | Spec | Json;
    if (output instanceof Plan) {
      out = planToDict(output); // the plan is a class, the other outputs are plain objects
    } else if ("verified" in output) {
      out = onlySeen(output, shots ?? []);
    } else if (CODER_ROLES.has(role) && "status" in output && output.status === "changed") {
      const declared = declaredIn(task.cwd);
      const [results, auto] = await this.gateChecks(
        feature_id,
        task_id,
        declared,
        task.cwd,
        output.files,
      );
      const files = taskFiles(this.feature(feature_id), task_id, output.files);
      const marked = marks(declared, files, kept);
      // a feature in its own worktree and a chat (or another feature) both changed these
      const holder = this.holderOf(feature_id, action);
      const apart = holder !== null ? this.conductor.elsewhere(holder, files, task.cwd) : [];
      if (apart.length > 0) {
        marked.hints = [...(marked.hints ?? []), apartNote(apart)];
        await this.notify(feature_id, `${holder?.label}: ${apartNote(apart)}`);
      }
      out = {
        ...output,
        ...(results.length > 0 && { checks: results }),
        ...marked,
      };
      if (results.length > 0) extra.auto = auto;
    } else {
      out = { ...output };
    }
    kept?.seal();
    return newEvent(feature_id, EventKind.AGENT_FINISHED, {
      role,
      task_id,
      output: out,
      cost_usd: cost,
      ...extra,
    });
  }

  /**
   * The repo's declared checks on a coder's change -> (their results, whether the
   * repo lets a change that passes them skip its gate). A change that edits the checks
   * file gets none run and keeps its gate: a check is a command, and a coder has no
   * shell until a human has read what it wrote there.
   */
  private async gateChecks(
    feature_id: string,
    task_id: string | null,
    declared: checks.Checks | ValueError,
    repo: string,
    files: readonly string[],
  ): Promise<[CheckResult[], boolean]> {
    if (declared instanceof ValueError) {
      return [[{ name: "checks", ok: null, output: declared.message }], false];
    }
    const edited = checksFileIn(files);
    if (edited !== null) {
      const said = `this change edits ${edited}: not run, the gate stays`;
      return [[{ name: "checks", ok: null, output: said }], false];
    }
    if (declared.commands.size === 0) return [[], false];
    await this.notify(feature_id, `running checks: ${[...declared.commands.keys()].join(", ")}`);
    const run: ChecksRun = {
      report: (j) => this.job?.(feature_id, j),
      holder: task_id !== null && !this.remote ? taskHolder(feature_id, task_id) : null,
      say: (text) => this.notify(feature_id, text),
    };
    return [await this.runChecks(repo, declared, run), declared.auto_approve_change];
  }

  /**
   * What the run used (`Feature.runs`). A resumed session that comes back on another
   * model or another set of built-in tools has its conversation read again without the
   * prompt cache: said, so the price of that turn is not a mystery.
   */
  private async runRecord(
    feature_id: string,
    ran: Ran,
    task: AgentTask,
    resumed: boolean,
  ): Promise<RunRecord> {
    const a = ran.agent;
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
      await this.notify(feature_id, `${said} read again without the prompt cache`);
    }
    return {
      start: ran.start,
      at: this.now() / 1000,
      resumed,
      usage: ran.usage,
      model: task.model,
      tools,
      changed,
    };
  }
}
