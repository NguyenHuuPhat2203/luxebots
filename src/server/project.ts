/** One repository the agents work in: its event log, sessions, lobby, and the channels its UIs listen on. */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Roster } from "../agents/roster.ts";
import type { ClaudeAuth } from "../brains/auth.ts";
import { type Brain, Shaped, UnsupportedRequestError } from "../brains/brain.ts";
import type { ClaudeModels } from "../brains/claude_models.ts";
import type { Meter } from "../brains/meter.ts";
import { JsonSessionStore } from "../brains/sessions.ts";
import { Analyses } from "../chat/analyses.ts";
import { Approvals } from "../chat/approvals.ts";
import { AutoResearch } from "../chat/autoresearch.ts";
import { Canvas } from "../chat/canvas.ts";
import { Changes } from "../chat/changes.ts";
import { Context } from "../chat/context.ts";
import { Copies } from "../chat/copies.ts";
import { Fleet } from "../chat/fleet.ts";
import { FollowUpQueue } from "../chat/follow_up_queue.ts";
import { type ChatSlipKind, watchdogLine } from "../chat/humans.ts";
import { Lobby, type SayOptions } from "../chat/lobby.ts";
import { Originals } from "../chat/originals.ts";
import { Rewinds } from "../chat/rewinds.ts";
import type { Seat } from "../chat/seats.ts";
import { Steering } from "../chat/steering.ts";
import { Watchdog } from "../chat/watchdog.ts";
import { type Attachment, PDF, Role, type Toolkit, type TraceEvent } from "../core/domain.ts";
import { gateKey } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { homeDir, memoryDir, projectDir } from "../core/home.ts";
import type { McpConfig } from "../core/mcp.ts";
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
  WatchSeverity,
} from "../core/wire.ts";
import type { Inbox } from "../mail/inbox.ts";
import { Memory } from "../memory/index.ts";
import { Orchestrator } from "../orchestrator/orchestrator.ts";
import { Humans } from "../orchestrator/ports.ts";
import {
  type Event,
  EventKind,
  type Feature,
  type Gate,
  isOpen,
  payloadOf,
} from "../orchestrator/state.ts";
import { EventStore, Links } from "../orchestrator/store.ts";
import type { JobUpdate } from "../repo/checks.ts";
import { askedIn } from "../repo/pdf.ts";
import { Trust } from "../repo/trust.ts";
import { Retro } from "../reports/retro.ts";
import { ROUTINES_CHAT, Routines } from "../reports/routines.ts";
import { type Handle, isAbort, Queue, type Slots, untilAborted } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import { errorText, type Json, resolveReal, unixNow } from "../std/compat.ts";
import type { MachineUsage } from "../std/processes.ts";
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
import { type Develop, retroCommands } from "./commands/retro.ts";
import { secretCommands } from "./commands/secrets.ts";
import { contextCommands, type SteerFn } from "./commands/session.ts";
import { setupCommands } from "./commands/setup.ts";
import { subagentCommands } from "./commands/subagent.ts";
import { updateCommands } from "./commands/update.ts";
import { LIVE, SLIP } from "./lines.ts";
import { Subagents } from "./subagents.ts";

/** How long a job that ended stays in the list of jobs. */
const JOB_KEPT_S = 60;

/**
 * A project's channels, all of them, and the only way to its humans: what the orchestrator, the
 * lobby and the contexts say goes to every subscriber (the stream of the web UI and the terminal
 * chat, the chat apps, the editor endpoint), each message naming its channel (a feature's id or a
 * chat's), and everything but the live messages is also kept in the UI log (with its row id) so
 * a UI can reload. A new surface subscribes; there is no second `Channels`.
 * No consumer reads a message's text for meaning: what happened is in fields.
 */
export class Channels extends Humans {
  private readonly log: UiLog | null;
  private readonly subs = new Set<Queue<ChannelMessage>>();
  /** feature/job -> its latest message: running, or ended within `JOB_KEPT_S` */
  private readonly latest = new Map<string, JobMsg>();
  constructor(log: UiLog | null = null) {
    super();
    this.log = log;
  }

