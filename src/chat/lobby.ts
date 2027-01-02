import { type RoutingDecision, SINGLE_AGENT_TRAITS } from "../agents/lobby_agents.ts";
import type { Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  type Attachment,
  AUTO,
  asEffort,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  newAgentTask,
  Role,
  type Toolkit,
} from "../core/domain.ts";
import { checksFileIn } from "../core/flow.ts";
import type { Settings } from "../core/settings.ts";
import type { Mode, SingleAgent, SquadKind } from "../core/wire.ts";
import { INBOX_CHAT, type InboxDesk } from "../mail/inbox.ts";
import { apartNote, type Conductor, chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { Trust } from "../repo/trust.ts";
import { isAbort, type TaskHandle } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText } from "../std/errors.ts";
import type { AgentPicks } from "./agent_picks.ts";
import type { Analyses } from "./analyses.ts";
import { type Approvals, isToolKey } from "./approvals.ts";
import type { Challenges } from "./challenge.ts";
import { NOT_AN_ANALYSIS } from "./challenge.ts";
import type { Changes } from "./changes.ts";
import type { Copies } from "./copies.ts";
import { DepartmentAnswers } from "./department_answers.ts";
import { DeveloperTurn, type DeveloperTurnDependencies } from "./developer.ts";
import { GateAnswers, type GateLines } from "./gate_answers.ts";
import type { ChatHumans } from "./humans.ts";
import {
  type ChatTraceListener,
  type Destination,
  destinationOf,
  MessageRouter,
  type ModelPick,
  type RunChoice,
  resolveRun,
  runOfRole,
} from "./message_routing.ts";
import type { Rewinds } from "./rewinds.ts";
import { CHEAP_RUN, modelFor, OWNER_ONLY, policyOf, type Seat } from "./seats.ts";
import { SideQuestions } from "./side_questions.ts";
import { type TurnEvent, Turns } from "./turns.ts";

const FILES_NOT_PASSED_ON: string =
  "The team does not get attached files. To have it read one, cancel this feature, commit the file to the project and name it in your request.";

const STARTED_REQUEST_SHOWN_CHARS: number = 80;

export interface SayOptions {
  chat?: string;
  model?: ModelPick["model"];
  effort?: ModelPick["effort"];
  kit?: Toolkit | null;
  editorContext?: string;
  images?: readonly Attachment[];
  followUp?: boolean;
  seat?: Seat;
  id?: string;
  mode?: Mode;
  agent?: SingleAgent;
  squad?: SquadKind;
}

export interface ChatSlipAnswer {
  approved: boolean;
  reason: string;
  scope: "once" | "chat";
  kit?: Toolkit;
}

interface ChatMessage extends ModelPick {
  readonly text: string;
  readonly chat: string;
  readonly kit: Toolkit | null;
  readonly editorContext: string;
  readonly images: readonly Attachment[];
  readonly seat: Seat | null;
  readonly clientId: string | null;
  readonly mode: Mode | null;
  readonly squad: SquadKind;
}

interface RoutedMessage {
  readonly message: ChatMessage;
  readonly route: RoutingDecision;
  readonly picked: RunChoice;
  readonly gates: GateLines;
  readonly kit: Toolkit | null;
  readonly task: AgentAssignment;
}

export interface LobbyOptions {
  settings: DeveloperTurnDependencies["settings"] & Pick<Settings, "flowsOn">;
  roster: Pick<Roster, "departments" | "persona" | "department">;
  memory: DeveloperTurnDependencies["memory"];
  cwd?: string | null;
  onTrace?: ChatTraceListener | null;
  said?: ((chat: string) => string) | null;
  chats?: DeveloperTurnDependencies["chats"];
  journal?: DeveloperTurnDependencies["journal"];
  desk?: InboxDesk | null;
  changes?:
    | (DeveloperTurnDependencies["changes"] & Pick<Changes, "heldFiles" | "onSlipNotes" | "answer">)
    | null;
  canvas?: DeveloperTurnDependencies["canvas"];
  metrics?: DeveloperTurnDependencies["metrics"];
  analyses?: Pick<Analyses, "has" | "add"> | null;
  picks?: Pick<AgentPicks, "agentOf" | "keep"> | null;
  challenges?: Pick<Challenges, "claimAt" | "run" | "around" | "settle"> | null;
  originals?: DeveloperTurnDependencies["originals"];
  copies?: Pick<Copies, "enter" | "where"> | null;
  approvals: DeveloperTurnDependencies["approvals"] &
    Pick<Approvals, "denyForText" | "denyAll" | "answer">;
  conductor: DeveloperTurnDependencies["conductor"] & Pick<Conductor, "watch">;
  steering: DeveloperTurnDependencies["steering"];
  slots: DeveloperTurnDependencies["slots"];
  fleet: DeveloperTurnDependencies["fleet"];
  watchdog: DeveloperTurnDependencies["watchdog"];
  trust?: (NonNullable<DeveloperTurnDependencies["trust"]> & Pick<Trust, "pin">) | null;
  rewinds: DeveloperTurnDependencies["rewinds"] & Pick<Rewinds, "copyOf">;
  recent?: ((chat: string) => string) | null;
  onTurn?: (event: TurnEvent) => void;
}

