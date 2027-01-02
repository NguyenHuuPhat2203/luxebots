import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Roster } from "../agents/roster.ts";
import type { ClaudeAuth } from "../brains/auth.ts";
import { type Brain, Shaped, UnsupportedRequestError } from "../brains/brain.ts";
import type { ClaudeModels } from "../brains/claude_models.ts";
import type { Meter } from "../brains/meter.ts";
import { JsonSessionStore } from "../brains/sessions.ts";
import { AgentPicks } from "../chat/agent_picks.ts";
import { Analyses } from "../chat/analyses.ts";
import { Approvals } from "../chat/approvals.ts";
import { AutoResearch } from "../chat/autoresearch.ts";
import { Canvas } from "../chat/canvas.ts";
import { Challenges } from "../chat/challenge.ts";
import { Changes } from "../chat/changes.ts";
import { Context } from "../chat/context.ts";
import { Copies } from "../chat/copies.ts";
import { Fleet } from "../chat/fleet.ts";
import { FollowUpQueue, type QueueItem } from "../chat/follow_up_queue.ts";
import { type ChatSlipKind, watchdogLine } from "../chat/humans.ts";
import { Lobby, type SayOptions } from "../chat/lobby.ts";
import { Metrics } from "../chat/metrics.ts";
import { Originals } from "../chat/originals.ts";
import { Rewinds } from "../chat/rewinds.ts";
import type { Seat } from "../chat/seats.ts";
import { Steering } from "../chat/steering.ts";
import type { TurnEvent } from "../chat/turns.ts";
import { Watchdog } from "../chat/watchdog.ts";
import { type Attachment, PDF, type Role, type Toolkit, type TraceEvent } from "../core/domain.ts";
import { gateKey } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { homeDir, memoryDir, projectDir } from "../core/home.ts";
import type { McpConfig } from "../core/mcp.ts";
import type { MobileDevices } from "../core/mobile.ts";
import { NotesJournal } from "../core/notes_journal.ts";
import type { Secrets } from "../core/secrets.ts";
import { Settings } from "../core/settings.ts";
import { UiLog } from "../core/uilog.ts";
import type {
  ChannelMessage,
  ForkBody,
  JobMsg,
  LuxebotsView,
  PdfSpot,
  SlipMessage,
  SlipOutcome,
  TurnEnding,
  WatchSeverity,
} from "../core/wire.ts";
import { INBOX_CHAT, type Inbox } from "../mail/inbox.ts";
import { Memory } from "../memory/index.ts";
import { Orchestrator } from "../orchestrator/orchestrator.ts";
import { Humans } from "../orchestrator/ports.ts";
import {
  EventKind,
  type Feature,
  type FeatureEvent,
  type Gate,
  isOpen,
  payloadOf,
} from "../orchestrator/state.ts";
import { EventStore, FeatureChats } from "../orchestrator/store.ts";
import type { JobUpdate } from "../repo/checks.ts";
import { askedIn } from "../repo/pdf.ts";
import { Trust } from "../repo/trust.ts";
import { Retro } from "../reports/retro.ts";
import { ROUTINES_CHAT, Routines } from "../reports/routines.ts";
import { isAbort, Queue, type Slots, type TaskHandle, untilAborted } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import { unixNow } from "../std/dates.ts";
import { errorText } from "../std/errors.ts";
import { resolveReal } from "../std/files.ts";
import type { MachineUsage } from "../std/processes.ts";
import type { Json } from "../std/values.ts";
import type { ChatBridge } from "./chat_apps/chat_bridge.ts";
import { appChatCommands, appCommands } from "./commands/apps.ts";
import { authCommands } from "./commands/auth.ts";
import { autoresearchCommands } from "./commands/autoresearch.ts";
import { exportCommands } from "./commands/export.ts";
import { featureCommands } from "./commands/features.ts";
import { type Aside, forkCommands } from "./commands/fork.ts";
import { gitCommands } from "./commands/git.ts";
import { inboxCommands, routineCommands } from "./commands/inbox.ts";
import { Commands } from "./commands/index.ts";
import { mcpCommands } from "./commands/mcp.ts";
import { memoryCommands } from "./commands/memory.ts";
import { mobileCommands } from "./commands/mobile.ts";
import { type Develop, retroCommands } from "./commands/retro.ts";
import { secretCommands } from "./commands/secrets.ts";
import { contextCommands, type SteerChat } from "./commands/session.ts";
import { setupCommands } from "./commands/setup.ts";
import { subagentCommands } from "./commands/subagent.ts";
import { updateCommands } from "./commands/update.ts";
import type { RemotePolicy } from "./http.ts";
import { isLogged, SLIP } from "./lines.ts";
import { Subagents, type Tell } from "./subagents.ts";