  /** `keep`: also write it to the UI log (unless it is a live message by nature). */
  push(msg: ChannelMessage, keep = true): void {
    const live =
      LIVE.includes(msg.type) ||
      (msg.type === "trace" && msg.kind === "delta") ||
      (msg.type === "ask" && !SLIP[msg.kind].kept); // a tool call waits only in this run
    if (this.log && keep && !live) msg.id = this.log.append(msg.channel, msg);
    for (const q of this.subs) q.put(msg);
  }

  subscribe(): Queue<ChannelMessage> {
    const q = new Queue<ChannelMessage>();
    this.subs.add(q);
    return q;
  }

  unsubscribe(q: Queue<ChannelMessage>): void {
    this.subs.delete(q);
  }

  /** A note that the web UI's bell lists too: `at` marks a message as a notification. */
  alert(channel: string, text: string): void {
    this.push({ type: "notify", channel, text, at: unixNow() });
  }

  /** The watchdog's note on a running turn: a line of the chat, dated, so the bell can list a `blocker`. */
  watchdog(chat: string, severity: WatchSeverity, note: string): void {
    this.push({
      type: "notify",
      channel: chat,
      text: watchdogLine(severity, note),
      at: unixNow(),
      watchdog: severity,
    });
  }

  /**
   * What a human typed in `chat`, as the log keeps it. `told`: the chat's developer was at work
   * and reads it at its next step instead of a new turn. `at`: when (default now). `images`: what
   * it carried, kept as how many pictures and the PDFs' names. `client`: the id its sender gave it, if any. `seat`:
   * who typed it when it was not the owner. `fork`: its turn keeps the point a new chat can be
   * forked from (it needs `client`). `about`: the part of a PDF it asks about.
   */
  human(
    chat: string,
    text: string,
    opts: {
      told?: boolean;
      at?: number;
      images?: readonly Attachment[];
      client?: string;
      seat?: Seat;
      fork?: boolean;
      about?: PdfSpot;
    } = {},
  ): void {
    const { told = false, at = unixNow(), images = [], client = "", seat, fork = false } = opts;
    const pdfs = images.filter((i) => i.mediaType === PDF).map((i) => i.name ?? "document.pdf");
    const pictures = images.length - pdfs.length;
    this.push({
      type: "human",
      channel: chat,
      text,
      at,
      ...(told ? { told: true } : {}),
      ...(pictures > 0 ? { images: pictures } : {}),
      ...(pdfs.length > 0 ? { pdfs } : {}),
      ...(client !== "" ? { client } : {}),
      ...(seat ? { seat } : {}),
      ...(fork && client !== "" ? { fork: true as const } : {}),
      ...(opts.about ? { about: opts.about } : {}),
    });
  }