type OrchestratorNeeds = "startFeature" | "decide" | "chatFeatures" | "companyServer" | "runChecks";

interface LobbyParts {
  readonly orchestrator: Pick<Orchestrator, OrchestratorNeeds>;
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly human: ChatHumans;
  readonly options: LobbyOptions;
  readonly cwd: string;
}

function developerDependencies(parts: LobbyParts, turns: Turns): DeveloperTurnDependencies {
  const { orchestrator, brain, sessions, human, options, cwd } = parts;
  return {
    brain,
    sessions,
    human,
    orchestrator,
    turns,
    cwd,
    settings: options.settings,
    conductor: options.conductor,
    approvals: options.approvals,
    slots: options.slots,
    steering: options.steering,
    fleet: options.fleet,
    watchdog: options.watchdog,
    rewinds: options.rewinds,
    memory: options.memory,
    changes: options.changes ?? null,
    canvas: options.canvas ?? null,
    metrics: options.metrics ?? null,
    analyses: options.analyses ?? null,
    picks: options.picks ?? null,
    originals: options.originals ?? null,
    onTrace: options.onTrace ?? null,
    said: options.said ?? null,
    chats: options.chats ?? null,
    journal: options.journal ?? null,
    trust: options.trust ?? null,
  };
}

export class Lobby {
  private readonly orchestrator: Pick<Orchestrator, OrchestratorNeeds>;
  private readonly human: ChatHumans;
  private readonly background: Background;
  private readonly options: LobbyOptions;
  private readonly cwd: string;
  private readonly turns: Turns;
  private readonly developer: DeveloperTurn;
  private readonly router: MessageRouter;
  private readonly gates: GateAnswers;
  private readonly sideQuestions: SideQuestions;
  private readonly departments: DepartmentAnswers;

  constructor(
    orchestrator: Pick<Orchestrator, OrchestratorNeeds>,
    brain: Brain,
    sessions: SessionStore,
    human: ChatHumans,
    background: Background,
    options: LobbyOptions,
  ) {
    this.orchestrator = orchestrator;
    this.human = human;
    this.background = background;
    this.options = options;
    this.cwd = options.cwd ?? process.cwd();
    const notify = (chat: string, text: string): Promise<void> => human.notify(chat, text);
    const onTrace = options.onTrace ?? null;
    this.turns = new Turns({ background, say: notify, onTurn: options.onTurn });
    this.developer = new DeveloperTurn(
      developerDependencies(
        { orchestrator, brain, sessions, human, options, cwd: this.cwd },
        this.turns,
      ),
    );
    this.router = new MessageRouter({
      brain,
      sessions,
      settings: options.settings,
      roster: options.roster,
      cwd: this.cwd,
      onTrace,
    });
    this.gates = new GateAnswers(orchestrator, notify);
    this.sideQuestions = new SideQuestions({
      brain,
      sessions,
      rewinds: options.rewinds,
      settings: options.settings,
      human,
      recent: options.recent ?? null,
      cwd: this.cwd,
      folderOf: (chat: string): string => this.folderOf(chat),
    });
    this.departments = new DepartmentAnswers({
      brain,
      sessions,
      roster: options.roster,
      notify,
      turns: this.turns,
      onTrace,
    });
    this.holdOpenChanges();
  }

  private holdOpenChanges(): void {
    const { changes, conductor } = this.options;
    if (changes === null || changes === undefined) return;
    conductor.watch(() => changes.heldFiles());
    changes.onSlipNotes((chat, files) => {
      const apart = conductor.elsewhere(chatHolder(chat), files, this.folderOf(chat));
      return apart.length > 0 ? [apartNote(apart)] : [];
    });
  }

  say(text: string, options: SayOptions = {}): TaskHandle<void> {
    const { chat = "", model = null, effort = null, kit = null, images = [] } = options;
    const message: ChatMessage = {
      text,
      chat,
      model,
      effort,
      kit,
      editorContext: options.editorContext ?? "",
      images,
      seat: options.seat ?? null,
      clientId: options.id ?? null,
      mode: options.mode ?? null,
      squad: options.squad ?? "software",
    };
    this.keepAgent(chat, options);
    const speaksForTheRun =
      message.seat === null || this.options.steering.serves(chat, message.seat);
    if (!options.followUp && speaksForTheRun) this.options.approvals.denyForText(chat, text);
    return this.turns.start(chat, (signal) => this.turn(message, signal));
  }

