import path from "node:path";
import { sessionName } from "../agents/agents.ts";
import {
  CREW,
  DeveloperAgent,
  MethodReviewAgent,
  type ReviewVerdict,
} from "../agents/lobby_agents.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  type Approval,
  type HarnessTool,
  type INSTRUCTION_READ,
  type RequestAccess,
  type RequestHooks,
  type RequestLive,
  Role,
  type ShellWatch,
  type Steer,
  type StopContext,
  type Subagent,
  type Toolkit,
  type ToolQuestion,
  type TraceEvent,
  type TraceListener,
  type WebWatch,
} from "../core/domain.ts";
import { memoryDir } from "../core/home.ts";
import type { Settings } from "../core/settings.ts";
import type { SingleAgent, TurnEnding, WatchSeverity } from "../core/wire.ts";
import { type Conductor, chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { JobUpdate } from "../repo/checks.ts";
import { pdfTool } from "../repo/pdf.ts";
import { DATA_FILE_NAME } from "../repo/repo.ts";
import { NOT_TRUSTED, type Trust } from "../repo/trust.ts";
import { isAbort, type Slots } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { isFile, relativeTo, resolveReal } from "../std/files.ts";
import type { AgentPicks } from "./agent_picks.ts";
import type { Analyses } from "./analyses.ts";
import { AnswerCheck } from "./answer_check.ts";
import type { Approvals } from "./approvals.ts";
import type { Canvas } from "./canvas.ts";
import type { Changes } from "./changes.ts";
import { DataGuard, type GuardedData } from "./data_guard.ts";
import { DeveloperChecks, type StopCheck } from "./developer_checks.ts";
import {
  DeveloperMemory,
  type DeveloperMemoryDependencies,
  type Recalled,
} from "./developer_memory.ts";
import type { Fleet } from "./fleet.ts";
import type { ChatTraceListener } from "./message_routing.ts";
import type { Endorsing, Metrics } from "./metrics.ts";
import type { Originals } from "./originals.ts";
import type { Rewinds } from "./rewinds.ts";
import { modeFor, policyOf, type Seat } from "./seats.ts";
import type { RunInbox, Steering } from "./steering.ts";
import { TurnAftermath } from "./turn_aftermath.ts";
import type { TurnReader } from "./turn_reader.ts";
import type { Turns } from "./turns.ts";
import type { Watchdog } from "./watchdog.ts";

export interface DeveloperHumans {
  notify(chat: string, text: string): Promise<void>;
  job(chat: string, job: JobUpdate): void;
  watchdog(chat: string, severity: WatchSeverity, note: string): void;
}

export interface DeveloperRun {
  readonly task: AgentAssignment;
  readonly kit: Toolkit | null;
  readonly seat: Seat | null;
  readonly clientId: string | null;
}

interface SideReaders {
  readonly all: readonly TurnReader[];
  readonly watch: { end(): void } | null;
  readonly answers: AnswerCheck | null;
}

interface AgentWiring {
  readonly run: DeveloperRun;
  readonly speaker: string;
  readonly recalled: Recalled;
  readonly heard: RunInbox;
  readonly control: RequestLive["onControl"];
  readonly beforeStop: RequestHooks["beforeStop"];
  readonly mode: Approval;
  readonly ask: NonNullable<RequestAccess["canUseTool"]>;
  readonly data: GuardedData | null;
  readonly checks: StopCheck | null;
  readonly endorsing: Endorsing | null;
}

interface Listening {
  readonly speaker: string;
  readonly recalled: Recalled;
  readonly instruction: AgentAssignment;
  readonly heard: RunInbox;
  readonly readers: SideReaders;
  readonly traceToAll: TraceListener | undefined;
  readonly control: RequestLive["onControl"];
}

const NOTES_CLOSED: string =
  "this chat has read the web: no note is written from it. Say what is worth keeping, for the" +
  " human to tell you in a chat that has not.";

const NOTES_UNTRUSTED: string =
  "this repo is not trusted: no note is written from it. Say what is worth keeping, for the" +
  " human to decide.";

const DATA_KEPT: string =
  "a data file is not edited in an analysis: write what you make to a new file, with a script." +
  " Say what is wrong in the data, for the human to decide.";

const WEB_READ: string =
  "this chat has read the web: from here a command, a fact to remember and a skill wait for" +
  " your OK, and a page opens on its own only at an address you typed or a search returned." +
  " /new starts clean.";

const METHOD_REVIEWER: string = "method-review";

const REVIEW_FOLDER: string = "review";

const OUTSIDE_REVIEW: string =
  "you write only into a review/ folder inside the project: put your script and what it makes" +
  " into a review/ folder beside the work you review. The author's files stay as they are.";

function isInReview(cwd: string, file: string): boolean {
  const inside = relativeTo(resolveReal(cwd), resolveReal(path.resolve(cwd, file)));
  return inside?.split(/[\\/]/).slice(0, -1).includes(REVIEW_FOLDER) ?? false;
}

const inCopy = (cwd: string, repo: string): string =>
  `You work in this task's own copy of the project, a git worktree at ${cwd}. The human's folder is ${repo}:` +
  " never write there, by a command either; a path they give inside it means the same file in your copy." +
  " The human brings your change into their folder, or makes it a pull request, once you are done.";

export interface DeveloperTurnDependencies {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly settings: Pick<Settings, "approval" | "cacheTtl" | "role">;
  readonly human: DeveloperHumans;
  readonly orchestrator: Pick<Orchestrator, "runChecks">;
  readonly slots: Pick<Slots, "hold">;
  readonly conductor: Pick<
    Conductor,
    "running" | "wake" | "shared" | "elsewhere" | "wrote" | "claimWrite"
  >;
  readonly turns: Pick<Turns, "failWith" | "failed">;
  readonly approvals: Pick<Approvals, "gate" | "readWeb" | "holdsWebText" | "watch">;
  readonly steering: Pick<
    Steering,
    "listen" | "serves" | "note" | "noteOrOwe" | "takeOwedNotes" | "leave" | "carry" | "settle"
  >;
  readonly fleet: Pick<Fleet, "watch">;
  readonly watchdog: Pick<Watchdog, "watch">;
  readonly rewinds: Pick<Rewinds, "mark" | "copyOf" | "settle">;
  readonly changes: Pick<
    Changes,
    | "turnBegan"
    | "turnEnded"
    | "files"
    | "checked"
    | "cost"
    | "beforeWrite"
    | "original"
    | "shellWatch"
  > | null;
  readonly canvas: Pick<Canvas, "collect" | "tool"> | null;
  readonly analyses: Pick<Analyses, "has"> | null;
  readonly picks: Pick<AgentPicks, "agentOf"> | null;
  readonly originals: Pick<Originals, "begin"> | null;
  readonly metrics: Pick<Metrics, "brief" | "endorsing"> | null;
  readonly memory: DeveloperMemoryDependencies["memory"];
  readonly cwd: string;
  readonly onTrace: ChatTraceListener | null;
  readonly chats: DeveloperMemoryDependencies["chats"];
  readonly journal: DeveloperMemoryDependencies["journal"];
  readonly said: ((chat: string) => string) | null;
  readonly trust: Trust | null;
}

export class DeveloperTurn {
  private readonly dependencies: DeveloperTurnDependencies;
  private readonly memory: DeveloperMemory;
  private readonly dataGuard: DataGuard;
  private readonly checks: DeveloperChecks;
  private readonly aftermath: TurnAftermath;
  private readonly toldUntrusted = new Set<string>();

  constructor(dependencies: DeveloperTurnDependencies) {
    this.dependencies = dependencies;
    const { human, steering, approvals } = dependencies;
    const notify = (chat: string, text: string): Promise<void> => human.notify(chat, text);
    this.memory = new DeveloperMemory({ ...dependencies, approvals, notify });
    this.dataGuard = new DataGuard({ ...dependencies, steering, notify });
    this.checks = new DeveloperChecks(dependencies);
    this.aftermath = new TurnAftermath({ ...dependencies, memory: this.memory, notify });
  }

  async run(run: DeveloperRun, signal: AbortSignal): Promise<void> {
    const { changes, conductor, turns, cwd } = this.dependencies;
    const { task, seat } = run;
    const chat = task.channel;
    changes?.turnBegan(chat, { isHeld: policyOf(seat).held || task.cwd !== cwd, seat });
    let ended: TurnEnding = "done";
    const data = this.dataGuard.guard(chat);
    try {
      await conductor.running(chatHolder(chat), task.cwd, () => this.work(run, data, signal));
    } catch (error) {
      ended = isAbort(error) ? "stopped" : "failed";
      throw error;
    } finally {
      if (turns.failed(signal)) ended = "failed";
      await this.aftermath.settle({ chat, cwd: task.cwd, seat, ended, data });
    }
  }

  async review(task: AgentAssignment, signal: AbortSignal): Promise<ReviewVerdict | null> {
    const { changes, conductor, turns, cwd } = this.dependencies;
    const chat = task.channel;
    changes?.turnBegan(chat, { isHeld: task.cwd !== cwd });
    let ended: TurnEnding = "done";
    const data = this.dataGuard.guard(chat);
    try {
      return await conductor.running(chatHolder(chat), task.cwd, () =>
        this.askReviewer(task, data, signal),
      );
    } catch (error) {
      if (isAbort(error)) {
        ended = "stopped";
        throw error;
      }
      ended = "failed";
      await turns.failWith(signal, chat, `the challenge could not finish: ${errorText(error)}`);
      return null;
    } finally {
      await this.aftermath.settle({ chat, cwd: task.cwd, seat: null, ended, data });
    }
  }

  private async askReviewer(
    task: AgentAssignment,
    data: GuardedData | null,
    signal: AbortSignal,
  ): Promise<ReviewVerdict> {
    const { brain, sessions, settings, approvals, slots, changes, fleet, onTrace } =
      this.dependencies;
    const chat = task.channel;
    const { trace, control } = fleet.watch(
      chat,
      onTrace ? (event: TraceEvent): void => onTrace(chat, METHOD_REVIEWER, event) : undefined,
    );
    const mode = modeFor(settings.approval(), null, this.isTrusted());
    const analysisFence = this.beforeWrite(task, true, null);
    const agent = new MethodReviewAgent(brain, sessions, {
      cacheTtl: settings.cacheTtl(),
      hooks: {
        onControl: control,
        beforeWrite: (file: string): string | null =>
          isInReview(task.cwd, file) ? analysisFence(file) : OUTSIDE_REVIEW,
        watchShell: this.shellWatchFor(chat, data, null),
        approval: mode,
        canUseTool: approvals.gate({ chat, careful: !this.isTrusted() }, mode),
      },
      web: this.webWatch(task),
    });
    await data?.ready();
    const done = await slots.hold(() => agent.run(task, trace, signal));
    changes?.cost(chat, done.costUsd);
    return done.output;
  }

  private listen({ task, kit, seat, clientId }: DeveloperRun): Listening {
    const { fleet, rewinds, sessions, steering, onTrace } = this.dependencies;
    const chat = task.channel;
    const { trace, control } = fleet.watch(
      chat,
      onTrace
        ? (event: TraceEvent): void => onTrace(chat, Role.SOFTWARE_ENGINEER, event)
        : undefined,
    );
    const recalled = this.memory.recall(task, kit, seat);
    const speaker = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    if (policyOf(seat).owns) {
      rewinds.mark(chat, clientId ?? "", speaker, sessions.get(chat, speaker));
    }
    const heard = steering.listen(chat, seat);
    const owed = steering.takeOwedNotes(chat);
    const asked = recalled.task;
    const added = [this.metricsBrief(chat), owed].filter((part) => part !== "" && part !== null);
    const instruction = added.length
      ? { ...asked, instruction: [asked.instruction, ...added].join("\n\n") }
      : asked;
    const readers = this.sideReaders(task, seat);
    return {
      speaker,
      recalled,
      instruction,
      heard,
      readers,
      traceToAll: traceToAll(trace, readers.all),
      control,
    };
  }

  private metricsBrief(chat: string): string {
    const { analyses, metrics } = this.dependencies;
    return analyses?.has(chat) ? (metrics?.brief() ?? "") : "";
  }

  private endorsingFor(task: AgentAssignment, seat: Seat | null): Endorsing | null {
    const { analyses, metrics } = this.dependencies;
    if (policyOf(seat).kit !== null || !analyses?.has(task.channel)) return null;
    return metrics?.endorsing(task.cwd) ?? null;
  }

  private sideReaders(task: AgentAssignment, seat: Seat | null): SideReaders {
    const { watchdog, analyses, brain, sessions, human, steering } = this.dependencies;
    const chat = task.channel;
    const watch = policyOf(seat).watched
      ? watchdog.watch(task, seat, {
          say: (severity: WatchSeverity, note: string): void =>
            human.watchdog(chat, severity, note),
          steer: (text: string): boolean => steering.note(chat, text),
        })
      : null;
    const answers = analyses?.has(chat)
      ? new AnswerCheck(brain, sessions, task, (text) => human.notify(chat, text))
      : null;
    return { all: [watch, answers].filter((reader) => reader !== null), watch, answers };
  }

  private async work(
    run: DeveloperRun,
    data: GuardedData | null,
    signal: AbortSignal,
  ): Promise<void> {
    const { steering } = this.dependencies;
    const chat = run.task.channel;
    const listening = this.listen(run);
    try {
      await this.askDeveloper(run, listening, data, signal);
    } finally {
      listening.readers.watch?.end();
      steering.leave(chat, listening.heard, { stopped: signal.aborted });
    }
    await this.carryOn(run, listening.heard, signal);
  }

  private async askDeveloper(
    run: DeveloperRun,
    listening: Listening,
    data: GuardedData | null,
    signal: AbortSignal,
  ): Promise<void> {
    const { approvals, settings, slots, changes, turns } = this.dependencies;
    const { task, seat } = run;
    const chat = task.channel;
    const { answers } = listening.readers;
    const mode = modeFor(settings.approval(), seat, this.isTrusted());
    const endorsing = this.endorsingFor(task, seat);
    const questions = new Map<string, ToolQuestion>(
      endorsing ? [[endorsing.tool.name, endorsing.question]] : [],
    );
    const asker = { chat, held: policyOf(seat).held, careful: !this.isTrusted() };
    const ask = approvals.gate(asker, mode, questions);
    const checks = this.checks.prepare({
      task,
      ask,
      signal,
      beforeCommands: async () => data?.ready(),
    });
    const checked = checks?.beforeStop ?? null;
    const beforeStop: RequestHooks["beforeStop"] = answers
      ? async (context: StopContext): Promise<string | null> =>
          (await checked?.(context)) ?? (await answers.stop(context.said ?? "", signal))
      : checked;
    await this.warnUntrusted(chat, seat);
    const agent = this.agentFor({
      run,
      speaker: listening.speaker,
      recalled: listening.recalled,
      heard: listening.heard,
      control: listening.control,
      beforeStop,
      mode,
      ask,
      data,
      checks,
      endorsing,
    });
    if (run.kit !== null) await data?.ready();
    try {
      const done = await slots.hold(() =>
        agent.run(listening.instruction, listening.traceToAll, signal),
      );
      changes?.cost(chat, done.costUsd + listening.readers.all.reduce((sum, x) => sum + x.cost, 0));
    } catch (error) {
      if (isAbort(error)) throw error;
      await turns.failWith(signal, chat, `developer could not finish: ${errorText(error)}`);
    }
  }

  private async warnUntrusted(chat: string, seat: Seat | null): Promise<void> {
    if (!policyOf(seat).owns || this.isTrusted() || this.toldUntrusted.has(chat)) return;
    this.toldUntrusted.add(chat);
    await this.dependencies.human.notify(chat, NOT_TRUSTED);
  }

  private agentFor(wiring: AgentWiring): DeveloperAgent {
    const { brain, sessions, settings, memory, rewinds, analyses, cwd } = this.dependencies;
    const { run, speaker, recalled, heard, control, beforeStop } = wiring;
    const { task, kit, seat } = run;
    const policy = policyOf(seat);
    const chat = task.channel;
    const isAnalysis = analyses?.has(chat) ?? false;
    return new DeveloperAgent(brain, sessions, {
      kit,
      seat,
      confined: policy.confined,
      ...policy.run,
      copy: rewinds.copyOf(chat, speaker),
      onSession: policy.owns
        ? (session: string, tail: string | null): void =>
            rewinds.settle(chat, speaker, session, tail)
        : null,
      skillsIn: kit || !policy.owns ? null : task.cwd,
      saved: memory
        ? (name: string, about: string): void => memory.harness.skillSaved(name, about, chat)
        : null,
      note: task.cwd === cwd ? "" : inCopy(task.cwd, cwd),
      agent: this.agentOf(chat),
      subagents: CREW.map((member) => this.withRoleModel(member)),
      cacheTtl: settings.cacheTtl(),
      functions: [
        ...recalled.functions,
        ...this.toolsFor(task, seat),
        ...(wiring.endorsing ? [wiring.endorsing.tool] : []),
      ],
      hooks: {
        steers: (waiting?: AbortSignal): Promise<Steer> => heard.next(waiting),
        onDelivered: (id: string | typeof INSTRUCTION_READ): void => heard.delivered(id),
        onControl: control,
        beforeStop,
        beforeWrite: this.beforeWrite(task, isAnalysis, wiring.checks),
        watchShell: this.shellWatchFor(chat, wiring.data, wiring.checks),
        approval: wiring.mode,
        canUseTool: wiring.ask,
      },
      web: this.webWatch(task),
    });
  }

  private agentOf(chat: string): SingleAgent {
    const { analyses, picks } = this.dependencies;
    if (analyses?.has(chat)) return "analyst";
    return picks?.agentOf(chat) ?? "software-engineer";
  }

  private toolsFor(task: AgentAssignment, seat: Seat | null): HarnessTool[] {
    const { canvas } = this.dependencies;
    if (policyOf(seat).kit !== null) return [];
    const figures = canvas ? [canvas.tool(task.channel, task.cwd)] : [];
    return [pdfTool(task.cwd), ...figures];
  }

  private webWatch(task: AgentAssignment): WebWatch {
    const { approvals, said, human } = this.dependencies;
    const chat = task.channel;
    return approvals.watch(chat, {
      typed: (): string => `${said?.(chat) ?? ""}\n${task.instruction}`,
      told: (): void => {
        void human.notify(chat, WEB_READ);
      },
    });
  }

  private beforeWrite(
    task: AgentAssignment,
    isAnalysis: boolean,
    checks: StopCheck | null,
  ): (file: string) => string | null {
    const { approvals, changes, conductor } = this.dependencies;
    const chat = task.channel;
    return (file: string): string | null => {
      if (this.isNote(file, task.cwd)) {
        if (approvals.readWeb(chat)) return NOTES_CLOSED;
        if (!this.isTrusted()) return NOTES_UNTRUSTED;
      }
      if (isAnalysis && DATA_FILE_NAME.test(file) && isFile(path.resolve(task.cwd, file))) {
        return DATA_KEPT;
      }
      checks?.noteFileWrite();
      if (changes === null) return null;
      const refused = conductor.claimWrite(chatHolder(chat), file, task.cwd);
      if (refused === null) changes.beforeWrite(chat, file);
      return refused;
    };
  }

  private async carryOn(
    { task, kit, seat }: DeveloperRun,
    heard: RunInbox,
    signal: AbortSignal,
  ): Promise<void> {
    const { steering } = this.dependencies;
    const chat = task.channel;
    const left = await steering.carry(chat, heard);
    if (left.length === 0) return;
    const carried: AgentAssignment = {
      ...task,
      instruction: left.map((steer) => steer.text).join("\n\n"),
      images: left.flatMap((steer) => steer.images),
    };
    try {
      await this.run({ task: carried, kit, seat, clientId: null }, signal);
    } finally {
      steering.settle(chat, left, { stopped: signal.aborted });
    }
  }

  private isTrusted(): boolean {
    return this.dependencies.trust?.isTrusted ?? true;
  }

  private isNote(file: string, cwd: string): boolean {
    const notes = resolveReal(memoryDir(this.dependencies.cwd));
    return relativeTo(notes, resolveReal(path.resolve(cwd, file))) !== null;
  }

  private shellWatchFor(
    chat: string,
    data: GuardedData | null,
    checks: StopCheck | null,
  ): ShellWatch | undefined {
    const { changes, conductor } = this.dependencies;
    if (changes === null) return undefined;
    const watch = changes.shellWatch(chat);
    const background = new Set<string>();
    return {
      before: async (id: string, command: { isBackground: boolean }): Promise<void> => {
        if (command.isBackground) background.add(id);
        await checks?.settled();
        await data?.before(id);
        await watch.before(id, command);
      },
      after: async (id: string, { ended } = { ended: false }): Promise<void> => {
        await data?.after(id, { ended: ended || !background.has(id) });
        await watch.after(id, { ended });
        if (!ended) conductor.wrote(chatHolder(chat));
      },
    };
  }

  private withRoleModel(member: Subagent): Subagent {
    const override = this.dependencies.settings.role(member.name);
    return {
      ...member,
      model: override.model || member.model,
      effort: override.effort || member.effort,
    };
  }
}

function traceToAll(
  trace: TraceListener | undefined,
  readers: readonly TurnReader[],
): TraceListener | undefined {
  if (!trace && readers.length === 0) return undefined;
  return (event: TraceEvent) => {
    trace?.(readers.reduce((current, reader) => reader.billed(current), event));
    for (const reader of readers) reader.see(event);
  };
}
