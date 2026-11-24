/** One repository the agents work in: its event log, sessions, lobby, and the channel its UI listens on. */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { abortable, type Handle, isAbort, Queue } from "../aio.ts";
import { Approvals } from "../approvals.ts";
import type { ClaudeAuth } from "../auth.ts";
import { Background } from "../background.ts";
import type { Brain } from "../brain.ts";
import { Changes } from "../changes.ts";
import type { JobUpdate } from "../checks.ts";
import { type Json, resolveReal, unixNow } from "../compat.ts";
import { Context } from "../context.ts";
import { Role, type Toolkit, type TraceEvent } from "../domain.ts";
import { gateKey } from "../flow.ts";
import { home, memoryDir, projectDir } from "../home.ts";
import type { Inbox } from "../inbox.ts";
import { Lobby, type SayOptions } from "../lobby.ts";
import { Graph } from "../memory.ts";
import { HumanChannel, type SlipKind } from "../orchestrator/ports.ts";
import { Orchestrator } from "../orchestrator/service.ts";
import {
  type Event,
  EventKind,
  type Feature,
  type Gate,
  payloadOf,
} from "../orchestrator/state.ts";
import { EventStore, Links } from "../orchestrator/store.ts";
import { FollowUpQueue } from "../queue.ts";
import { Retro } from "../retro.ts";
import { Roster } from "../roster.ts";
import { ROUTINES_CHAT, Routines } from "../routines.ts";
import { JsonSessionStore } from "../sessions.ts";
import { Settings } from "../settings.ts";
import { UiLog } from "../uilog.ts";
import type { ChannelMsg, JobMsg } from "../wire.ts";
import type { ChatBridge } from "./chat_bridge.ts";
import { appCommands } from "./commands/apps.ts";
import { authCommands } from "./commands/auth.ts";
import { featureCommands } from "./commands/features.ts";
import { inboxCommands, routineCommands } from "./commands/inbox.ts";
import { Commands } from "./commands/index.ts";
import { memoryCommands } from "./commands/memory.ts";
import { type Develop, retroCommands } from "./commands/retro.ts";
import { contextCommands, type Steer } from "./commands/session.ts";
import { setupCommands } from "./commands/setup.ts";
import { LIVE } from "./lines.ts";

/** How long a job that ended stays in the list of jobs. */
const JOB_KEPT_S = 60;

/**
 * A project's channel to its humans, and the only one: what the orchestrator, the lobby and the
 * contexts say goes to every subscriber (the stream of the web UI and the terminal chat, the chat
 * apps, the editor endpoint), and everything but the live messages is also kept in the UI log
 * (with its row id) so a UI can reload. A new surface subscribes; it is not a second channel.
 * No consumer reads a message's text for meaning: what happened is in fields.
 */
export class ProjectHumanChannel extends HumanChannel {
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
    if (this.log && keep && !live) msg.id = this.log.append(msg.feature_id, msg);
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
  note(feature_id: string, text: string): void {
    this.push({ type: "notify", feature_id, text, at: unixNow() });
  }

  /**
   * What a human typed in `chat`, as the log keeps it (`at`: when, default now). `told`: the
   * chat's developer was at work and reads it at its next step instead of a new turn. `images`:
   * how many it carried (kept only above 0). `client`: the id its sender gave it, if any.
   */
  human(chat: string, text: string, told: boolean, at = unixNow(), images = 0, client = ""): void {
    this.push({
      type: "human",
      feature_id: chat,
      text,
      at,
      ...(told ? { told: true } : {}),
      ...(images > 0 ? { images } : {}),
      ...(client !== "" ? { client } : {}),
    });
  }