  private keepAgent(chat: string, { mode, agent }: SayOptions): void {
    if (mode === "analysis" || agent === "analyst") this.options.analyses?.add(chat);
    else if (agent !== undefined && agent !== "software-engineer") {
      this.options.picks?.keep(chat, agent);
    }
  }

  private roleOf(chat: string): string {
    const agent = this.options.picks?.agentOf(chat) ?? "software-engineer";
    return String(SINGLE_AGENT_TRAITS[agent].specialty ?? Role.SOFTWARE_ENGINEER);
  }

  stop(chat: string): boolean {
    this.options.approvals.denyAll(chat, "the human stopped the run");
    return this.turns.stop(chat);
  }

  running(chat: string): boolean {
    return this.turns.running(chat);
  }

  activeCount(): number {
    return this.turns.activeCount();
  }

  private folderOf(chat: string): string {
    return this.options.copies?.where(chat) ?? this.cwd;
  }

  private async runInChatFolder(
    run: {
      task: AgentAssignment;
      kit: Toolkit | null;
      seat: Seat | null;
      clientId: string | null;
    },
    signal: AbortSignal,
  ): Promise<void> {
    const { task } = run;
    let cwd = this.cwd;
    try {
      cwd = (await this.options.copies?.enter(task.channel, signal)) ?? cwd;
    } catch (error) {
      if (isAbort(error)) throw error;
      await this.turns.failWith(
        signal,
        task.channel,
        `this task's own copy of the code could not be made: ${errorText(error)}`,
      );
      return;
    }
    const work = (): Promise<void> =>
      this.developer.run({ ...run, task: { ...task, cwd } }, signal);
    const { challenges } = this.options;
    if (!challenges || !policyOf(run.seat).owns) return work();
    await challenges.around(work, {
      chat: task.channel,
      cwd,
      model: task.model,
      effort: task.effort,
      reviewer: this.developer,
      signal,
      hasFailed: () => this.turns.failed(signal),
    });
  }

  challenge(chat: string, row: number, pick: ModelPick): string | null {
    const { challenges, settings } = this.options;
    if (!challenges) return NOT_AN_ANALYSIS;
    if (this.running(chat)) return "the agent is still at work in this task: stop it first";
    const claim = challenges.claimAt(chat, row);
    if (typeof claim === "string") return claim;
    const run = runOfRole(settings, String(Role.SOFTWARE_ENGINEER), {
      model: pick.model === null || pick.model === AUTO ? DEFAULT_MODEL : pick.model,
      effort: asEffort(pick.effort) ?? DEFAULT_EFFORT,
    });
    this.turns.start(chat, (signal) =>
      challenges.run(claim, {
        chat,
        cwd: this.folderOf(chat),
        ...run,
        reviewer: this.developer,
        signal,
      }),
    );
    return null;
  }

  settleChallenge(
    chat: string,
    card: string,
    choice: "send" | "dismiss",
  ): { instruction: string } | string {
    return this.options.challenges?.settle(chat, card, choice) ?? NOT_AN_ANALYSIS;
  }

  develop(
    text: string,
    options: { chat?: string; kit?: Toolkit | null; seat?: Seat } = {},
  ): TaskHandle<void> {
    const { chat = "" } = options;
    const seat = options.seat ?? null;
    const kit = policyOf(seat).kit ?? options.kit ?? null;
    const turn = async (signal: AbortSignal): Promise<void> => {
      const task = newAgentTask({
        channel: chat,
        instruction: text,
        cwd: this.cwd,
        ...modelFor(
          seat,
          runOfRole(this.options.settings, this.roleOf(chat), {
            model: DEFAULT_MODEL,
            effort: DEFAULT_EFFORT,
          }),
        ),
      });
      await this.runInChatFolder({ task, kit, seat, clientId: null }, signal);
    };
    return this.turns.start(chat, turn);
  }

  answerSlip(chat: string, key: string, answer: ChatSlipAnswer): string | null {
    const { approvals, changes, trust, conductor } = this.options;
    if (isToolKey(key)) return approvals.answer(chat, key, answer);
    const files = changes?.files(chat) ?? [];
    const done = changes?.answer(chat, key, answer.approved, answer.reason) ?? null;
    if (done === null) return null;
    if (answer.approved && checksFileIn(files) !== null) {
      const folder = this.folderOf(chat);
      trust?.pin(...(folder === this.cwd ? [] : [folder]));
    }
    conductor.wake();
    if (done.redo !== undefined) {
      this.develop(done.redo, { chat, kit: answer.kit, seat: done.seat });
    }
    return done.note;
  }

