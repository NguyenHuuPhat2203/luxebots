/** One repository the agents work in: its event log, sessions, lobby, and the channels its UIs listen on. */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Roster } from "../agents/roster.ts";
import type { ClaudeAuth } from "../brains/auth.ts";
import { type Brain, Shaped } from "../brains/brain.ts";
import { JsonSessionStore } from "../brains/sessions.ts";
import { Approvals } from "../chat/approvals.ts";
import { AutoResearch } from "../chat/autoresearch.ts";
import { Changes } from "../chat/changes.ts";
import { Context } from "../chat/context.ts";
import { Lobby, type SayOptions, type Seat } from "../chat/lobby.ts";
import { FollowUpQueue } from "../chat/queue.ts";
import { Rewinds } from "../chat/rewind.ts";
import { Role, type Toolkit, type TraceEvent } from "../core/domain.ts";
import { gateKey } from "../core/flow.ts";
import type { GitConfig } from "../core/git_config.ts";
import { home, memoryDir, projectDir } from "../core/home.ts";
import type { McpConfig } from "../core/mcp.ts";
import type { Secrets } from "../core/secrets.ts";
import { Settings } from "../core/settings.ts";
import { UiLog } from "../core/uilog.ts";
import type { ChannelMsg, ForkBody, JobMsg, WatchSeverity } from "../core/wire.ts";
import type { Inbox } from "../mail/inbox.ts";
import { Memory } from "../memory/index.ts";
import { type ChatSlipKind, Humans, watchdogLine } from "../orchestrator/ports.ts";
import { Orchestrator } from "../orchestrator/service.ts";
import {
  type Event,
  EventKind,
  type Feature,
  type Gate,
  payloadOf,
} from "../orchestrator/state.ts";
import { EventStore, Links } from "../orchestrator/store.ts";
import type { JobUpdate } from "../repo/checks.ts";
import { Trust } from "../repo/trust.ts";
import { Retro } from "../reports/retro.ts";
import { ROUTINES_CHAT, Routines } from "../reports/routines.ts";
import { abortable, type Handle, isAbort, Queue } from "../std/aio.ts";
import { Background } from "../std/background.ts";
import { type Json, resolveReal, unixNow } from "../std/compat.ts";
import type { ChatBridge } from "./chat_apps/chat_bridge.ts";
import { appCommands } from "./commands/apps.ts";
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
import { LIVE } from "./lines.ts";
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
  private readonly subs = new Set<Queue<ChannelMsg>>();
  /** feature/job -> its latest message: running, or ended within `JOB_KEPT_S` */
  private readonly latest = new Map<string, JobMsg>();
  constructor(log: UiLog | null = null) {
    super();
    this.log = log;
  }

  /** `keep`: also write it to the UI log (unless it is a live message by nature). */
  push(msg: ChannelMsg, keep = true): void {
    const live =
      LIVE.includes(msg.type) ||
      (msg.type === "trace" && msg.kind === "delta") ||
      (msg.type === "ask" && msg.kind === "tool"); // a tool call waits only in this run
    if (this.log && keep && !live) msg.id = this.log.append(msg.channel, msg);
    for (const q of this.subs) q.put(msg);
  }

  subscribe(): Queue<ChannelMsg> {
    const q = new Queue<ChannelMsg>();
    this.subs.add(q);
    return q;
  }

  unsubscribe(q: Queue<ChannelMsg>): void {
    this.subs.delete(q);
  }

  /** A note that the web UI's bell lists too: `at` marks a message as a notification. */
  alert(channel: string, text: string): void {
    this.push({ type: "notify", channel, text, at: unixNow() });
  }

  /** The watchdog's note on a running turn: a line of the chat, dated, so the bell can list a `blocker`. */
  override watchdog(chat: string, severity: WatchSeverity, note: string): void {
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
   * and reads it at its next step instead of a new turn. `at`: when (default now). `images`: how
   * many it carried (kept only above 0). `client`: the id its sender gave it, if any. `seat`:
   * who typed it when it was not the owner. `fork`: its turn keeps the point a new chat can be
   * forked from (it needs `client`).
   */
  human(
    chat: string,
    text: string,
    opts: {
      told?: boolean;
      at?: number;
      images?: number;
      client?: string;
      seat?: Seat;
      fork?: boolean;
    } = {},
  ): void {
    const { told = false, at = unixNow(), images = 0, client = "", seat, fork = false } = opts;
    this.push({
      type: "human",
      channel: chat,
      text,
      at,
      ...(told ? { told: true } : {}),
      ...(images > 0 ? { images } : {}),
      ...(client !== "" ? { client } : {}),
      ...(seat ? { seat } : {}),
      ...(fork && client !== "" ? { fork: true as const } : {}),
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
      cost_usd: f.cost_usd,
      chat,
    });
    if (e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) {
      const answered = payloadOf(e, e.kind);
      const task_id = answered.task_id ?? null;
      this.push({
        type: "decision",
        kind: "gate",
        key: gateKey(answered.gate, task_id),
        channel: f.id,
        gate: answered.gate,
        task_id,
        approved: e.kind === EventKind.APPROVED,
      });
    }
  }

  override async ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    data: Json | null = null,
  ): Promise<void> {
    const key = gateKey(String(gate), task_id);
    this.push({
      type: "ask",
      kind: "gate",
      key,
      channel: feature_id,
      gate: String(gate),
      text,
      task_id,
      data,
    });
  }

  /** A change or a tool call waits in `chat` (the editor's picker, a card, a slip in a chat app). */
  override slip(
    chat: string,
    kind: ChatSlipKind,
    key: string,
    text: string,
    data: Json | null,
  ): void {
    // The log keeps one copy of a slip's content: the same slip put up again (a turn that left
    // the change as it was, a restart) reaches the live surfaces, which replace it by `key`, but
    // is not logged twice. ponytail: `lastAsk` scans the chat's log; index asks if logs get big.
    const last = kind === "tool" ? null : (this.log?.lastSlip(chat, key) ?? null);
    const again =
      last !== null &&
      last.text === text &&
      JSON.stringify(last.data ?? null) === JSON.stringify(data);
    this.push(
      { type: "ask", kind, key, channel: chat, gate: null, text, task_id: null, data },
      !again,
    );
  }

  /** The slip `key` of `chat` (a change or a tool call) is over; null: it went away unanswered. */
  override settle(chat: string, key: string, approved: boolean | null): void {
    this.push({
      type: "decision",
      kind: key.startsWith("tool:") ? "tool" : "change",
      key,
      channel: chat,
      gate: null,
      task_id: null,
      approved: approved === true,
      ...(approved === null ? { withdrawn: true as const } : {}),
    });
  }

  override async notify(channel: string, text: string): Promise<void> {
    this.push({ type: "notify", channel, text });
  }

  override async aside(chat: string, text: string): Promise<void> {
    this.push({ type: "notify", channel: chat, text, aside: true });
  }

  trace(channel: string, role: string, event: TraceEvent, task?: string | null): void {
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
  override delivered(chat: string, id: string): void {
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
  readonly context: Context;
  readonly log: UiLog;
  /** What the chats' developers left in the repo, to be decided (`/stats` and `/retro` read them). */
  readonly changes: Changes;
  readonly channels: Channels;
  readonly user: string;
  readonly workspace: string;
  readonly retro: Retro;
  readonly routines: Routines | null;
  /** The follow-ups waiting for each chat's turn to end. */
  readonly queue: FollowUpQueue;
  /** What the project's agents remember. */
  readonly memory: Memory;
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
}

/** What `steer` did with the words: the running turn took them, or they started `turn`. */
export type Steered = { told: true } | { told: false; turn: Handle<void> };

/**
 * The human's words for the chat's developer, as the log keeps them: told to the running turn
 * (it reads them at its next step, and the channels say `delivered` with `id` then), else a
 * turn of their own (`opts` as `Lobby.say` takes them), which sets a paused follow-up queue
 * going again. `shown`: what the log keeps when the model reads more than the human typed (a
 * word for one subagent, wrapped in what the developer needs to pass it on).
 */
export function steer(
  p: Pick<Project, "lobby" | "channels" | "queue">,
  chat: string,
  text: string,
  opts: SayOptions & { shown?: string } = {},
): Steered {
  const { id = randomUUID(), shown = text, ...say } = opts;
  const images = opts.images ?? [];
  const told = p.lobby.tell(chat, text, { id, images });
  // the owner's own turn keeps a point to fork from; a steer is read inside a turn that began before it
  const fork = !told && opts.seat === undefined;
  p.channels.human(chat, shown, { told, images: images.length, client: id, seat: opts.seat, fork });
  if (told) return { told };
  const turn = p.lobby.say(text, { ...say, chat, id });
  p.queue.resume(chat);
  return { told, turn };
}

/** What the first line of a fork says when the chat it came from has a change open. */
const HELD =
  "this chat continues the conversation, not the work tree: the change open in the chat it was forked from stays there";

/**
 * A new chat forked from `chat` at its message at log row `row` (`Context.fork`; a `ForkRefused` says why
 * it cannot be): when the chat has a change open, the new one says once that the change stays where it is.
 */
export async function fork(
  p: Pick<Project, "context" | "changes" | "channels">,
  chat: string,
  row: number,
): Promise<ForkBody> {
  const forked = p.context.fork(chat, row);
  if (p.changes.files(chat).length > 0) await p.channels.notify(forked.channel, HELD);
  return forked;
}

/**
 * The slash commands of a built project: each area gets only what it touches. `remote`: a
 * company server's project, whose memory is on the server's disk, not a repo here.
 */
function commandsOf(
  p: Omit<Project, "commands">,
  shared: Shared,
  remote: boolean,
  onFlowsOn: () => Promise<void>,
): Commands {
  const apps = [...shared.apps.keys()];
  const reset = (fid: string): void => p.channels.push({ type: "reset", channel: fid });
  /** With a `signal` the call waits for `turn` (the editor's response stays open for it) and stops it with the signal; without, the turn runs on after the command returns. */
  const watch = async (turn: Handle<void>, signal?: AbortSignal): Promise<void> => {
    if (signal === undefined) return;
    try {
      await abortable(turn.promise, signal);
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
      authCommands(shared.auth, remote ? null : shared.secrets),
      secretCommands(remote ? null : shared.secrets),
      setupCommands(p.settings, p.roster, onFlowsOn, p.trust),
      contextCommands(p.context, reset, steering),
      subagentCommands(p.subagents, watch),
      exportCommands(),
      featureCommands(p, p.context, reset),
      forkCommands(p.log, (chat, row) => fork(p, chat, row), aside),
      inboxCommands(shared.inbox, apps),
      gitCommands(remote ? null : shared.git, p.orch),
      mcpCommands(remote ? null : shared.mcp, p.roster),
      routineCommands(p.routines),
      retroCommands(p.orch, p.retro, p.changes, p.memory, develop),
      autoresearchCommands(p.autoresearch),
      memoryCommands(p.log, p.memory, remote ? null : p.repo, apps),
      appCommands(shared.apps),
    ],
    (chat, text) => p.channels.notify(chat, text),
    shared.apps,
  );
}
/**
 * The one SQLite file of a project. Four stores keep their own tables in it and none reads
 * another's: the orchestrator's feature events (`EventStore`: `events`), what humans saw
 * (`UiLog`: `log`), the chats' changes (`Changes`) and where the chats' developers stood before
 * each message (`Rewinds`). It keeps its first name, from when it
 * held the events alone: `Projects.current` reads its date, and an older build opens it.
 */
const STATE_DB = "events.db";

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
  const remote = owner !== null;
  const project = owner?.dir ?? projectDir(repo);
  const db = path.join(project, STATE_DB);
  mkdirSync(project, { recursive: true });
  const marker = owner ? owner.workspace : resolveReal(repo);
  writeFileSync(path.join(project, "repo.txt"), marker, "utf-8");
  // A company server keeps no repo on its disk: nothing there to trust or not.
  const trust = new Trust(remote ? null : path.join(project, "trust.json"), repo);
  // What a repo says of itself shapes no agent of the project until its human trusts it,
  // whoever builds the request: the lobby, a feature's run, a routine.
  const brain = new Shaped(provider, (r) => (trust.on ? r : { ...r, trusted: false }));
  const sessions = new JsonSessionStore(path.join(project, "sessions.json"));
  const log = new UiLog(db);
  const rewinds = new Rewinds(db);
  const channels = new Channels(log);
  const background = new Background();
  const links = new Links(path.join(project, "links.json"));
  const memory = new Memory(path.join(project, "memory.db"), remote ? null : repo, memoryDir(repo));
  const settings = new Settings(path.join(home(), "settings.json"));
  const roster = new Roster();
  const orch = new Orchestrator(
    new EventStore(db),
    brain,
    sessions,
    channels,
    Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
    {
      shots: remote ? null : path.join(project, "shots"),
      onTrace: (fid, role, ev, task) => channels.trace(fid, role, ev, task),
      onState: (f, e) => channels.state(f, e, links.chat(f.id)),
      remote,
      settings,
      roster,
      background,
      links,
      memory,
      editorKit: shared.editorKit,
      trust,
      git: remote ? null : shared.git,
    },
  );
  if (remote) orch.rememberAll(); // a company server never resumes: its graph is rebuilt from the log here
  const changes = new Changes(db, project, repo, channels);
  const approvals = new Approvals(channels, path.join(project, "web.json"));
  const lobby = new Lobby(orch, brain, sessions, channels, background, {
    settings,
    changes,
    approvals,
    rewinds,
    trust,
    roster,
    memory,
    desk: shared.inbox?.desk ?? null,
    cwd: repo,
    onTrace: (fid, role, ev) => channels.trace(fid, role, ev),
    tasks: (chat) => log.load(chat).flatMap((m) => (m.type === "trace" ? [m] : [])),
    onTurn: (chat, running, ended) => {
      channels.turn(chat, running, ended);
      if (ended !== undefined) queue.ended(chat, ended); // after the `turn` message: the card it sends is a new turn
    },
    said: (chat) => log.said(chat),
    recent: (chat) => log.recent(chat),
  });
  const queue = new FollowUpQueue(path.join(project, "queue.json"), {
    busy: (chat) => lobby.running(chat),
    send: (chat, item) => {
      channels.human(chat, item.text, {
        images: item.images.length,
        client: item.id,
        fork: true,
      });
      lobby.say(item.text, {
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
  const context = new Context(sessions, log, brain, channels, background, repo, approvals, rewinds);
  const routines = remote
    ? null
    : new Routines(path.join(project, "routines.json"), repo, brain, orch, {
        memory,
        links,
        notify: (text) => channels.alert(ROUTINES_CHAT, text),
        secrets: shared.secrets,
        scope: path.basename(project),
      });
  const retro = new Retro(orch, brain, repo, changes);
  const subagents = new Subagents(lobby, orch, (chat, text, { shown, kit }) =>
    steer({ lobby, channels, queue }, chat, text, { kit, shown }),
  );
  const autoresearch = remote
    ? null
    : new AutoResearch({
        repo,
        brain,
        sessions,
        settings,
        approvals,
        trust,
        background,
        notify: (chat, text) => channels.notify(chat, text),
        trace: (chat, role, ev) => channels.trace(chat, role, ev),
      });
  const built = {
    repo,
    orch,
    background,
    lobby,
    context,
    log,
    channels,
    user: owner?.user ?? "",
    workspace: owner?.workspace ?? "",
    retro,
    changes,
    routines,
    queue,
    memory,
    settings,
    roster,
    links,
    trust,
    subagents,
    autoresearch,
  };
  return { ...built, commands: commandsOf(built, shared, remote, onFlowsOn) };
}