const ENDED_JOB_KEPT_S: number = 60;

const serializedMessages = new WeakMap<ChannelMessage, string>();

export function serializedMessage(message: ChannelMessage): string {
  let json: string | undefined = serializedMessages.get(message);
  if (json === undefined) {
    json = JSON.stringify(message);
    serializedMessages.set(message, json);
  }
  return json;
}

class JobBoard {
  private readonly latest = new Map<string, JobMsg>();

  record(message: JobMsg): void {
    this.forgetOld();
    this.latest.set(`${message.channel}/${message.job}`, message);
  }

  current(): JobMsg[] {
    this.forgetOld();
    return [...this.latest.values()];
  }

  private forgetOld(): void {
    const now: number = unixNow();
    for (const [key, job] of this.latest) {
      if (job.ended !== undefined && now - job.ended > ENDED_JOB_KEPT_S) {
        this.latest.delete(key);
      }
    }
  }
}

interface PublishOptions {
  readonly isKept?: boolean;
}

interface HumanOptions {
  told?: boolean;
  sentAt?: number;
  images?: readonly Attachment[];
  client?: string;
  seat?: Seat;
  fork?: boolean;
  about?: PdfSpot;
}

type HumanMessage = Extract<ChannelMessage, { type: "human" }>;

function humanFields(options: HumanOptions): Partial<HumanMessage> {
  const { told = false, images = [], client = "", seat, about } = options;
  const pdfs: string[] = images
    .filter((attachment) => attachment.mediaType === PDF)
    .map((attachment) => attachment.name ?? "document.pdf");
  const pictures: number = images.length - pdfs.length;
  const fields: Partial<HumanMessage> = {};
  if (told) fields.told = true;
  if (pictures > 0) fields.images = pictures;
  if (pdfs.length > 0) fields.pdfs = pdfs;
  if (client !== "") fields.client = client;
  if (seat) fields.seat = seat;
  if (options.fork && client !== "") fields.fork = true;
  if (about) fields.about = about;
  return fields;
}

export class Channels extends Humans {
  private readonly log: UiLog | null;
  private readonly subscribers = new Set<Queue<ChannelMessage>>();
  private readonly jobBoard: JobBoard = new JobBoard();

  constructor(log: UiLog | null = null) {
    super();
    this.log = log;
  }

  publish(message: ChannelMessage, { isKept = true }: PublishOptions = {}): void {
    if (this.log && isKept && isLogged(message)) this.keep(this.log, message);
    for (const subscriber of this.subscribers) subscriber.put(message);
  }

  private keep(log: UiLog, message: ChannelMessage): void {
    const json: string = JSON.stringify(message);
    const id: number = log.append(message.channel, message, json);
    message.id = id;
    serializedMessages.set(message, `{"id":${id},${json.slice(1)}`);
  }

  get subscriptions(): ReadonlySet<Queue<ChannelMessage>> {
    return this.subscribers;
  }

  subscribe(): Queue<ChannelMessage> {
    const subscription = new Queue<ChannelMessage>();
    this.subscribers.add(subscription);
    return subscription;
  }

  unsubscribe(subscription: Queue<ChannelMessage>): void {
    this.subscribers.delete(subscription);
  }

  alert(channel: string, text: string): void {
    this.publish({ type: "notify", channel, text, at: unixNow() });
  }

  watchdog(chat: string, severity: WatchSeverity, note: string): void {
    this.publish({
      type: "notify",
      channel: chat,
      text: watchdogLine(severity, note),
      at: unixNow(),
      watchdog: severity,
    });
  }

  human(chat: string, text: string, options: HumanOptions = {}): void {
    const { sentAt: typedAt = unixNow() } = options;
    this.publish({ type: "human", channel: chat, text, at: typedAt, ...humanFields(options) });
  }

