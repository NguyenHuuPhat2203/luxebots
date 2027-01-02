import path from "node:path";
import {
  type Agent,
  AgentError,
  type AgentOptions,
  type AgentOutcome,
  agentFor,
  type FlowOutput,
  type RunHooks,
  SQUAD_SEATS,
  sessionName,
} from "../agents/agents.ts";
import type { Roster } from "../agents/roster.ts";
import { type Brain, BrainError, UnsupportedRequestError } from "../brains/brain.ts";
import { Meter } from "../brains/meter.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { Canvas } from "../chat/canvas.ts";
import {
  type AgentAssignment,
  CODER_ROLES,
  newAgentTask,
  Plan,
  planToJson,
  type ReviewReport,
  Role,
  type Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import { type CheckResult, checksFileIn, signals } from "../core/flow.ts";
import { projectDir } from "../core/home.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { Settings } from "../core/settings.ts";
import type { RateLimit, SquadKind } from "../core/wire.ts";
import { Caller, type Memory } from "../memory/index.ts";
import { memoryTools } from "../memory/tools.ts";
import { Browser, BrowserError, NOTE } from "../repo/browser.ts";
import { setBounded } from "../repo/cache.ts";
import * as checks from "../repo/checks.ts";
import { repoMap, workingTreeId } from "../repo/repo.ts";
import { TaskUndo } from "../repo/undo.ts";
import { isAbort, Lock, sleep as realSleep, Slots } from "../std/aio.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import { relativeTo, resolveReal } from "../std/files.ts";
import { compactNumber, decimals } from "../std/text.ts";
import type { Json } from "../std/values.ts";
import { apartNote, type Conductor, type Holder, taskHolder } from "./conductor.ts";
import { criterionLine, undoneText } from "./slips.ts";
import {
  DecisionSource,
  EventKind,
  type Feature,
  type FeatureEvent,
  type Limits,
  newEvent,
  overCost,
  RETRIED,
  type Review,
  type RunAgent,
  type RunRecord,
  restartedRun,
  type TaskChange,
  taskFiles,
} from "./state.ts";
import type { FeatureChats } from "./store.ts";

const CUT_OFF_NOTE =
  "\n\n(The harness restarted while you were on this. Whatever you already wrote is still" +
  " on disk: read what is in place before you redo any of it.)";
const repoMapNote = (files: string): string =>
  "\n\nThe repository's files, listed by the harness (no need to list folders yourself;" +
  ` ignored files such as dependencies are left out):\n\`\`\`\n${files}\n\`\`\``;
const QA_APP_NOTE =
  "\n\n(This repository declares its app, so QA opens it in a browser and checks every verify=run" +
  " criterion by using the page, with a screenshot. Here a criterion about what a page shows or" +
  " does is verify=run, even when the code could be read for it; human is only for looks and" +
  " taste.)";
const UNDO_NOTHING_NOTE =
  "\n\n(Your rejected change is still in the files: change what it asks for.)";
const BUDGET_LOOK_PERIOD_MS = 60_000;
const MAX_TASK_STARTS = 64;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SHELL_TOOLS: readonly string[] = ["Bash", "PowerShell"];
const QA_OPENS_THE_APP: Record<SquadKind, boolean> = { software: true, research: false };

export function cutOff(action: RunAgent): RunAgent {
  return restartedRun(action, CUT_OFF_NOTE);
}

function declaredIn(
  repo: string,
  refusal: checks.ChecksRefusal,
): checks.Checks | InvalidValueError {
  try {
    return checks.load(repo, { refusal });
  } catch (error) {
    if (!(error instanceof InvalidValueError)) throw error;
    return error;
  }
}

function heldAndHints(
  declared: checks.Checks | InvalidValueError,
  files: string[],
  kept: TaskUndo | null,
): Pick<TaskChange, "held" | "hints"> {
  const seen = kept ? signals(kept.diffs()) : { held: [], hints: [] };
  const held =
    declared instanceof InvalidValueError
      ? seen.held
      : [...declared.holdRules.reasonsToHold(files), ...seen.held];
  const marks: Pick<TaskChange, "held" | "hints"> = {};
  if (held.length > 0) marks.held = held;
  if (seen.hints.length > 0) marks.hints = seen.hints;
  return marks;
}

interface Brief {
  readonly task: AgentAssignment;
  readonly kept: TaskUndo | null;
  readonly isResumed: boolean;
  readonly isOwnWorktree: boolean;
}

interface RunOutcome extends AgentOutcome<FlowOutput> {
  shots: string[] | null;
  agent: Agent<FlowOutput>;
  start: number;
}

interface AgentJob {
  featureId: string;
  action: RunAgent;
  holder: Holder | null;
  cwd: string;
  trace: (event: TraceEvent) => void;
  signal: AbortSignal;
}

interface AgentBuild {
  featureId: string;
  role: Role;
  taskId: string | null;
  isOwnWorktree: boolean;
  functions: NonNullable<AgentOptions["functions"]>;
  beforeWrite?: RunHooks["beforeWrite"];
}

interface QaRun {
  featureId: string;
  role: Role;
  taskId: string | null;
  stage: checks.Staging;
  shots: string;
  isOwnWorktree: boolean;
}

interface Shaped {
  output: unknown;
  isAutoApproved?: boolean;
}

function onlySeen(report: ReviewReport, seen: readonly string[]): Review {
  const verified = report.verified
    .map((entry) => ({
      criterion: entry.criterion,
      shot: `${entry.shot.replace(/\.png$/, "")}.png`,
    }))
    .filter((entry) => seen.includes(entry.shot));
  return { ...report, shots: [...seen], verified };
}

export function qaAppInstruction(instruction: string, feature: Feature): string {
  const criteria = feature.spec?.acceptanceCriteria ?? [];
  const numbered = criteria
    .map((criterion, index) => criterionLine(criterion, `${index + 1}.`))
    .join("\n");
  return `${instruction}${NOTE}Acceptance criteria by number:\n${numbered}`;
}

export type Sleep = (durationMs: number, signal?: AbortSignal) => Promise<void>;

export interface AgentWorkplace {
  readonly cwd: string;
  readonly state: string;
  readonly isOwnWorktree: boolean;
}

function outsideWorktreeRefusal(root: string, file: string): string | null {
  const relativePath = relativeTo(root, resolveReal(path.resolve(root, file)));
  return relativePath === null || relativePath === ".git" || relativePath.startsWith(".git/")
    ? `${file} is outside this feature's worktree: writes must stay inside the worktree.`
    : null;
}

function outsideFenceRefusal(cwd: string, fence: RegExp, file: string): string | null {
  const relativePath = relativeTo(resolveReal(cwd), resolveReal(path.resolve(cwd, file)));
  return relativePath !== null && fence.test(relativePath)
    ? null
    : `${file} is not in a review folder: write only into research/<topic>/review/.`;
}

function toolsApart(before: readonly string[], after: readonly string[]): string[] {
  const was = new Set(before);
  const now = new Set(after);
  return [...was]
    .filter((tool) => !now.has(tool))
    .concat([...now].filter((tool) => !was.has(tool)))
    .sort();
}

export interface ChecksRun {
  signal?: AbortSignal;
  report?: (job: checks.JobUpdate) => void;
  holder?: Holder | null;
  say?: (text: string) => Promise<void>;
  before?: checks.TakenFingerprint;
  since?: string | null;
}

export interface AgentRunnerDependencies {
  refusal: checks.ChecksRefusal;
  brain: Brain;
  sessions: SessionStore;
  roster: Roster;
  settings: Settings;
  memory: Memory | null;
  canvas?: Pick<Canvas, "tool"> | null;
  journal?: Pick<NotesJournal, "sync"> | null;
  links: FeatureChats;
  repo: string | null;
  conductor: Conductor;
  limits: Limits;
  slots?: Slots;
  meter?: Meter;
  shots: string | null;
  isCompanyServer: boolean;
  notify: (featureId: string, text: string) => Promise<void>;
  job?: (featureId: string, job: checks.JobUpdate) => void;
  feature: (featureId: string) => Readonly<Feature>;
  onTrace:
    | ((featureId: string, role: Role, event: TraceEvent, taskId: string | null) => void)
    | null;
  sleep?: Sleep;
  now?: () => number;
  editorKit?: (chat: string) => Toolkit | null;
  place?: (featureId: string, signal?: AbortSignal) => Promise<AgentWorkplace>;
}

type DefaultedDependency = "slots" | "meter" | "sleep" | "now" | "editorKit" | "place";

type ResolvedDependencies = AgentRunnerDependencies &
  Required<Pick<AgentRunnerDependencies, DefaultedDependency>>;

function withDefaults(dependencies: AgentRunnerDependencies): ResolvedDependencies {
  const { repo } = dependencies;
  return {
    ...dependencies,
    slots: dependencies.slots ?? new Slots(() => Number.POSITIVE_INFINITY),
    meter: dependencies.meter ?? new Meter(),
    sleep: dependencies.sleep ?? realSleep,
    now: dependencies.now ?? Date.now,
    editorKit: dependencies.editorKit ?? ((): null => null),
    place:
      dependencies.place ??
      (async (): Promise<AgentWorkplace> => {
        const cwd = repo ?? process.cwd();
        return { cwd, state: projectDir(cwd), isOwnWorktree: false };
      }),
  };
}

export class AgentRunner {
  private readonly dependencies: ResolvedDependencies;
  private readonly checking: Lock = new Lock();
  private readonly staging: Lock = new Lock();
  private readonly taskStarts: Map<string, string | null> = new Map();

  constructor(dependencies: AgentRunnerDependencies) {
    this.dependencies = withDefaults(dependencies);
  }

  async runChecks(
    repo: string,
    declared: checks.Checks,
    run: ChecksRun = {},
  ): Promise<CheckResult[]> {
    const { signal, report, holder = null, say, before, since } = run;
    const { conductor, now } = this.dependencies;
    const once = (taken?: checks.TakenFingerprint): Promise<CheckResult[]> =>
      this.checking.run(
        () => checks.runChecks(repo, { declared, signal, report, before: taken, since }),
        signal,
      );
    if (holder === null) return once(before);
    return conductor.checking(holder, async () => {
      const sinceMs = now();
      const results = await once(before);
      if (!results.some((check) => check.ok === false)) return results;
      const others = conductor.busy(holder, sinceMs, repo);
      if (others.length === 0) return results;
      await say?.(
        `checks red while ${others.join(", ")} was writing: not counted, they run again once it has stopped`,
      );
      await conductor.quiet(holder, repo, signal);
      return once();
    });
  }

  async run(featureId: string, action: RunAgent, signal: AbortSignal): Promise<FeatureEvent> {
    try {
      return await this.attempts(featureId, action, signal);
    } finally {
      try {
        this.dependencies.journal?.sync(`${action.role} · feature ${featureId}`);
      } catch (error) {
        await this.dependencies.notify(featureId, `notes journal: ${errorText(error)}`);
      }
    }
  }

  private async attempts(
    featureId: string,
    action: RunAgent,
    signal: AbortSignal,
  ): Promise<FeatureEvent> {
    const { role, taskId } = action;
    let place: AgentWorkplace;
    try {
      place = await this.dependencies.place(featureId, signal);
    } catch (error) {
      if (isAbort(error)) throw error;
      const reason = errorText(error);
      return newEvent(featureId, EventKind.AGENT_FAILED, { role, taskId, reason });
    }
    const holder = this.holderOf(featureId, action);
    if (holder !== null) await this.admit(holder, featureId, taskId, place.cwd, signal);
    const trace = (event: TraceEvent): void => {
      this.dependencies.onTrace?.(featureId, role, event, taskId);
    };
    const job = { featureId, action, holder, cwd: place.cwd, trace, signal };
    const brief = await this.brief(featureId, action, place);
    await this.noteTaskStart(job);
    return this.untilDone(job, brief);
  }

  private async noteTaskStart({ featureId, action, cwd }: AgentJob): Promise<void> {
    const { role, taskId } = action;
    const key = JSON.stringify([featureId, taskId]);
    if (!CODER_ROLES.has(role) || this.taskStarts.has(key)) return;
    const declared = declaredIn(cwd, this.dependencies.refusal);
    if (declared instanceof InvalidValueError) return;
    if (![...declared.commands.values()].some((command) => command.newOnly)) return;
    const value = await workingTreeId(cwd);
    setBounded(this.taskStarts, { key, value }, MAX_TASK_STARTS);
  }

  private async admit(
    holder: Holder,
    featureId: string,
    taskId: string | null,
    cwd: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { conductor, feature, notify } = this.dependencies;
    const declared = feature(featureId).plan?.tasks.find((task) => task.id === taskId)?.files;
    const say = (text: string): Promise<void> => notify(featureId, text);
    await conductor.admit(holder, declared ?? [], cwd, signal, say);
  }

  private async untilDone(job: AgentJob, first: Brief): Promise<FeatureEvent> {
    const { featureId, action, signal } = job;
    const { role, taskId } = action;
    const asked = first.task.instruction;
    let brief = first;
    let failedAttemptsCost = 0;
    for (let attempt = 0; ; attempt++) {
      const tried = await this.tryRun(job, brief);
      if ("outcome" in tried) {
        const cost = tried.outcome.costUsd + failedAttemptsCost;
        return this.finishedEvent(job, brief, { ...tried.outcome, costUsd: cost });
      }
      const reason = errorText(tried.failure);
      if (tried.failure instanceof AgentError) failedAttemptsCost += tried.failure.costUsd;
      const delayS = this.retryDelayS(featureId, tried.failure, attempt, failedAttemptsCost);
      if (delayS === null) {
        const costUsd = failedAttemptsCost;
        return newEvent(featureId, EventKind.AGENT_FAILED, { role, taskId, reason, costUsd });
      }
      const retries = this.dependencies.limits.retryDelaysS.length;
      const note = `${role} failed (${reason}); retry ${attempt + 1}/${retries} in ${compactNumber(delayS)}s`;
      await this.dependencies.notify(featureId, note);
      await this.dependencies.sleep(delayS * MS_PER_SECOND, signal);
      const left = CODER_ROLES.has(role) && !asked.includes(RETRIED) ? RETRIED : "";
      const why = `\n\n(Your last attempt failed: ${reason})`;
      brief = { ...brief, task: { ...brief.task, instruction: asked + left + why } };
    }
  }

  private retryDelayS(
    featureId: string,
    failure: unknown,
    attempt: number,
    failedAttemptsCost: number,
  ): number | null {
    const { limits, feature } = this.dependencies;
    const delayS: number | undefined = limits.retryDelaysS[attempt];
    const isTransient = failure instanceof AgentError || failure instanceof BrainError;
    if (!isTransient || delayS === undefined) return null;
    return overCost(feature(featureId), limits, failedAttemptsCost) ? null : delayS;
  }

  private async tryRun(
    job: AgentJob,
    brief: Brief,
  ): Promise<{ outcome: RunOutcome } | { failure: unknown }> {
    const { featureId, action, holder, cwd, signal } = job;
    const { conductor, notify } = this.dependencies;
    const once = (): Promise<RunOutcome> => this.runOnce(job, brief);
    const work = (): Promise<RunOutcome> =>
      holder !== null ? conductor.running(holder, cwd, once) : once();
    const waits = (limit: number): Promise<void> =>
      notify(
        featureId,
        `${holder?.label ?? action.role} waits its turn: at most ${limit} of the agents work at once (/settings parallel)`,
      );
    try {
      return { outcome: await this.inSlotWithQuota(featureId, work, signal, waits) };
    } catch (error) {
      if (isAbort(error)) throw error;
      return { failure: error };
    }
  }

  private holderOf(featureId: string, action: RunAgent): Holder | null {
    const { role, taskId } = action;
    const isHolding = CODER_ROLES.has(role) && taskId && !this.dependencies.isCompanyServer;
    return isHolding ? taskHolder(featureId, taskId) : null;
  }

  private agentTask(featureId: string, action: RunAgent, cwd: string): AgentAssignment {
    const { role, instruction, taskId } = action;
    const feature = this.dependencies.feature(featureId);
    const roleSettings = this.dependencies.settings.role(role);
    const planned = feature.plan?.tasks.find((task) => task.id === taskId)?.model;
    return newAgentTask({
      channel: featureId,
      instruction,
      cwd,
      model: roleSettings.model || planned || feature.model,
      effort: roleSettings.effort || feature.effort,
    });
  }

  private async inSlotWithQuota<T>(
    featureId: string,
    work: () => Promise<T>,
    signal: AbortSignal,
    waits: (limit: number) => Promise<void>,
  ): Promise<T> {
    const { slots, meter, feature } = this.dependencies;
    for (;;) {
      await this.waitBudget(featureId, signal);
      const waited = await this.waitRateLimit(featureId, signal);
      const isQuotaHit = (): boolean => {
        const now = meter.quota();
        return now !== waited && now?.status === "rejected" && Boolean(now.resetsAt);
      };
      const ran = await slots.run(
        async () => {
          if (isQuotaHit() || meter.budgetRefusal() !== null) return null;
          try {
            return { result: await work() };
          } catch (error) {
            if (error instanceof UnsupportedRequestError && error.reason === "over_budget") {
              return null;
            }
            throw error;
          }
        },
        { signal, beforeWait: waits, isUrgent: () => feature(featureId).urgent },
      );
      if (ran !== null) return ran.result;
    }
  }

  private async waitBudget(featureId: string, signal: AbortSignal): Promise<void> {
    const { meter, notify, sleep } = this.dependencies;
    for (let isSaid = false; ; isSaid = true) {
      const why = meter.budgetRefusal();
      if (why === null) return;
      if (!isSaid) {
        const how = "waits until tomorrow, or until /settings daily is raised";
        await notify(featureId, `${why}: ${how}`);
      }
      await sleep(BUDGET_LOOK_PERIOD_MS, signal);
    }
  }

  private async waitRateLimit(featureId: string, signal: AbortSignal): Promise<RateLimit | null> {
    const { meter, now, notify, sleep } = this.dependencies;
    const reading = meter.quota();
    if (reading?.status !== "rejected" || !reading.resetsAt) return reading;
    const waitS = reading.resetsAt - now() / MS_PER_SECOND;
    if (waitS > 0) {
      const minutes = decimals(waitS / SECONDS_PER_MINUTE, 0);
      await notify(featureId, `rate limit hit (${reading.type}); waiting ${minutes} min`);
      await sleep(waitS * MS_PER_SECOND, signal);
    }
    return reading;
  }

  private humanWords(featureId: string): string {
    const feature = this.dependencies.feature(featureId);
    const said = feature.decisions
      .filter((decision) => decision.passedBy === DecisionSource.HUMAN && decision.reason)
      .map((decision) => decision.reason);
    return [feature.issue ? "" : feature.request, ...said].join("\n");
  }

  private buildAgent(build: AgentBuild): Agent<FlowOutput> {
    const { role, featureId, taskId, isOwnWorktree } = build;
    const { roster, links, editorKit, memory, brain, sessions, settings } = this.dependencies;
    const { squad } = this.dependencies.feature(featureId);
    const seating = SQUAD_SEATS[squad][role];
    const { name, prompt } = roster.persona(role, squad);
    const hasShell = seating?.extraTools?.some((tool) => SHELL_TOOLS.includes(tool)) ?? false;
    const chat = isOwnWorktree ? null : links.editorOf(featureId);
    const kit = chat ? editorKit(chat) : null;
    const caller = new Caller(role, {
      feature: featureId,
      task: taskId,
      writesWaitForGate: true,
      humanWords: (): string => this.humanWords(featureId),
    });
    const remembering = memory
      ? memoryTools(memory.agents, caller, { canWrite: !kit?.lendsNoWriters, told: null })
      : [];
    return agentFor(role, brain, sessions, {
      name,
      prompt,
      seat: this.conversationLane(featureId, taskId),
      kit,
      confined: isOwnWorktree || undefined,
      isolated: isOwnWorktree || undefined,
      denied: isOwnWorktree && !hasShell ? [...SHELL_TOOLS] : undefined,
      subagents: seating?.subagents ?? (role === Role.TECH_LEAD ? roster.consultants() : undefined),
      rules: seating?.rules,
      extraTools: seating?.extraTools,
      cacheTtl: settings.cacheTtl(),
      functions: [...remembering, ...build.functions],
      hooks: { beforeWrite: build.beforeWrite },
    });
  }

  private declaredApp(repo: string): checks.Staging | null {
    if (this.dependencies.isCompanyServer || this.dependencies.shots === null) return null;
    const declared = declaredIn(repo, this.dependencies.refusal);
    return declared instanceof InvalidValueError ? null : declared.staging;
  }

  private async runOnce(job: AgentJob, brief: Brief): Promise<RunOutcome> {
    const { featureId, action, trace, signal } = job;
    const { role, taskId } = action;
    const { task, isOwnWorktree } = brief;
    const { now, shots, canvas } = this.dependencies;
    const start = now() / MS_PER_SECOND;
    const { squad } = this.dependencies.feature(featureId);
    const opensTheApp = role === Role.QUALITY_ASSURANCE && QA_OPENS_THE_APP[squad];
    const stage = opensTheApp ? this.declaredApp(task.cwd) : null;
    if (stage !== null && shots !== null) {
      const qaRun = { featureId, role, taskId, stage, shots, isOwnWorktree };
      const ran = await this.inApp(qaRun, task, trace, signal);
      if (ran !== null) return { ...ran, start };
    }
    const agent = this.buildAgent({
      featureId,
      role,
      taskId,
      isOwnWorktree,
      beforeWrite: this.writeGuard(job, brief),
      functions: canvas ? [canvas.tool(featureId, task.cwd)] : [],
    });
    return { ...(await agent.run(task, trace, signal)), shots: null, agent, start };
  }

  private writeGuard(job: AgentJob, brief: Brief): RunHooks["beforeWrite"] | null {
    const { holder } = job;
    const { task, kept, isOwnWorktree } = brief;
    const root = isOwnWorktree ? resolveReal(task.cwd) : null;
    const held = kept && holder ? { kept, holder } : null;
    const { squad } = this.dependencies.feature(job.featureId);
    const fence = SQUAD_SEATS[squad][job.action.role]?.writesOnly;
    if (held === null && root === null && fence === undefined) return null;
    return (file: string): string | null => {
      const fenced = fence === undefined ? null : outsideFenceRefusal(task.cwd, fence, file);
      const outside = (root === null ? null : outsideWorktreeRefusal(root, file)) ?? fenced;
      if (outside !== null || held === null) return outside;
      const refused = this.dependencies.conductor.claimWrite(held.holder, file, task.cwd);
      if (refused === null) held.kept.keepContent(file);
      return refused;
    };
  }

  private async inApp(
    qaRun: QaRun,
    task: AgentAssignment,
    trace: (event: TraceEvent) => void,
    signal: AbortSignal,
  ): Promise<Omit<RunOutcome, "start"> | null> {
    const { featureId, role, taskId, stage, isOwnWorktree } = qaRun;
    const { feature, notify } = this.dependencies;
    const asked = {
      ...task,
      instruction: qaAppInstruction(task.instruction, feature(featureId)),
    };
    const browsing = async (): Promise<Omit<RunOutcome, "start">> => {
      const browser = await Browser.open(stage.url, path.join(qaRun.shots, featureId));
      try {
        const agent = this.buildAgent({
          featureId,
          role,
          taskId,
          isOwnWorktree,
          functions: browser.tools(),
        });
        return { ...(await agent.run(asked, trace, signal)), shots: browser.shots, agent };
      } finally {
        await browser.stop();
      }
    };
    return this.staging.run(async () => {
      try {
        return await checks.serve(task.cwd, stage, browsing, { signal });
      } catch (error) {
        if (!(error instanceof checks.StagingError || error instanceof BrowserError)) throw error;
        await notify(featureId, `QA reads only, the app was not started: ${error.message}`);
        return null;
      }
    });
  }

  private async undoRejected(featureId: string, taskId: string, kept: TaskUndo): Promise<string> {
    const undone = kept.restore();
    const { put, left } = undone;
    if (put.length === 0 && left.length === 0) return UNDO_NOTHING_NOTE;
    const said = undoneText(undone, "before the task");
    await this.dependencies.notify(featureId, `change (task ${taskId}) undone: ${said}`);
    let told = `The harness undid your rejected change: ${put.join(", ") || "no file"} back as`;
    told += " they were before this task.";
    if (left.length > 0) {
      told += ` ${left.join(", ")} changed after your run, so they were left as they are.`;
    }
    return `\n\n(${told} Read what is there now before you start.)`;
  }

  private async brief(featureId: string, action: RunAgent, place: AgentWorkplace): Promise<Brief> {
    const { role, taskId, undoFirst } = action;
    const { isCompanyServer, sessions } = this.dependencies;
    let task = this.agentTask(featureId, action, place.cwd);
    let kept: TaskUndo | null = null;
    if (CODER_ROLES.has(role) && taskId && !isCompanyServer) {
      kept = new TaskUndo(path.join(place.state, "undo", featureId, taskId), task.cwd);
      if (undoFirst) {
        const told = await this.undoRejected(featureId, taskId, kept);
        task = { ...task, instruction: task.instruction + told };
      }
    }
    const conversation = sessionName(role, this.conversationLane(featureId, taskId));
    const isResumed = sessions.get(featureId, conversation) !== null;
    if (!isResumed) {
      const added = await this.firstTurnNotes(featureId, role, task.cwd);
      task = { ...task, instruction: task.instruction + added };
    }
    const block = this.memoryBrief(featureId, action, isResumed);
    if (block) task = { ...task, instruction: `${task.instruction}\n\n${block}` };
    return { task, kept, isResumed, isOwnWorktree: place.isOwnWorktree };
  }

  private async firstTurnNotes(featureId: string, role: Role, cwd: string): Promise<string> {
    const { repo, isCompanyServer, feature } = this.dependencies;
    let notes = "";
    if (repo !== null && !isCompanyServer) {
      notes += repoMapNote(await repoMap(cwd));
    }
    if (
      role === Role.BUSINESS_ANALYST &&
      QA_OPENS_THE_APP[feature(featureId).squad] &&
      feature(featureId).steps.has("qa") &&
      this.declaredApp(cwd) !== null
    ) {
      notes += QA_APP_NOTE;
    }
    return notes;
  }

  private conversationLane(featureId: string, taskId: string | null): string | null {
    const { feature } = this.dependencies;
    const lane = taskId === null ? 1 : (feature(featureId).lanes.get(taskId) ?? 1);
    return lane > 1 ? String(lane) : null;
  }

  private memoryBrief(featureId: string, action: RunAgent, isResumed: boolean): string {
    const { memory } = this.dependencies;
    if (!memory) return "";
    const { role, taskId, undoFirst } = action;
    const feature = this.dependencies.feature(featureId);
    const caller = new Caller(role, { feature: featureId, task: taskId });
    if (CODER_ROLES.has(role)) {
      if (!taskId || feature.touched.has(taskId) || undoFirst) return "";
      const planned = feature.plan?.tasks.find((task) => task.id === taskId);
      return memory.agents.briefFiles(caller, planned?.files ?? []);
    }
    return isResumed
      ? ""
      : memory.agents.briefRequest(caller, `${feature.spec?.title ?? ""}\n${feature.request}`);
  }

  private async finishedEvent(job: AgentJob, brief: Brief, ran: RunOutcome): Promise<FeatureEvent> {
    const { featureId, action } = job;
    const { role, taskId } = action;
    const run = await this.runRecord(featureId, ran, brief);
    const shaped = await this.shapedOutput(job, brief, ran);
    brief.kept?.recordAfterRun();
    return newEvent(featureId, EventKind.AGENT_FINISHED, {
      role,
      taskId,
      output: shaped.output as Json,
      costUsd: ran.costUsd,
      run,
      ...(shaped.isAutoApproved !== undefined && { auto: shaped.isAutoApproved }),
    });
  }

  private async shapedOutput(job: AgentJob, brief: Brief, ran: RunOutcome): Promise<Shaped> {
    const { output, shots } = ran;
    if (output instanceof Plan) return { output: planToJson(output) };
    if ("verified" in output) return { output: onlySeen(output, shots ?? []) };
    const isCoderChange =
      CODER_ROLES.has(job.action.role) && "status" in output && output.status === "changed";
    if (!isCoderChange) return { output: { ...output } };
    return this.checkedChange(job, brief, output as TaskChange);
  }

  private async checkedChange(job: AgentJob, brief: Brief, change: TaskChange): Promise<Shaped> {
    const { featureId, action } = job;
    const { task, kept } = brief;
    const declared = declaredIn(task.cwd, this.dependencies.refusal);
    const gate = await this.gateChecks(job, declared, task.cwd, change.files);
    const feature = this.dependencies.feature(featureId);
    const files = taskFiles(feature, action.taskId, change.files);
    const marks = heldAndHints(declared, files, kept);
    const holder = job.holder;
    const apart =
      holder !== null ? this.dependencies.conductor.elsewhere(holder, files, task.cwd) : [];
    if (apart.length > 0) {
      marks.hints = [...(marks.hints ?? []), apartNote(apart)];
      await this.dependencies.notify(featureId, `${holder?.label}: ${apartNote(apart)}`);
    }
    const hasResults = gate.results.length > 0;
    return {
      output: { ...change, ...(hasResults && { checks: gate.results }), ...marks },
      isAutoApproved: hasResults ? gate.isAutoApproved : undefined,
    };
  }

  private async gateChecks(
    job: AgentJob,
    declared: checks.Checks | InvalidValueError,
    repo: string,
    files: readonly string[],
  ): Promise<{ results: CheckResult[]; isAutoApproved: boolean }> {
    const notRun = (output: string): { results: CheckResult[]; isAutoApproved: boolean } => ({
      results: [{ name: "checks", ok: null, output }],
      isAutoApproved: false,
    });
    if (declared instanceof InvalidValueError) return notRun(declared.message);
    const edited = checksFileIn(files);
    if (edited !== null) return notRun(`this change edits ${edited}: not run, the gate stays`);
    if (declared.commands.size === 0) return { results: [], isAutoApproved: false };
    const { featureId, holder } = job;
    const { notify, job: reportJob } = this.dependencies;
    await notify(featureId, `running checks: ${[...declared.commands.keys()].join(", ")}`);
    const startKey = JSON.stringify([featureId, job.action.taskId]);
    const run: ChecksRun = {
      since: this.taskStarts.get(startKey),
      report: (update: checks.JobUpdate): void => reportJob?.(featureId, update),
      holder,
      say: (text: string): Promise<void> => notify(featureId, text),
    };
    const results = await this.runChecks(repo, declared, run);
    if (results.every((result) => result.ok !== false)) this.taskStarts.delete(startKey);
    return { results, isAutoApproved: declared.autoApproveChange };
  }

  private async runRecord(featureId: string, ran: RunOutcome, brief: Brief): Promise<RunRecord> {
    const { task, isResumed } = brief;
    const { agent } = ran;
    const { feature, notify, now } = this.dependencies;
    const last = feature(featureId).runs.findLast((run) => run.role === agent.role);
    const tools = [...agent.tools];
    const changed: string[] = [];
    if (isResumed && last) {
      if (last.model !== task.model) changed.push(`model (${last.model} → ${task.model})`);
      if (JSON.stringify(last.tools) !== JSON.stringify(tools)) {
        changed.push(`tools (${toolsApart(last.tools, tools).join(", ")})`);
      }
    }
    if (changed.length > 0) {
      const said = `${agent.role} came back with other ${changed.join(" and ")}: its conversation was`;
      await notify(featureId, `${said} read again without the prompt cache`);
    }
    return {
      start: ran.start,
      at: now() / MS_PER_SECOND,
      resumed: isResumed,
      usage: ran.usage,
      model: task.model,
      tools,
      changed,
    };
  }
}