  /**
   * What a UI needs to know happened to a feature, as fields: its state and the chat it
   * answers to (`chat`), and a human's answer to a gate.
   */
  state(f: Feature, e: Event, chat: string | null): void {
    this.push({
      type: "state",
      feature_id: f.id,
      state: String(f.state),
      cost_usd: f.cost_usd,
      chat,
    });
    if (e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) {
      const answered = payloadOf(e, e.kind);
      const task_id = answered.task_id ?? null;
      this.push({
        type: "decision",
        key: gateKey(answered.gate, task_id),
        feature_id: f.id,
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
      feature_id,
      gate: String(gate),
      text,
      task_id,
      data,
    });
  }

  /** A change or a tool call waits in `chat` (the editor's picker, a card, a slip in a chat app). */
  override slip(chat: string, kind: SlipKind, key: string, text: string, data: Json | null): void {
    // The log keeps one copy of a slip's content: the same slip put up again (a turn that left
    // the change as it was, a restart) reaches the live surfaces, which replace it by `key`, but
    // is not logged twice. ponytail: `lastAsk` scans the chat's log; index asks if logs get big.
    const last = kind === "tool" ? null : (this.log?.lastAsk(chat, key) ?? null);
    const again =
      last !== null &&
      last.text === text &&
      JSON.stringify(last.data ?? null) === JSON.stringify(data);
    this.push(
      { type: "ask", kind, key, feature_id: chat, gate: kind, text, task_id: null, data },
      !again,
    );
  }

  /** The slip `key` of `chat` is over; null: it went away unanswered. */
  override settle(chat: string, key: string, approved: boolean | null): void {
    this.push({
      type: "decision",
      key,
      feature_id: chat,
      gate: key.slice(0, key.indexOf(":")),
      task_id: null,
      approved: approved === true,
      ...(approved === null ? { withdrawn: true as const } : {}),
    });
  }

  override async notify(feature_id: string, text: string): Promise<void> {
    this.push({ type: "notify", feature_id, text });
  }

  trace(feature_id: string, role: string, event: TraceEvent): void {
    this.push({ type: "trace", feature_id, role, ...event, at: unixNow() });
  }

  /** A chat's turn started or ended; live, so no log keeps it. */
  turn(chat: string, running: boolean, ended?: "done" | "stopped" | "failed"): void {
    this.push({
      type: "turn",
      feature_id: chat,
      running,
      ...(ended === undefined ? {} : { ended }),
    });
  }

  /** The chat's developer read the message `id` it was told; live, so no log keeps it. */
  override delivered(chat: string, id: string): void {
    this.push({ type: "delivered", feature_id: chat, client: id });
  }

  /** A job's latest word, to every subscriber and the list of `jobs`; live, so no log keeps it. */
  override job(feature_id: string, job: JobUpdate): void {
    const msg: JobMsg = { type: "job", feature_id, ...job };
    this.jobs(); // forgets the old ones
    this.latest.set(`${feature_id}/${job.job}`, msg);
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
 * One repository the agents work in, with its own event log, sessions and lobby.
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
  readonly channel: ProjectHumanChannel;
  readonly user: string;
  readonly workspace: string;
  readonly retro: Retro;
  readonly routines: Routines | null;
  /** The follow-ups waiting for each chat's turn to end. */
  readonly queue: FollowUpQueue;
  /** What the project's agents remember; null: nothing. */
  readonly memory: Graph | null;
  /** The model each role runs on (`/settings`). */
  readonly settings: Settings;
  /** The custom agents of the roster folder. */
  readonly roster: Roster;
  /** Which chat each feature answers to. */
  readonly links: Links;
  /** The slash commands of this project, built once; each call says where it was typed. */
  readonly commands: Commands;
}

/** A company server's project: where its log and sessions go, whose it is, and the workspace as that user's editor names it. */
export interface State {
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
  /** the chat apps by name (none on a company server) */
  readonly apps: ReadonlyMap<string, ChatBridge<string | number>>;
  /** chat -> the tools its editor lends, or null */
  readonly editorKit: (chat: string) => Toolkit | null;
  /** What agents get when no editor lends tools. */
  readonly nothing: Toolkit | null;
}

/**
 * The human's words for the chat's developer, as the log keeps them: told to the running turn
 * (it reads them at its next step, and the channel says `delivered` with `id` then), else a
 * turn of their own (`opts` as `Lobby.say` takes them). Returns that turn's handle, or null
 * when they were told to the running one.
 */
export function steer(
  p: Pick<Project, "lobby" | "channel">,
  chat: string,
  text: string,
  opts: SayOptions & { id?: string } = {},
): Handle<void> | null {
  const { id = randomUUID(), ...say } = opts;
  const images = opts.images ?? [];
  const told = p.lobby.tell(chat, text, { id, images });
  p.channel.human(chat, text, told, undefined, images.length, id);
  return told ? null : p.lobby.say(text, { ...say, chat });
}

/**
 * The slash commands of a built project: each area gets only what it touches. `remote`: a
 * company server's project, whose memory is on the server's disk, not a repo here.
 */
function commandsOf(
  p: Omit<Project, "commands">,
  shared: Shared,
  remote: boolean,
  flowsOn: () => Promise<void>,
): Commands {
  const apps = [...shared.apps.keys()];
  const reset = (fid: string): void => p.channel.push({ type: "reset", feature_id: fid });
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
  const steering: Steer = async (chat, text, kit, signal) => {
    const turn = steer(p, chat, text, { kit });
    if (turn !== null) await watch(turn, signal);
  };
  return new Commands(
    [
      authCommands(shared.auth),
      setupCommands(p.settings, p.roster, flowsOn),
      contextCommands(p.context, reset, steering),
      featureCommands(p, p.context, reset),
      inboxCommands(shared.inbox, apps),
      routineCommands(p.routines),
      retroCommands(p.orch, p.retro, p.changes, p.memory, develop),
      memoryCommands(p.log, p.memory, remote ? null : p.repo, apps),
      appCommands(shared.apps),
    ],
    (chat, text) => p.channel.notify(chat, text),
    shared.apps,
  );
}
/**
 * `state` = a company server's project: where its log and sessions go (default:
 * `projectDir(repo)`) and whose it is (see `Project`).
 */
export function buildProject(
  repo: string,
  brain: Brain,
  state: State | null,
  shared: Shared,
  flowsOn: () => Promise<void>,
): Project {
  const project = state?.dir ?? projectDir(repo);
  mkdirSync(project, { recursive: true });
  const marker = state ? state.workspace : resolveReal(repo);
  writeFileSync(path.join(project, "repo.txt"), marker, "utf-8");
  const sessions = new JsonSessionStore(path.join(project, "sessions.json"));
  const log = new UiLog(path.join(project, "events.db"));
  const channel = new ProjectHumanChannel(log);
  const background = new Background();
  const links = new Links(path.join(project, "links.json"));
  const memory = new Graph(path.join(project, "memory.db"), state ? null : repo, memoryDir(repo));
  const settings = new Settings(path.join(home(), "settings.json"));
  const roster = new Roster();
  const orch = new Orchestrator(
    new EventStore(path.join(project, "events.db")),
    brain,
    sessions,
    channel,
    Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
    {
      shots: state ? null : path.join(project, "shots"),
      onTrace: (fid, role, ev) => channel.trace(fid, role, ev),
      onState: (f, e) => channel.state(f, e, links.chat(f.id)),
      pinned: state !== null, // a company server's project
      settings,
      roster,
      background,
      links,
      memory,
      editorKit: shared.editorKit,
    },
  );
  if (state) orch.rememberAll(); // a company server never resumes: its graph is rebuilt from the log here
  const changes = new Changes(path.join(project, "events.db"), project, repo, channel);
  const approvals = new Approvals(channel);
  const lobby = new Lobby(orch, brain, sessions, channel, background, {
    settings,
    changes,
    approvals,
    roster,
    memory,
    desk: shared.inbox?.desk ?? null,
    cwd: repo,
    onTrace: (fid, role, ev) => channel.trace(fid, role, ev),
    onTurn: (chat, running, ended) => {
      channel.turn(chat, running, ended);
      if (ended !== undefined) queue.ended(chat, ended); // after the `turn` message: the card it sends is a new turn
    },
    said: (chat) => log.said(chat),
  });
  const queue = new FollowUpQueue(path.join(project, "queue.json"), {
    busy: (chat) => lobby.running(chat),
    send: (chat, item) => {
      channel.human(chat, item.text, false, undefined, item.images.length, item.id);
      lobby.say(item.text, {
        chat,
        model: item.model,
        effort: item.effort,
        kit: shared.nothing,
        images: item.images,
        follow: true,
      });
    },
    changed: (chat) => channel.push({ type: "queue", feature_id: chat, ...queue.view(chat) }),
  });
  const context = new Context(sessions, log, brain, channel, background, repo, approvals);
  const routines = state
    ? null
    : new Routines(path.join(project, "routines.json"), repo, brain, orch, {
        memory,
        links,
        notify: (text) => channel.note(ROUTINES_CHAT, text),
      });
  const retro = new Retro(orch, brain, repo, changes);
  const built = {
    repo,
    orch,
    background,
    lobby,
    context,
    log,
    channel,
    user: state?.user ?? "",
    workspace: state?.workspace ?? "",
    retro,
    changes,
    routines,
    queue,
    memory,
    settings,
    roster,
    links,
  };
  return { ...built, commands: commandsOf(built, shared, state !== null, flowsOn) };
}