  state(feature: Feature, event: FeatureEvent, chat: string | null): void {
    this.publish({
      type: "state",
      channel: feature.id,
      state: String(feature.state),
      costUsd: feature.costUsd,
      chat,
    });
    if (event.kind === EventKind.APPROVED || event.kind === EventKind.REJECTED) {
      const answered = payloadOf(event, event.kind);
      const taskId: string | null = answered.taskId ?? null;
      this.publish({
        type: "decision",
        kind: "gate",
        key: gateKey(answered.gate, taskId),
        channel: feature.id,
        gate: answered.gate,
        taskId,
        approved: event.kind === EventKind.APPROVED,
      });
    }
  }

  override async ask(
    featureId: string,
    gate: Gate,
    text: string,
    taskId: string | null,
    data: Json | null = null,
  ): Promise<void> {
    const key: string = gateKey(String(gate), taskId);
    this.publish({
      type: "ask",
      kind: "gate",
      key,
      channel: featureId,
      gate: String(gate),
      text,
      taskId,
      data,
    });
  }

  slip(chat: string, kind: ChatSlipKind, key: string, text: string, data: Json | null): void {
    const ask: SlipMessage = {
      type: "ask",
      kind,
      key,
      channel: chat,
      gate: null,
      text,
      taskId: null,
      data,
    };
    this.publish(ask, { isKept: !this.isLastLogged(ask) });
  }

  private isLastLogged(ask: SlipMessage): boolean {
    if (!SLIP[ask.kind].kept) return false;
    const last: SlipMessage | null = this.log?.lastSlip(ask.channel, ask.key) ?? null;
    return (
      last !== null &&
      last.text === ask.text &&
      JSON.stringify(last.data ?? null) === JSON.stringify(ask.data)
    );
  }

  slipClosed(chat: string, kind: ChatSlipKind, key: string, outcome: SlipOutcome): void {
    this.publish({
      type: "decision",
      kind,
      key,
      channel: chat,
      gate: null,
      taskId: null,
      approved: outcome === "approved",
      ...(outcome === "withdrawn" ? { withdrawn: true as const } : {}),
    });
  }

  override async notify(channel: string, text: string): Promise<void> {
    this.publish({ type: "notify", channel, text });
  }

  async aside(chat: string, text: string): Promise<void> {
    this.publish({ type: "notify", channel: chat, text, aside: true });
  }

  trace(channel: string, role: string, event: TraceEvent, task: string | null = null): void {
    this.publish({
      type: "trace",
      channel,
      role,
      ...event,
      ...(task ? { task } : {}),
      at: unixNow(),
    });
  }

  turnStarted(chat: string): void {
    this.publish({ type: "turn", channel: chat, running: true });
  }

  turnEnded(chat: string, ended: TurnEnding): void {
    this.publish({ type: "turn", channel: chat, running: false, ended });
  }

  delivered(chat: string, id: string): void {
    this.publish({ type: "delivered", channel: chat, client: id });
  }

  override job(channel: string, job: JobUpdate): void {
    const message: JobMsg = { type: "job", channel, ...job };
    this.jobBoard.record(message);
    this.publish(message);
  }

  jobs(): JobMsg[] {
    return this.jobBoard.current();
  }
}

export interface Project {
  readonly repo: string;
  readonly orch: Orchestrator;
  readonly background: Background;
  readonly lobby: Lobby;
  readonly steering: Steering;
  readonly approvals: Approvals;
  readonly context: Context;
  readonly log: UiLog;
  readonly changes: Changes;
  readonly canvas: Canvas;
  readonly metrics: Metrics;
  readonly analyses: Analyses;
  readonly picks: AgentPicks;
  readonly copies: Copies | null;
  readonly channels: Channels;
  readonly user: string;
  readonly workspace: string;
  readonly retro: Retro;
  readonly routines: Routines | null;
  readonly queue: FollowUpQueue;
  readonly memory: Memory;
  readonly journal: NotesJournal;
  readonly settings: Settings;
  readonly roster: Roster;
  readonly links: FeatureChats;
  readonly trust: Trust;
  readonly subagents: Subagents;
  readonly autoresearch: AutoResearch | null;
  readonly commands: Commands;
}

export interface UserWorkspace {
  readonly dir: string;
  readonly user: string;
  readonly workspace: string;
}