  /**
   * What a UI needs to know happened to a feature, as fields: its state and the chat it
   * answers to (`chat`), and a human's answer to a gate.
   */
  state(f: Feature, e: Event, chat: string | null): void {
    this.push({
      type: "state",
      channel: f.id,
      state: String(f.state),
      costUsd: f.costUsd,
      chat,
    });
    if (e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) {
      const answered = payloadOf(e, e.kind);
      const taskId = answered.taskId ?? null;
      this.push({
        type: "decision",
        kind: "gate",
        key: gateKey(answered.gate, taskId),
        channel: f.id,
        gate: answered.gate,
        taskId,
        approved: e.kind === EventKind.APPROVED,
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
    const key = gateKey(String(gate), taskId);
    this.push({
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

  /** A change or a tool call waits in `chat` (the editor's picker, a card, a slip in a chat app). */
  slip(chat: string, kind: ChatSlipKind, key: string, text: string, data: Json | null): void {
    // The log keeps one copy of a slip's content: the same slip put up again (a turn that left
    // the change as it was, a restart) reaches the live surfaces, which replace it by `key`, but
    // is not logged twice. ponytail: `lastAsk` scans the chat's log; index asks if logs get big.
    const last = SLIP[kind].kept ? (this.log?.lastSlip(chat, key) ?? null) : null;
    const again =
      last !== null &&
      last.text === text &&
      JSON.stringify(last.data ?? null) === JSON.stringify(data);
    this.push(
      { type: "ask", kind, key, channel: chat, gate: null, text, taskId: null, data },
      !again,
    );
  }

  /** The slip `key` of `chat` (a change or a tool call) is over; null: it went away unanswered. */
  settle(chat: string, kind: ChatSlipKind, key: string, approved: boolean | null): void {
    this.push({
      type: "decision",
      kind,
      key,
      channel: chat,
      gate: null,
      taskId: null,
      approved: approved === true,
      ...(approved === null ? { withdrawn: true as const } : {}),
    });
  }

  override async notify(channel: string, text: string): Promise<void> {
    this.push({ type: "notify", channel, text });
  }

  async aside(chat: string, text: string): Promise<void> {
    this.push({ type: "notify", channel: chat, text, aside: true });
  }

  trace(channel: string, role: string, event: TraceEvent, task: string | null = null): void {
    this.push({
      type: "trace",
      channel,
      role,
      ...event,
      ...(task ? { task } : {}),
      at: unixNow(),
    });
  }

  /** A chat's turn started or ended; live, so no log keeps it. */
  turn(chat: string, running: boolean, ended?: "done" | "stopped" | "failed"): void {
    this.push({
      type: "turn",
      channel: chat,
      running,
      ...(ended === undefined ? {} : { ended }),
    });
  }

  /** The chat's developer read the message `id` it was told; live, so no log keeps it. */
  delivered(chat: string, id: string): void {
    this.push({ type: "delivered", channel: chat, client: id });
  }

  /** A job's latest word, to every subscriber and the list of `jobs`; live, so no log keeps it. */
  override job(channel: string, job: JobUpdate): void {
    const msg: JobMsg = { type: "job", channel, ...job };
    this.jobs(); // forgets the old ones
    this.latest.set(`${channel}/${job.job}`, msg);
    this.push(msg);
  }

  /** The jobs running, and those that ended in the last minute. */
  jobs(): JobMsg[] {
    const now = unixNow();
    for (const [key, j] of this.latest) {
      if (j.ended !== undefined && now - j.ended > JOB_KEPT_S) this.latest.delete(key);
    }
    return [...this.latest.values()];
  }
}

/**
 * One repository the agents work in, with its own feature events, UI log, sessions and lobby.
 * The CLI builds the default one (`workspaces/`); the editor endpoint builds more on demand,
 * keyed by the workspace the editor reports (VS Code's `Current working directory`). On a
 * company server it is one user's (`user`) and the repository is not here: `workspace` =
 * the folder as that user's editor names it, `repo` = an empty folder the agents start in.
 * `routines` is null on a company server: the repo is not on its disk.
 */
export interface Project {
  readonly repo: string;
  readonly orch: Orchestrator;
  /** The tasks of its agents (turns, runs, compactions): stopping the app aborts them (`Projects.stop`). */
  readonly background: Background;
  readonly lobby: Lobby;
  /** What a human types while a chat's developer works: told to its run, taken back, given back on a Stop. */
  readonly steering: Steering;
  /** The tool calls waiting for a human, and what each chat approved for itself. */
  readonly approvals: Approvals;
  readonly context: Context;
  readonly log: UiLog;
  /** What the chats' developers left in the repo, to be decided (`/stats` and `/retro` read them). */
  readonly changes: Changes;
  /** The figures its agents made (the Canvas pane). */
  readonly canvas: Canvas;
  /** Which chats are analysis tasks. */
  readonly analyses: Analyses;
  /** The copies of the code that tasks work in; null on a company server, whose repo is not on its disk. */
  readonly copies: Copies | null;
  readonly channels: Channels;
  readonly user: string;
  readonly workspace: string;
  readonly retro: Retro;
  readonly routines: Routines | null;
  /** The follow-ups waiting for each chat's turn to end. */
  readonly queue: FollowUpQueue;
  /** What the project's agents remember. */
  readonly memory: Memory;
  /** The auto memory notes' journal: every version a run or a hand left, for History and Restore. */
  readonly journal: NotesJournal;
  /** The model each role runs on (`/settings`). */
  readonly settings: Settings;
  /** The custom agents of the roster folder. */
  readonly roster: Roster;
  /** Which chat each feature answers to. */
  readonly links: Links;
  /** Whether its human trusts the repo (`/trust`); always on for a company server's project. */
  readonly trust: Trust;
  /** What a human does to one running agent: stop a subagent or a feature's task, steer or revive a subagent. */
  readonly subagents: Subagents;
  /** The optimise loop (`/autoresearch`); null on a company server, whose repo is not on its disk. */
  readonly autoresearch: AutoResearch | null;
  /** The slash commands of this project, built once; each call says where it was typed. */
  readonly commands: Commands;
}

/** A company server's project: where its log and sessions go, whose it is, and the workspace as that user's editor names it. */
export interface UserWorkspace {
  readonly dir: string;
  readonly user: string;
  readonly workspace: string;
}

/**
 * What every project of one process shares, built once by the CLI (`compose`) and handed
 * to each project as it is built.
 */
export interface Shared {
  readonly auth: ClaudeAuth;
  /** a personal install's mailbox; null: none (a company server never has one) */
  readonly inbox: Inbox | null;
  /** a personal install's git hosting config; null on company server or terminal light app */
  readonly git: GitConfig | null;
  /** a personal install's MCP servers for the agents; null on a company server */
  readonly mcp: McpConfig | null;
  /** the home's credentials (`core/secrets.ts`) */
  readonly secrets: Secrets;
  /** the chat apps by name (none on a company server) */
  readonly apps: ReadonlyMap<string, ChatBridge<string | number>>;
  /** chat -> the tools its editor lends, or null */
  readonly editorKit: (chat: string) => Toolkit | null;
  /** What agents get when no editor lends tools. */
  readonly nothing: Toolkit | null;
  /** how many agents work at once, over every project (`/settings parallel`); a chat's developer takes its place at once */
  readonly slots: Slots;
  /** the provider's quota and what the day has cost, over every agent of the process */
  readonly meter: Meter;
  /** which models the machine's Claude Code offers */
  readonly models: ClaudeModels;
  /** what the agents use of this machine; null on a company server */
  readonly usage: MachineUsage | null;
  /** which luxebots this is, and whether a newer one is out */
  readonly luxebots: () => LuxebotsView;
}

/** What `steer` did with the words: the running turn took them, or they started `turn`. */
export type SteerResult = { told: true } | { told: false; turn: Handle<void> };

/**
 * The human's words for the chat's developer, as the log keeps them: told to the running turn
 * (it reads them at its next step, and the channels say `delivered` with `id` then), else a
 * turn of their own (`opts` as `Lobby.say` takes them), which sets a paused follow-up queue
 * going again. `shown`: what the log keeps when the model reads more than the human typed (a
 * word for one subagent, wrapped in what the developer needs to pass it on). `at`: when it was
 * typed (default now). `about`: the part of a PDF it asks about, for the log. A told steer carries the `editorContext` too, which a turn reads with its words.
 */
export function steer(
  p: Pick<Project, "lobby" | "steering" | "channels" | "queue" | "log">,
  chat: string,
  text: string,
  opts: SayOptions & { shown?: string; at?: number; about?: PdfSpot } = {},
): SteerResult {
  const { id = randomUUID(), shown = text, at, about, ...say } = opts;
  const images = opts.images ?? [];
  const asked = about ? askedIn(about, text, p.log.said(chat, 10)) : text;
  const read = opts.editorContext ? `${asked}\n\n${opts.editorContext}` : asked;
  const told = p.steering.tell(chat, read, { id, images });
  // the owner's own turn keeps a point to fork from; a steer is read inside a turn that began before it
  const fork = !told && opts.seat === undefined;
  p.channels.human(chat, shown, {
    told,
    images,
    client: id,
    seat: opts.seat,
    fork,
    at,
    about,
  });
  if (told) return { told };
  const turn = p.lobby.say(asked, { ...say, chat, id });
  p.queue.resume(chat);
  return { told, turn };
}

/** What the first line of a fork says when the chat it came from has a change open. */
const FORK_LEAVES_CHANGE_NOTE =
  "this chat continues the conversation, not the work tree: the change open in the chat it was forked from stays there";

/** What the first line of a fork says when the chat it came from works in a copy of the code. */
const FORK_SHARES_COPY_NOTE =
  "this chat works in the same copy of the code as the one it was forked from";

/**
 * A new chat forked from `chat` at its message at log row `row` (`Context.fork`; a `ForkRefused` says why
 * it cannot be): when the chat has a change open, the new one says once that the change stays where it is.
 * A chat that works in a copy of the code shares it with its fork, and an analysis is forked into one.
 */
export async function fork(
  p: Pick<Project, "analyses" | "context" | "changes" | "channels" | "copies">,
  chat: string,
  row: number,
): Promise<ForkBody> {
  const forked = p.context.fork(chat, row);
  if (p.analyses.has(chat)) p.analyses.add(forked.channel);
  if (p.copies?.view(chat)) {
    p.copies.share(chat, forked.channel);
    await p.channels.notify(forked.channel, FORK_SHARES_COPY_NOTE);
  }
  if (p.changes.files(chat).length > 0)
    await p.channels.notify(forked.channel, FORK_LEAVES_CHANGE_NOTE);
  return forked;
}

/**
 * Deletes `chat` for good -> why it cannot be, or null: its log and sessions, the follow-ups queued in it, and the copy
 * of the code it works in when no fork shares it. What waits or runs in it is ended by its human first. The project's
 * folder, the figures its agent made and what the project remembers stay.
 */
export async function deleteChat(p: Project, chat: string): Promise<string | null> {
  const { copies, changes, orch } = p;
  if (p.lobby.running(chat) || p.autoresearch?.runsIn(chat)) {
    return "the agent is still at work in this task: stop it first";
  }
  if (orch.flowsOn && p.links.features(chat).some((fid) => isOpen(orch.feature(fid)))) {
    return "the team is still at work on this task: cancel its feature first";
  }
  const alone = copies?.sharing(chat).length === 1;
  // in the folder, or a copy a fork shares, the files stay changed: whether they should is its human's to say
  if (!alone && changes.asking(chat) !== null) {
    return "this task has a change you have not decided: approve or reject it first";
  }
  if (alone) {
    try {
      await copies.discard(chat);
    } catch (e) {
      return errorText(e);
    }
    changes.discard(chat);
  }
  copies?.leave(chat);
  p.queue.drain(chat);
  p.steering.owed(chat);
  p.context.clear(chat);
  p.analyses.drop(chat);
  p.channels.push({ type: "reset", channel: chat });
  return null;
}

/** The slash commands of a built project: each area gets only what it touches (`place`: what its repo's disk lends). */
function commandsOf(
  p: Omit<Project, "commands">,
  shared: Shared,
  place: ProjectDisk,
  onFlowsOn: () => Promise<void>,
): Commands {
  const apps = [...shared.apps.keys()];
  const reset = (fid: string): void => p.channels.push({ type: "reset", channel: fid });
  /** With a `signal` the call waits for `turn` (the editor's response stays open for it) and stops it with the signal; without, the turn runs on after the command returns. */
  const watch = async (turn: Handle<void>, signal?: AbortSignal): Promise<void> => {
    if (signal === undefined) return;
    try {
      await untilAborted(turn.promise, signal);
    } catch (e) {
      if (isAbort(e)) turn.abort();
      throw e;
    }
  };
  const develop: Develop = (chat, text, kit, signal) =>
    watch(p.lobby.develop(text, { chat, kit }), signal);
  const steering: SteerFn = async (chat, text, kit, signal) => {
    const done = steer(p, chat, text, { kit });
    if (!done.told) await watch(done.turn, signal);
  };
  const aside: Aside = (chat, question, signal) => watch(p.lobby.aside(chat, question), signal);
  return new Commands(
    [
      authCommands(shared.auth, place.secrets),
      updateCommands(shared.auth.cli, () => shared.meter.running()),
      secretCommands(place.secrets),
      setupCommands(p.settings, p.roster, onFlowsOn, p.trust),
      contextCommands(p.context, reset, steering),
      subagentCommands(p.subagents, watch),
      exportCommands(),
      featureCommands(p, p.context, reset),
      forkCommands(p.log, (chat, row) => fork(p, chat, row), aside),
      inboxCommands(shared.inbox, apps),
      gitCommands(place.git, p.orch),
      mcpCommands(place.mcp, p.roster),
      routineCommands(p.routines),
      retroCommands(p.orch, p.retro, p.changes, p.memory, develop),
      autoresearchCommands(p.autoresearch),
      memoryCommands(p.log, p.memory, place.memoryRepo, apps),
      appCommands(shared.apps),
      appChatCommands(),
    ],
    (chat, text) => p.channels.notify(chat, text),
    shared.apps,
  );
}
/**
 * What a project takes from the disk it is on. A personal install's repo is here, so it has
 * a trust file, a memory of the repo, shots, git hosting, MCP servers and the credentials; a
 * company server's project is one user's, its repo on the user's machine, and has none of them.
 */
interface ProjectDisk {
  readonly remote: boolean;
  /** where its state goes */
  readonly dir: string;
  /** what its `repo.txt` says: the folder, as this project's own humans name it */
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
  const dir = projectDir(repo);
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

/**
 * The one SQLite file of a project. Four stores keep their own tables in it and none reads
 * another's: the orchestrator's feature events (`EventStore`: `events`), what humans saw
 * (`UiLog`: `log`), the chats' changes (`Changes`) and where the chats' developers stood before
 * each message (`Rewinds`). It keeps its first name, from when it
 * held the events alone: `Projects.current` reads its date, and an older build opens it.
 */
const STATE_DB = "events.db";

/** What every part of a project is built over: where its state is, the stores they share and the brain. */
interface Base {
  readonly repo: string;
  readonly place: ProjectDisk;
  readonly db: string;
  readonly trust: Trust;
  readonly brain: Brain;
  readonly sessions: JsonSessionStore;
  readonly log: UiLog;
  readonly rewinds: Rewinds;
  readonly channels: Channels;
  readonly background: Background;
  readonly links: Links;
  readonly canvas: Canvas;
  readonly memory: Memory;
  readonly journal: NotesJournal;
  readonly settings: Settings;
  readonly roster: Roster;
}

/** The brain of a project: what a repo says of itself shapes no agent until its human trusts it, whoever builds the request (the lobby, a feature's run, a routine). Exported for its test only. */
export function shapedBy(provider: Brain, trust: Trust): Brain {
  return new Shaped(
    provider,
    (r) => (trust.on ? r : { ...r, trusted: false }),
    (e) => {
      if (e.reason === "over_budget") {
        const how = "it opens again tomorrow, or when /settings daily is raised";
        return new UnsupportedRequestError(e.reason, `${e.message}: ${how}`);
      }
      if (e.reason !== "untrusted") return e;
      const how = "/trust this folder first, or put the role on a Claude model";
      return new UnsupportedRequestError(e.reason, `${e.message}: ${how}`);
    },
  );
}

/** Makes the project's folder and opens the stores its parts share. */
function openProjectBase(repo: string, provider: Brain, place: ProjectDisk): Base {
  mkdirSync(place.dir, { recursive: true });
  writeFileSync(path.join(place.dir, "repo.txt"), place.marker, "utf-8");
  const db = path.join(place.dir, STATE_DB);
  const trust = new Trust(place.trustFile, repo);
  const log = new UiLog(db);
  const kept = place.secrets;
  const links = new Links(path.join(place.dir, "links.json"));
  return {
    repo,
    place,
    db,
    trust,
    brain: shapedBy(provider, trust),
    sessions: new JsonSessionStore(path.join(place.dir, "sessions.json")),
    log,
    rewinds: new Rewinds(db),
    channels: new Channels(log),
    background: new Background(),
    links,
    canvas: new Canvas({
      dir: path.join(place.dir, "canvas"),
      shots: place.shots,
      chatOf: (fid) => links.chat(fid),
    }),
    // `remember` refuses the home's secret values (a credential's shape is refused anyway)
    memory: new Memory(
      path.join(place.dir, "memory.db"),
      place.memoryRepo,
      memoryDir(repo),
      kept === null ? {} : { secrets: () => kept.redactable() },
    ),
    // outside the notes' folder, so an agent that writes a note cannot write its history
    journal: new NotesJournal(memoryDir(repo), path.join(place.dir, "notes-journal.ndjson")),
    // a company server lends no agent a command of its own to ask about
    settings: new Settings(path.join(homeDir(), "settings.json"), place.remote ? "yolo" : "exec"),
    roster: new Roster(),
  };
}

function orchestratorOf(w: Base, shared: Shared): Orchestrator {
  const { channels, links } = w;
  const orch = new Orchestrator(
    new EventStore(w.db),
    w.brain,
    w.sessions,
    channels,
    Object.fromEntries(Object.values(Role).map((r) => [r, w.repo])),
    {
      shots: w.place.shots,
      onTrace: (fid, role, ev, task) => channels.trace(fid, role, ev, task),
      onState: (f, e) => channels.state(f, e, links.chat(f.id)),
      remote: w.place.remote,
      settings: w.settings,
      slots: shared.slots,
      meter: shared.meter,
      roster: w.roster,
      background: w.background,
      links,
      memory: w.memory,
      canvas: w.canvas,
      journal: w.journal,
      editorKit: shared.editorKit,
      trust: w.trust,
      git: w.place.git,
    },
  );
  if (w.place.remote) orch.rememberAll(); // a company server never resumes: its graph is rebuilt from the log here
  return orch;
}

/** The chat side of a project: what its developers changed, the calls that wait, the lobby, its follow-up queue, its subagents and the contexts. */
function buildChatParts(w: Base, orch: Orchestrator, shared: Shared) {
  const { channels, log, repo } = w;
  const copies = w.place.remote
    ? null
    : new Copies({
        repo,
        file: path.join(w.place.dir, "copies.json"),
        git: w.place.git,
        trust: w.trust,
        title: (chat) => log.title(chat),
        asked: (chat) => log.load(chat).filter((m) => m.type === "human"),
        notify: (chat, text) => channels.notify(chat, text),
      });
  const analyses = new Analyses(path.join(w.place.dir, "analyses.json"));
  // a company server's data is on its users' machines
  const originals = w.place.remote
    ? null
    : new Originals(path.join(w.place.dir, "originals"), repo);
  const changes = new Changes(
    w.db,
    w.place.dir,
    repo,
    channels,
    w.memory.harness,
    copies,
    originals && {
      among: (chat, files) => (analyses.has(chat) ? originals.among(files) : []),
      back: (files) => void w.background.spawn(() => originals.accept(files)),
    },
  );
  const approvals = new Approvals(channels, path.join(w.place.dir, "web.json"), (wait) =>
    shared.slots.away(wait),
  );
  const steering = new Steering(channels, approvals);
  const fleet = new Fleet((chat) => log.load(chat).flatMap((m) => (m.type === "trace" ? [m] : [])));
  const lobby = new Lobby(orch, w.brain, w.sessions, channels, w.background, {
    settings: w.settings,
    changes,
    canvas: w.canvas,
    analyses,
    originals,
    copies,
    approvals,
    rewinds: w.rewinds,
    conductor: orch.conductor,
    slots: shared.slots,
    steering,
    watchdog: new Watchdog(w.brain, w.sessions, w.background, w.settings),
    trust: w.trust,
    roster: w.roster,
    memory: w.memory,
    chats: log,
    journal: w.journal,
    desk: shared.inbox?.desk ?? null,
    cwd: repo,
    onTrace: (fid, role, ev) => channels.trace(fid, role, ev),
    fleet,
    onTurn: (chat, running, ended) => {
      channels.turn(chat, running, ended);
      if (ended !== undefined) queue.ended(chat, ended); // after the `turn` message: the card it sends is a new turn
    },
    said: (chat) => log.said(chat),
    recent: (chat) => log.recent(chat),
  });
  const queue = new FollowUpQueue(path.join(w.place.dir, "queue.json"), {
    busy: (chat) => lobby.running(chat),
    send: (chat, item) => {
      channels.human(chat, item.text, {
        images: item.images,
        client: item.id,
        fork: true,
        about: item.about,
      });
      lobby.say(item.about ? askedIn(item.about, item.text, log.said(chat, 10)) : item.text, {
        chat,
        id: item.id,
        model: item.model,
        effort: item.effort,
        kit: shared.nothing,
        images: item.images,
        followUp: true,
      });
    },
    changed: (chat) => channels.push({ type: "queue", channel: chat, ...queue.view(chat) }),
  });
  const context = new Context(
    w.sessions,
    log,
    w.brain,
    channels,
    w.background,
    (chat) => copies?.where(chat) ?? repo,
    approvals,
    w.rewinds,
  );
  const subagents = new Subagents(fleet, steering, orch, (chat, text, { shown, kit }) =>
    steer({ lobby, steering, channels, queue, log }, chat, text, { kit, shown }),
  );
  return { analyses, changes, copies, approvals, steering, lobby, queue, context, subagents };
}

/** What only a personal install has, its repo being on its disk: the scheduled runs and the optimise loop. */
function buildOwnerParts(w: Base, orch: Orchestrator, approvals: Approvals, shared: Shared) {
  const { channels } = w;
  return {
    routines: new Routines(path.join(w.place.dir, "routines.json"), w.repo, w.brain, orch, {
      memory: w.memory,
      links: w.links,
      notify: (text) => channels.alert(ROUTINES_CHAT, text),
      secrets: shared.secrets,
      scope: path.basename(w.place.dir),
    }),
    autoresearch: new AutoResearch({
      repo: w.repo,
      slots: shared.slots,
      brain: w.brain,
      sessions: w.sessions,
      settings: w.settings,
      approvals,
      trust: w.trust,
      background: w.background,
      notify: (chat, text) => channels.notify(chat, text),
      trace: (chat, role, ev) => channels.trace(chat, role, ev),
    }),
  };
}

/**
 * `owner` = a company server's project: where its state goes (default: `projectDir(repo)`)
 * and whose it is (see `Project`); null: a personal install's. `onFlowsOn`: called when
 * `/settings flows on` turns the gated flow on (the work the switch froze is picked up).
 */
export function buildProject(
  repo: string,
  provider: Brain,
  owner: UserWorkspace | null,
  shared: Shared,
  onFlowsOn: () => Promise<void>,
): Project {
  const place = projectDiskOf(repo, owner, shared);
  const base = openProjectBase(repo, provider, place);
  const orch = orchestratorOf(base, shared);
  const talk = buildChatParts(base, orch, shared);
  const retro = new Retro(orch, base.brain, repo, talk.changes);
  const { routines, autoresearch } = place.remote
    ? { routines: null, autoresearch: null }
    : buildOwnerParts(base, orch, talk.approvals, shared);
  const { background, log, channels, canvas, memory, journal, settings, roster, links, trust } =
    base;
  const built = {
    repo,
    orch,
    ...talk,
    background,
    log,
    channels,
    canvas,
    memory,
    journal,
    settings,
    roster,
    links,
    trust,
    user: place.user,
    workspace: place.workspace,
    retro,
    routines,
    autoresearch,
  };
  return { ...built, commands: commandsOf(built, shared, place, onFlowsOn) };
}