  aside(chat: string, question: string, options: { seat?: Seat } = {}): TaskHandle<void> {
    const seat = options.seat ?? null;
    return this.background.spawn((signal) =>
      this.sideQuestions.answer({ chat, question: question.trim(), seat }, signal),
    );
  }

  private deskTask(message: ChatMessage, run: RunChoice): AgentAssignment {
    return newAgentTask({
      channel: message.chat,
      instruction: message.text,
      cwd: this.cwd,
      images: message.images,
      ...run,
    });
  }

  private async inboxTurn(
    desk: InboxDesk,
    message: ChatMessage,
    signal: AbortSignal,
  ): Promise<void> {
    const explicit = (picked: string | null): string | undefined =>
      picked === null || picked === AUTO ? undefined : picked;
    const task = this.deskTask(message, {
      model: explicit(message.model) ?? CHEAP_RUN.model,
      effort: asEffort(explicit(message.effort)) ?? CHEAP_RUN.effort,
    });
    await this.departments.fromDesk(desk, { task, signal });
  }

  private async turn(message: ChatMessage, signal: AbortSignal): Promise<void> {
    const { chat, seat } = message;
    const policy = policyOf(seat);
    const desk = policy.owns && this.options.desk?.ready() ? this.options.desk : null;
    if (desk !== null && chat === INBOX_CHAT) {
      await this.inboxTurn(desk, message, signal);
      return;
    }
    const routed = await this.routeMessage(message, desk !== null, signal);
    const destination = destinationOf(routed.route, desk, {
      readonly: routed.kit?.lendsNoWriters ?? false,
      remote: this.orchestrator.companyServer,
      flows: this.options.settings.flowsOn(),
    });
    await this.dispatch(destination, routed, signal);
  }

  private async routeMessage(
    message: ChatMessage,
    hasDesk: boolean,
    signal: AbortSignal,
  ): Promise<RoutedMessage> {
    const { text, chat, seat, editorContext } = message;
    const { settings, analyses, picks } = this.options;
    const flows = settings.flowsOn();
    const gates = this.gates.linesOf(chat, { flows });
    const staysWithDeveloper = analyses?.has(chat) || picks?.agentOf(chat);
    const mode = staysWithDeveloper ? "analysis" : message.mode;
    const route = await this.router.route(
      { text, chat, pick: message, mode, flows, ...gates, hasDesk },
      signal,
    );
    const picked = resolveRun(message, route);
    const task = newAgentTask({
      channel: chat,
      instruction: editorContext !== "" ? `${text}\n\n${editorContext}` : text,
      cwd: this.cwd,
      images: message.images,
      ...modelFor(seat, runOfRole(settings, this.roleOf(chat), picked)),
    });
    return { message, route, picked, gates, kit: policyOf(seat).kit ?? message.kit, task };
  }

  private async dispatch(
    destination: Destination<InboxDesk>,
    routed: RoutedMessage,
    signal: AbortSignal,
  ): Promise<void> {
    const { message, route, picked, gates, kit, task } = routed;
    const { chat, seat } = message;
    const policy = policyOf(seat);
    if (typeof destination === "object") {
      const deskTask = this.deskTask(message, picked);
      await this.departments.fromDesk(destination.desk, { task: deskTask, signal });
      return;
    }
    switch (destination) {
      case "ask_only":
        await this.human.notify(chat, policy.askOnly);
        break;
      case "decide":
        if (!policy.owns) await this.human.notify(chat, OWNER_ONLY);
        else
          await this.gates.decide({ chat, text: message.text, route, waiting: gates.waiting, kit });
        break;
      case "department":
        await this.departments.fromDepartment(route.department, seat, { task, signal });
        break;
      case "start":
        await this.startFeature(routed);
        break;
      case "developer":
        await this.runInChatFolder({ task, kit, seat, clientId: message.clientId }, signal);
        break;
      default: {
        const unhandled: never = destination;
        throw new Error(`no case for ${unhandled}`);
      }
    }
  }

  private async startFeature({ message, task, kit }: RoutedMessage): Promise<void> {
    const { text, chat, images, squad } = message;
    const featureId = await this.orchestrator.startFeature(text, {
      squad,
      model: task.model,
      effort: task.effort,
      chat,
      editor: kit !== null,
    });
    await this.human.notify(
      chat,
      `feature ${featureId} started: ${text.slice(0, STARTED_REQUEST_SHOWN_CHARS)}`,
    );
    if (images.length > 0) await this.human.notify(chat, FILES_NOT_PASSED_ON);
  }
}