export interface Shared {
  readonly auth: ClaudeAuth;
  readonly inbox: Inbox | null;
  readonly git: GitConfig | null;
  readonly mcp: McpConfig | null;
  readonly mobile?: MobileDevices | null;
  readonly remotePolicy?: RemotePolicy;
  readonly secrets: Secrets;
  readonly apps: ReadonlyMap<string, ChatBridge<string | number>>;
  readonly editorKit: (chat: string) => Toolkit | null;
  readonly nothing: Toolkit | null;
  readonly slots: Slots;
  readonly meter: Meter;
  readonly models: ClaudeModels;
  readonly usage: MachineUsage | null;
  readonly luxebots: () => LuxebotsView;
}

export type SteerResult = { told: true } | { told: false; turn: TaskHandle<void> };

const SAID_LINES_FOR_PDF_QUESTION: number = 10;

function askedText(log: UiLog, chat: string, text: string, about: PdfSpot | undefined): string {
  return about ? askedIn(about, text, log.said(chat, SAID_LINES_FOR_PDF_QUESTION)) : text;
}

export function steer(
  project: Pick<Project, "lobby" | "steering" | "channels" | "queue" | "log">,
  chat: string,
  text: string,
  options: SayOptions & { shown?: string; typedAt?: number; about?: PdfSpot } = {},
): SteerResult {
  const { id = randomUUID(), shown = text, typedAt, about, ...say } = options;
  const images: readonly Attachment[] = options.images ?? [];
  const asked: string = askedText(project.log, chat, text, about);
  const read: string = options.editorContext ? `${asked}\n\n${options.editorContext}` : asked;
  const told: boolean = project.steering.tell(chat, read, {
    id,
    images,
    seat: options.seat,
  });
  const isForkPoint: boolean = !told && options.seat === undefined;
  project.channels.human(chat, shown, {
    told,
    images,
    client: id,
    seat: options.seat,
    fork: isForkPoint,
    sentAt: typedAt,
    about,
  });
  if (told) return { told };
  const turn: TaskHandle<void> = project.lobby.say(asked, { ...say, chat, id });
  project.queue.resume(chat);
  return { told, turn };
}

const FORK_LEAVES_CHANGE_NOTE: string =
  "this chat continues the conversation, not the work tree: the change open in the chat it was forked from stays there";

const FORK_SHARES_COPY_NOTE: string =
  "this chat works in the same copy of the code as the one it was forked from";

export async function fork(
  project: Pick<Project, "analyses" | "picks" | "context" | "changes" | "channels" | "copies">,
  chat: string,
  row: number,
): Promise<ForkBody> {
  const forked: ForkBody = project.context.fork(chat, row);
  if (project.analyses.has(chat)) project.analyses.add(forked.channel);
  const agent = project.picks.agentOf(chat);
  if (agent !== null) project.picks.keep(forked.channel, agent);
  if (project.copies?.view(chat)) {
    project.copies.share(chat, forked.channel);
    await project.channels.notify(forked.channel, FORK_SHARES_COPY_NOTE);
  }
  if (project.changes.files(chat).length > 0) {
    await project.channels.notify(forked.channel, FORK_LEAVES_CHANGE_NOTE);
  }
  return forked;
}

function deletionRefusal(project: Project, chat: string): string | null {
  const { copies, changes, orch } = project;
  if (project.lobby.running(chat) || project.autoresearch?.runsIn(chat)) {
    return "the agent is still at work in this task: stop it first";
  }
  if (
    orch.flowsOn &&
    project.links.featuresOf(chat).some((featureId) => isOpen(orch.feature(featureId)))
  ) {
    return "the team is still at work on this task: cancel its feature first";
  }
  if (copies?.sharing(chat).length !== 1 && changes.slipKeyOf(chat) !== null) {
    return "this task has a change you have not decided: approve or reject it first";
  }
  return null;
}

export async function deleteChat(project: Project, chat: string): Promise<string | null> {
  const refused: string | null = deletionRefusal(project, chat);
  if (refused !== null) return refused;
  const { copies, changes } = project;
  if (copies?.sharing(chat).length === 1) {
    try {
      await copies.discard(chat);
    } catch (error) {
      return errorText(error);
    }
    changes.discard(chat);
  }
  copies?.leave(chat);
  project.queue.drain(chat);
  project.steering.takeOwedNotes(chat);
  project.context.clear(chat);
  project.analyses.drop(chat);
  project.picks.drop(chat);
  project.channels.publish({ type: "reset", channel: chat });
  return null;
}

interface ProjectDisk {
  readonly remote: boolean;
  readonly dir: string;
  readonly marker: string;
  readonly user: string;
  readonly workspace: string;
  readonly trustFile: string | null;
  readonly memoryRepo: string | null;
  readonly shots: string | null;
  readonly git: GitConfig | null;
  readonly mcp: McpConfig | null;
  readonly secrets: Secrets | null;
}

function projectDiskOf(repo: string, owner: UserWorkspace | null, shared: Shared): ProjectDisk {
  if (owner !== null) {
    return {
      remote: true,
      dir: owner.dir,
      marker: owner.workspace,
      user: owner.user,
      workspace: owner.workspace,
      trustFile: null,
      memoryRepo: null,
      shots: null,
      git: null,
      mcp: null,
      secrets: null,
    };
  }
  const dir: string = projectDir(repo);
  return {
    remote: false,
    dir,
    marker: resolveReal(repo),
    user: "",
    workspace: "",
    trustFile: path.join(dir, "trust.json"),
    memoryRepo: repo,
    shots: path.join(dir, "shots"),
    git: shared.git,
    mcp: shared.mcp,
    secrets: shared.secrets,
  };
}

export const STATE_DB: string = "events.db";

interface Base {
  readonly repo: string;
  readonly place: ProjectDisk;
  readonly stateFile: string;
  readonly trust: Trust;
  readonly brain: Brain;
  readonly sessions: JsonSessionStore;
  readonly log: UiLog;
  readonly rewinds: Rewinds;
  readonly channels: Channels;
  readonly background: Background;
  readonly links: FeatureChats;
  readonly canvas: Canvas;
  readonly metrics: Metrics;
  readonly memory: Memory;
  readonly journal: NotesJournal;
  readonly settings: Settings;
  readonly roster: Roster;
}

export function shapedBy(provider: Brain, trust: Trust): Brain {
  return new Shaped(
    provider,
    (request) =>
      trust.isTrusted ? request : { ...request, access: { ...request.access, trusted: false } },
    (error) => {
      if (error.reason === "over_budget") {
        const how: string = "it opens again tomorrow, or when /settings daily is raised";
        return new UnsupportedRequestError(error.reason, `${error.message}: ${how}`);
      }
      if (error.reason !== "untrusted") return error;
      const how: string = "/trust this folder first, or put the role on a Claude model";
      return new UnsupportedRequestError(error.reason, `${error.message}: ${how}`);
    },
  );
}

function memoryOf(repo: string, place: ProjectDisk): Memory {
  const secrets: Secrets | null = place.secrets;
  return new Memory(
    path.join(place.dir, "memory.db"),
    place.memoryRepo,
    memoryDir(repo),
    secrets === null ? {} : { secrets: () => secrets.redactable() },
  );
}

function openProjectBase(repo: string, provider: Brain, place: ProjectDisk): Base {
  mkdirSync(place.dir, { recursive: true });
  writeFileSync(path.join(place.dir, "repo.txt"), place.marker, "utf-8");
  const stateFile: string = path.join(place.dir, STATE_DB);
  const trust: Trust = new Trust(place.trustFile, repo);
  const log: UiLog = new UiLog(stateFile);
  const links: FeatureChats = new FeatureChats(path.join(place.dir, "links.json"));
  return {
    repo,
    place,
    stateFile,
    trust,
    brain: shapedBy(provider, trust),
    sessions: new JsonSessionStore(path.join(place.dir, "sessions.json")),
    log,
    rewinds: new Rewinds(stateFile),
    channels: new Channels(log),
    background: new Background(),
    links,
    canvas: new Canvas({
      dir: path.join(place.dir, "canvas"),
      shots: place.shots,
      chatOf: (featureId: string) => links.chatOf(featureId),
    }),
    metrics: new Metrics({
      file: path.join(place.dir, "metrics.json"),
      root: repo,
      owner: place.user,
    }),
    memory: memoryOf(repo, place),
    journal: new NotesJournal(memoryDir(repo), path.join(place.dir, "notes-journal.ndjson")),
    settings: new Settings(path.join(homeDir(), "settings.json"), place.remote ? "yolo" : "exec"),
    roster: new Roster(),
  };
}

function orchestratorOf(base: Base, shared: Shared): Orchestrator {
  const { channels, links } = base;
  const orch: Orchestrator = new Orchestrator(
    new EventStore(base.stateFile),
    base.brain,
    base.sessions,
    channels,
    base.repo,
    {
      shots: base.place.shots,
      onTrace: (featureId: string, role: Role, event: TraceEvent, task: string | null) =>
        channels.trace(featureId, role, event, task),
      onState: (feature: Feature, event: FeatureEvent) =>
        channels.state(feature, event, links.chatOf(feature.id)),
      companyServer: base.place.remote,
      settings: base.settings,
      slots: shared.slots,
      meter: shared.meter,
      roster: base.roster,
      background: base.background,
      links,
      memory: base.memory,
      canvas: base.canvas,
      journal: base.journal,
      editorKit: shared.editorKit,
      trust: base.trust,
      git: base.place.git,
      secrets: () => base.place.secrets?.redactable() ?? {},
    },
  );
  if (base.place.remote) orch.rememberAll();
  return orch;
}

interface ChatStores {
  readonly copies: Copies | null;
  readonly analyses: Analyses;
  readonly picks: AgentPicks;
  readonly originals: Originals | null;
  readonly changes: Changes;
}

function copiesOf(base: Base): Copies | null {
  if (base.place.remote) return null;
  const { channels, log } = base;
  return new Copies({
    repo: base.repo,
    file: path.join(base.place.dir, "copies.json"),
    git: base.place.git,
    trust: base.trust,
    title: (chat: string) => log.title(chat),
    asked: (chat: string) => log.load(chat).filter((message) => message.type === "human"),
    notify: (chat: string, text: string) => channels.notify(chat, text),
    secrets: () => base.place.secrets?.redactable() ?? {},
  });
}

function chatStoresOf(base: Base): ChatStores {
  const copies: Copies | null = copiesOf(base);
  const analyses: Analyses = new Analyses(path.join(base.place.dir, "analyses.json"));
  const picks: AgentPicks = new AgentPicks(path.join(base.place.dir, "agent_picks.json"));
  const originals: Originals | null = base.place.remote
    ? null
    : new Originals(path.join(base.place.dir, "originals"), base.repo);
  const changes: Changes = new Changes({
    databaseFile: base.stateFile,
    stateDir: base.place.dir,
    repoDir: base.repo,
    host: base.channels,
    memory: base.memory.harness,
    places: copies,
    data: originals && {
      among: (chat: string, files: string[]) => (analyses.has(chat) ? originals.among(files) : []),
      back: (files: string[]) => void base.background.spawn(() => originals.accept(files)),
    },
    refusal: base.trust.refusal,
  });
  return { copies, analyses, picks, originals, changes };
}

interface Attendance {
  readonly approvals: Approvals;
  readonly steering: Steering;
  readonly fleet: Fleet;
}

function attendanceOf(base: Base, shared: Shared): Attendance {
  const { channels, log } = base;
  const approvals: Approvals = new Approvals(
    channels,
    path.join(base.place.dir, "web.json"),
    <Result>(wait: () => Promise<Result>): Promise<Result> => shared.slots.lendPlaceWhile(wait),
  );
  const steering: Steering = new Steering(channels, approvals);
  const fleet: Fleet = new Fleet((chat) =>
    log.load(chat).flatMap((message) => (message.type === "trace" ? [message] : [])),
  );
  return { approvals, steering, fleet };
}

interface LobbyParts extends ChatStores, Attendance {
  readonly onEnded: (chat: string, ended: TurnEnding) => void;
}

function lobbyOf(base: Base, orch: Orchestrator, shared: Shared, parts: LobbyParts): Lobby {
  const { channels, log, repo } = base;
  const { changes, analyses, picks, originals, copies, approvals, steering, fleet, onEnded } =
    parts;
  return new Lobby(orch, base.brain, base.sessions, channels, base.background, {
    settings: base.settings,
    changes,
    canvas: base.canvas,
    metrics: base.metrics,
    analyses,
    picks,
    challenges: new Challenges({
      file: path.join(base.place.dir, "challenges.json"),
      log,
      publish: (message: ChannelMessage) => channels.publish(message),
      analyses,
      isAutomatic: () => base.settings.autoChallenge(),
    }),
    originals,
    copies,
    approvals,
    rewinds: base.rewinds,
    conductor: orch.conductor,
    slots: shared.slots,
    steering,
    watchdog: new Watchdog(base.brain, base.sessions, base.background, base.settings),
    trust: base.trust,
    roster: base.roster,
    memory: base.memory,
    chats: log,
    journal: base.journal,
    desk: shared.inbox?.desk ?? null,
    cwd: repo,
    onTrace: (featureId: string, role: string, event: TraceEvent) =>
      channels.trace(featureId, role, event),
    fleet,
    onTurn: ({ chat, isRunning, ended }: TurnEvent) => {
      if (isRunning || ended === undefined) return channels.turnStarted(chat);
      channels.turnEnded(chat, ended);
      onEnded(chat, ended);
    },
    said: (chat: string) => log.said(chat),
    recent: (chat: string) => log.recent(chat),
  });
}

function followUpQueueOf(base: Base, shared: Shared, lobby: Lobby): FollowUpQueue {
  const { channels, log } = base;
  const queue: FollowUpQueue = new FollowUpQueue(path.join(base.place.dir, "queue.json"), {
    busy: (chat: string) => lobby.running(chat),
    send: (chat: string, item: QueueItem) => {
      channels.human(chat, item.text, {
        images: item.images,
        client: item.id,
        fork: true,
        about: item.about,
      });
      lobby.say(askedText(log, chat, item.text, item.about), {
        chat,
        id: item.id,
        model: item.model,
        effort: item.effort,
        kit: shared.nothing,
        images: item.images,
        followUp: true,
      });
    },
    changed: (chat: string) =>
      channels.publish({ type: "queue", channel: chat, ...queue.view(chat) }),
  });
  return queue;
}

interface ChatParts {
  readonly analyses: Analyses;
  readonly picks: AgentPicks;
  readonly changes: Changes;
  readonly copies: Copies | null;
  readonly approvals: Approvals;
  readonly steering: Steering;
  readonly lobby: Lobby;
  readonly queue: FollowUpQueue;
  readonly context: Context;
  readonly subagents: Subagents;
}

function buildChatParts(base: Base, orch: Orchestrator, shared: Shared): ChatParts {
  const { channels, log, repo } = base;
  const stores: ChatStores = chatStoresOf(base);
  const attendance: Attendance = attendanceOf(base, shared);
  const { copies, analyses, picks, changes } = stores;
  const { approvals, steering, fleet } = attendance;
  const lobby: Lobby = lobbyOf(base, orch, shared, {
    ...stores,
    ...attendance,
    onEnded: (chat: string, ended: TurnEnding) => queue.ended(chat, ended),
  });
  const queue: FollowUpQueue = followUpQueueOf(base, shared, lobby);
  const context: Context = new Context({
    sessions: base.sessions,
    log,
    brain: base.brain,
    human: channels,
    background: base.background,
    where: (chat: string) => copies?.where(chat) ?? repo,
    approvals,
    rewinds: base.rewinds,
  });
  const subagents: Subagents = new Subagents({
    fleet,
    steering,
    orch,
    tell: (chat: string, text: string, { shown, kit }: Parameters<Tell>[2]) =>
      steer({ lobby, steering, channels, queue, log }, chat, text, { kit, shown }),
  });
  return {
    analyses,
    picks,
    changes,
    copies,
    approvals,
    steering,
    lobby,
    queue,
    context,
    subagents,
  };
}

interface OwnerParts {
  readonly routines: Routines | null;
  readonly autoresearch: AutoResearch | null;
}

const NO_OWNER_PARTS: OwnerParts = { routines: null, autoresearch: null };

function buildOwnerParts(
  base: Base,
  orch: Orchestrator,
  approvals: Approvals,
  shared: Shared,
): OwnerParts {
  const { channels } = base;
  return {
    routines: new Routines(
      path.join(base.place.dir, "routines.json"),
      base.repo,
      base.brain,
      orch,
      {
        memory: base.memory,
        links: base.links,
        refusal: base.trust.refusal,
        notify: (text: string) => channels.alert(ROUTINES_CHAT, text),
        secrets: shared.secrets,
        scope: path.basename(base.place.dir),
      },
    ),
    autoresearch: new AutoResearch({
      repo: base.repo,
      slots: shared.slots,
      brain: base.brain,
      sessions: base.sessions,
      settings: base.settings,
      approvals,
      trust: base.trust,
      background: base.background,
      notify: (chat: string, text: string) => channels.notify(chat, text),
      trace: (chat: string, role: string, event: TraceEvent) => channels.trace(chat, role, event),
    }),
  };
}

type BuiltProject = Omit<Project, "commands">;

interface CommandContext {
  readonly project: BuiltProject;
  readonly shared: Shared;
  readonly place: ProjectDisk;
  readonly onFlowsOn: () => Promise<void>;
}

async function waitForTurn(turn: TaskHandle<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return;
  try {
    await untilAborted(turn.promise, signal);
  } catch (error) {
    if (isAbort(error)) turn.abort();
    throw error;
  }
}

interface TurnStarters {
  readonly develop: Develop;
  readonly steering: SteerChat;
  readonly aside: Aside;
}

function turnStartersOf(project: BuiltProject): TurnStarters {
  return {
    develop: (chat: string, text: string, kit: Toolkit | null, signal?: AbortSignal) =>
      waitForTurn(project.lobby.develop(text, { chat, kit }), signal),
    steering: async (chat: string, text: string, kit: Toolkit | null, signal?: AbortSignal) => {
      const sent: SteerResult = steer(project, chat, text, { kit });
      if (!sent.told) await waitForTurn(sent.turn, signal);
    },
    aside: (chat: string, question: string, signal?: AbortSignal) =>
      waitForTurn(project.lobby.aside(chat, question), signal),
  };
}

function commandsOf({ project, shared, place, onFlowsOn }: CommandContext): Commands {
  const apps: string[] = [...shared.apps.keys()];
  const reset = (featureId: string): void =>
    project.channels.publish({ type: "reset", channel: featureId });
  const { develop, steering, aside } = turnStartersOf(project);
  return new Commands(
    [
      authCommands(shared.auth, place.secrets),
      updateCommands(shared.auth.cli, () => shared.meter.running()),
      secretCommands(place.secrets),
      setupCommands(project.settings, project.roster, onFlowsOn, project.trust),
      contextCommands(project.context, reset, steering),
      subagentCommands(project.subagents, waitForTurn),
      exportCommands(),
      featureCommands(project, project.context, reset),
      forkCommands(project.log, (chat, row) => fork(project, chat, row), aside),
      inboxCommands(shared.inbox, apps, () => project.log.clear(INBOX_CHAT)),
      gitCommands(place.git, project.orch),
      mcpCommands(place.mcp, project.roster),
      mobileCommands(shared.mobile ?? null, shared.remotePolicy),
      routineCommands(project.routines),
      retroCommands(project.orch, project.retro, project.changes, project.memory, develop),
      autoresearchCommands(project.autoresearch),
      memoryCommands(project.log, project.memory, place.memoryRepo, apps),
      appCommands(shared.apps),
      appChatCommands(),
    ],
    (chat, text) => project.channels.notify(chat, text),
    shared.apps,
  );
}

export function buildProject(
  repo: string,
  provider: Brain,
  owner: UserWorkspace | null,
  shared: Shared,
  onFlowsOn: () => Promise<void>,
): Project {
  const place: ProjectDisk = projectDiskOf(repo, owner, shared);
  const base: Base = openProjectBase(repo, provider, place);
  const orch: Orchestrator = orchestratorOf(base, shared);
  const chatParts: ChatParts = buildChatParts(base, orch, shared);
  const retro: Retro = new Retro(orch, base.brain, repo, chatParts.changes);
  const ownerParts: OwnerParts = place.remote
    ? NO_OWNER_PARTS
    : buildOwnerParts(base, orch, chatParts.approvals, shared);
  const { background, log, channels, canvas, memory, journal, settings, roster, links, trust } =
    base;
  const { metrics } = base;
  const built: BuiltProject = {
    repo,
    orch,
    ...chatParts,
    background,
    log,
    channels,
    canvas,
    metrics,
    memory,
    journal,
    settings,
    roster,
    links,
    trust,
    user: place.user,
    workspace: place.workspace,
    retro,
    ...ownerParts,
  };
  return { ...built, commands: commandsOf({ project: built, shared, place, onFlowsOn }) };
}
