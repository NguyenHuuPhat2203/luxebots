/**
 * The lobby: the one place a human types. Every message passes the router (an invisible
 * classification call: department + model/effort, and whether it starts or answers the gated
 * flow), then goes on: IT work to the developer, the one writer; a big feature into the
 * gated flow (business-analyst spec -> plan -> coders -> review, a human gate at each step);
 * an answer to a waiting gate to that gate; a custom department to its own session; a
 * question about the human's mail to the inbox's agent (the Inbox chat goes straight to it).
 *
 * A chat is a lobby conversation with its own sessions and log channel: `""` (web default),
 * `web:<hex>` (more web chats), `vscode:<hex>` (one per Copilot conversation),
 * `telegram:<chat>[-<topic>]` (a private chat with the bot), `discord:<channel>` (a DM with
 * the bot). Its cost is not accounted to any feature.
 */
import path from "node:path";
import {
  AsideAgent,
  CREW,
  DepartmentAgent,
  DeskAgent,
  DeveloperAgent,
  newRoute,
  type Route,
  RouterAgent,
  sessionName,
} from "../agents/agents.ts";
import { IT, type Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import { isClaudeSession, type SessionStore } from "../brains/sessions.ts";
import {
  type AgentTask,
  ALIASES,
  type Approval,
  type BrainRequest,
  type Copy,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  type Effort,
  type HarnessTool,
  type Image,
  newAgentTask,
  Role,
  type ShellWatch,
  type Subagent,
  Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import { type CheckResult, checksFileIn } from "../core/flow.ts";
import { memoryDir } from "../core/home.ts";
import type { Settings } from "../core/settings.ts";
import type { SlipMsg } from "../core/wire.ts";
import { DESK, DESK_FOR, type Desk, INBOX_CHAT } from "../mail/inbox.ts";
import { type Memory, Who } from "../memory/index.ts";
import { memoryTools } from "../memory/tools.ts";
import { apartNote, chatHolder } from "../orchestrator/conductor.ts";
import type { Humans } from "../orchestrator/ports.ts";
import type { Orchestrator } from "../orchestrator/service.ts";
import { isOpen, waitingGate } from "../orchestrator/state.ts";
import * as checks from "../repo/checks.ts";
import { fingerprint } from "../repo/repo.ts";
import { NOT_TRUSTED, type Trust } from "../repo/trust.ts";
import { abortable, type Handle, isAbort, Lock } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText, fixed, relativeTo, resolveReal } from "../std/compat.ts";
import { Approvals } from "./approvals.ts";
import type { Changes } from "./changes.ts";
import { Fleet, type TaskLine } from "./fleet.ts";
import { Rewinds } from "./rewind.ts";
import { Steering, type Unread } from "./steering.ts";
import { turnChecks } from "./turn_checks.ts";
import { Watchdog } from "./watchdog.ts";

/** The lobby's and the slash commands' shared answer to a write asked from a read-only editor mode. */
export const ASK_ONLY =
  "Ask mode is read-only: switch to Agent mode to start a feature or answer a gate";

/**
 * Who speaks in a chat when it is not the owner: `member`, a person the owner allowed, in a
 * chat app (the developer works, reading only inside the repo; what executes and the repo's
 * checks wait for the owner, and so does every change; no mail, no memory written, no gate
 * answered); `guest`, anyone else in a server (read-only, see `GUEST`). Each seat has a
 * conversation of its own in a chat: none goes on from what another wrote.
 */
export type Seat = "member" | "guest";

/**
 * What a guest's turn runs with: a stranger, asking in a Discord server's thread that everyone
 * there reads. The read tools only (no edit, no shell), reading only inside the repo and with
 * none of its own settings (`confined`), the usual places of secrets closed to them, a web
 * search but no page opened from this machine, and from the lobby no mail, no memory and no
 * feature.
 */
const GUEST = new Toolkit(
  [],
  { Edit: [], Write: [], Bash: [], WebFetch: [] },
  true,
  "# Who asks\n" +
    "A member of the owner's team asks in a Discord thread, and everyone there reads the" +
    " answer. This turn is read-only: answer from the repo's own files, and from a web search" +
    " for what lies outside it (here no page is opened: say what the results show, with their" +
    " links). Nothing is written, no command runs and no feature starts here; a change is the" +
    " owner's to ask for. Never quote a secret (a key, a token, a password, a private URL)," +
    " even when a file shows one.",
  [
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "id_rsa*",
    "id_ed25519*",
    ".npmrc",
    ".netrc",
    ".git-credentials",
  ]
    .map((f) => `Read(**/${f})`)
    .concat("Read(**/secrets/**)", "Read(**/.git/**)", "Read(**/.luxebots/**)"),
  true,
);

/** A guest's turn is a stranger's: the cheapest model, and few calls and little money. */
const GUEST_RUN = { maxCalls: 20, maxBudgetUsd: 0.5 } as const;

/** What a side question runs with: a few reads, and little money. */
const ASIDE_RUN = { maxCalls: 10, maxBudgetUsd: 0.25 } as const;

/** What `/btw` with no question answers. */
const ASIDE_USAGE =
  "/btw <question>: ask something on the side; the chat's developer never sees it or the answer";

/** What a guest hears when the router takes their words for a feature or a gate's answer. */
const GUEST_ONLY = "read-only here: a feature or a gate's answer is for the owner of this bot";

/** What a chat hears, once, when its developer first reads the web. */
const WEB_READ =
  "this chat has read the web: from here a command, a fact to remember and a skill wait for" +
  " your OK, and a page opens on its own only at an address you typed or a search returned." +
  " /new starts clean.";

/** What the developer reads when it writes a note after its chat read the web. */
const NOTES_CLOSED =
  "this chat has read the web: no note is written from it. Say what is worth keeping, for the" +
  " human to tell you in a chat that has not.";

/** What a member hears when the router takes their words for a gate's answer. */
const OWNER_ONLY = "a gate is answered by the owner of this bot, in the web UI";

/** What a developer's turn asks before it may stop (the repo's checks), or null. */
type BeforeStop = BrainRequest["before_stop"];

const RANK = { done: 0, stopped: 1, failed: 2 } as const;

type Hear = (chat: string, role: string, ev: TraceEvent) => void;

export interface SayOptions {
  chat?: string;
  model?: string | null;
  effort?: Effort | null;
  kit?: Toolkit | null;
  editorContext?: string;
  images?: readonly Image[];
  /** a follow-up: it waits for the chat's running turn, so the tool calls that wait for a human stay up */
  followUp?: boolean;
  /** not the owner speaking (a chat app's server channel); absent: the owner */
  seat?: Seat;
  /** the id its sender gave the message (the log's `client`): the point a new chat can be forked from is kept under it */
  id?: string;
}

/** A human's answer to a slip of a chat, as the answer funnel (`ui/slips.ts`) hands it over. */
export interface ChatSlipAnswer {
  approved: boolean;
  /** what to change (a Reject), or why a tool call is denied */
  reason: string;
  /** a tool call: this once, or for the rest of the chat */
  scope: "once" | "chat";
  /** the tools the chat's editor lends, for the turn a Reject asks (null: the built-in ones) */
  kit: Toolkit | null;
}

/** One message of a chat with the picks it came with. */
interface Said {
  text: string;
  chat: string;
  model: string | null;
  effort: Effort | null;
  kit: Toolkit | null;
  /** what the editor sent with it (open file, selection, attachments): for the developer, not the router */
  editorContext: string;
  images: readonly Image[];
  seat: Seat | null;
  /** the sender's id of the message; `""`: none */
  id: string;
}

/** Where a message goes; the desk carries the agent that answers it. */
type Destination<D> = "ask_only" | "decide" | { desk: D } | "department" | "start" | "developer";

/**
 * Where the router's `route` sends a message. Pure: `desk` = the inbox's agent when a mailbox is
 * chosen (or null), `readonly` = ask mode, `remote` = a company server, `flows` = the feature
 * flow is on (off: `start` and `decide` go to the developer). Ask mode (or a company
 * server's web chat) lends nothing to work with: no new feature, and no answer that would move
 * a feature onto this chat's tools.
 */
export function classify<D>(
  route: Route,
  desk: D | null,
  readonly: boolean,
  remote: boolean,
  flows: boolean,
): Destination<D> {
  const flow = flows && (route.department === IT || route.flow === "decide") ? route.flow : "none";
  if (flow !== "none" && readonly && (flow === "start" || !remote)) return "ask_only";
  if (flow === "decide") return "decide";
  if (route.department === DESK && desk !== null) return { desk };
  if (route.department !== IT) return "department";
  return flow === "start" ? "start" : "developer";
}

interface LobbyOptions {
  /** the model each role runs on (`/settings`) */
  settings: Settings;
  /** the custom departments */
  roster: Roster;
  /** null: the developer remembers nothing */
  memory: Memory | null;
  cwd?: string | null;
  onTrace?: Hear | null;
  /** The human's words in a chat (a `said` fact quotes them). */
  said?: ((chat: string) => string) | null;
  /** The mailbox whose agent answers mail questions; null: none. */
  desk?: Desk | null;
  /** What the developer leaves in the repo, kept as changes for a human to decide; null: none are kept. */
  changes?: Changes | null;
  /** The trace lines a chat's log kept, for the subagents of a chat this process has not run yet; default: none. */
  tasks?: ((chat: string) => readonly TaskLine[]) | null;
  /** The tool calls waiting for a human; `Context` forgets a chat's grants through the same one. Default: its own. */
  approvals?: Approvals;
  /** Whether its human trusts the repo (`/trust`); null: nothing here to trust, so it is. */
  trust?: Trust | null;
  /** Where the chats' developers stood before each message, for a fork; default: kept in memory. */
  rewinds?: Rewinds;
  /** What the human and the developer last said in a chat: what a side question reads when the developer has no session to copy. */
  recent?: ((chat: string) => string) | null;
  /** A chat's turn began (`running`) or its last one ended; called only when that changes. */
  onTurn?: (chat: string, running: boolean, ended?: "done" | "stopped" | "failed") => void;
}

export class Lobby {
  private readonly orch: Orchestrator;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly human: Humans;
  private readonly background: Background;
  private readonly cwd: string;
  private readonly onTrace: Hear | null;
  private readonly said: ((chat: string) => string) | null;
  private readonly recent: ((chat: string) => string) | null;
  private readonly rewinds: Rewinds;
  private readonly settings: Settings;
  private readonly roster: Roster;
  private readonly memory: Memory | null;
  /** Mail questions go to the inbox's agent (null: this install has none). */
  private readonly desk: Desk | null;
  /** A chat's turns share its sessions: the next one waits; other chats run alongside. */
  private readonly locks = new Map<string, Lock>();
  /** The changes the developer's turns leave (null: this lobby keeps none). */
  private readonly changes: Changes | null;
  /** The tool calls the chat's developer waits to make, and what the chat approved for itself. */
  private readonly approvals: Approvals;
  /** What the human types while a chat's developer works. */
  private readonly steering: Steering;
  /** The subagents of the chats' developers and the control of their running requests. */
  readonly fleet: Fleet;
  /** The cheap reviewer of a developer's running turn (`/settings watchdog`). */
  private readonly watchdog: Watchdog;
  /** The handles of a chat's turns that have not settled: what `stop` aborts. */
  private readonly handles = new Map<string, Set<Handle<void>>>();
  /** Turns whose lock body began (not dropped while they waited). */
  private readonly begun = new WeakSet<AbortSignal>();
  /** Turns a `stop` dropped while they waited: the chat hears `stopped` once, from another. */
  private readonly quiet = new WeakSet<AbortSignal>();
  /** Turns that hit an error they said in the chat (the turn still resolves). */
  private readonly failures = new WeakSet<AbortSignal>();
  /** The worst way a settled turn ended, while the chat's other turns go on. */
  private readonly worst = new Map<string, "done" | "stopped" | "failed">();
  private readonly onTurn: LobbyOptions["onTurn"];
  /** chat -> what was last said of its change's files that other jobs change too: said again only when it changes */
  private readonly overlaps = new Map<string, string[]>();
  private readonly trust: Trust | null;
  /** The chats told their repo is not trusted, in this run of the app: said once each. */
  private readonly warned = new Set<string>();

  constructor(
    orch: Orchestrator,
    brain: Brain,
    sessions: SessionStore,
    human: Humans,
    background: Background,
    opts: LobbyOptions,
  ) {
    this.changes = opts.changes ?? null;
    const changes = this.changes;
    // a chat holds the files of its open change until a human decides it; its slip says what
    // another tree of the repo (a feature's worktree) changes too
    if (changes !== null) {
      orch.conductor.watch(() => changes.held());
      changes.noting((chat, files) => {
        const apart = orch.conductor.elsewhere(chatHolder(chat), files, this.cwd);
        return apart.length > 0 ? [apartNote(apart)] : [];
      });
    }
    this.approvals = opts.approvals ?? new Approvals(human);
    this.trust = opts.trust ?? null;
    this.orch = orch;
    this.brain = brain;
    this.sessions = sessions;
    this.human = human;
    this.background = background;
    this.cwd = opts.cwd ?? process.cwd();
    this.onTrace = opts.onTrace ?? null;
    this.onTurn = opts.onTurn;
    this.said = opts.said ?? null;
    this.recent = opts.recent ?? null;
    this.rewinds = opts.rewinds ?? new Rewinds();
    this.settings = opts.settings;
    this.roster = opts.roster;
    this.memory = opts.memory;
    this.desk = opts.desk ?? null;
    this.steering = new Steering(human);
    this.fleet = new Fleet(opts.tasks ?? undefined);
    this.watchdog = new Watchdog(brain, sessions, background, opts.settings);
  }

  /**
   * `model`/`effort` = the human's explicit pick; null lets the router decide.
   * Editor turns add `kit` (its tools), `editorContext` (open file, selection, attachments:
   * for the developer, not the router) and `images`. Returns the turn's handle: done when
   * every visible line of this turn is out; aborting it stops the agent (Stop).
   */
  say(text: string, opts: SayOptions = {}): Handle<void> {
    const { chat = "", model = null, effort = null, kit = null, images = [] } = opts;
    const t: Said = {
      text,
      chat,
      model,
      effort,
      kit,
      editorContext: opts.editorContext ?? "",
      images,
      seat: opts.seat ?? null,
      id: opts.id ?? "",
    };
    if (!opts.followUp) this.denyWaiting(chat, text);
    return this.track(chat, () =>
      this.background.spawn((signal) => this.alone(chat, (s) => this.turn(t, s), signal)),
    );
  }

  /**
   * Keep the handle of a turn of `chat` until it settles, and tell `onTurn` when the chat's
   * first turn starts and when its last one is done (how that one ended).
   */
  private track(chat: string, start: () => Handle<void>): Handle<void> {
    const h = start();
    const mine = this.handles.get(chat) ?? new Set<Handle<void>>();
    this.handles.set(chat, mine);
    mine.add(h);
    if (mine.size === 1) this.onTurn?.(chat, true);
    h.promise.then(
      () => this.settled(chat, mine, h, this.failures.has(h.signal) ? "failed" : "done"),
      (e) =>
        this.settled(
          chat,
          mine,
          h,
          isAbort(e) && !this.failures.has(h.signal) ? "stopped" : "failed",
        ),
    );
    return h;
  }

  /** A turn is over; when it was the chat's last, the worst way any of them ended is told. */
  private settled(
    chat: string,
    set: Set<Handle<void>>,
    h: Handle<void>,
    ended: "done" | "stopped" | "failed",
  ): void {
    set.delete(h);
    const before = this.worst.get(chat) ?? "done";
    const worst = RANK[ended] > RANK[before] ? ended : before;
    if (set.size > 0) {
      this.worst.set(chat, worst);
      return;
    }
    this.worst.delete(chat);
    this.handles.delete(chat);
    this.onTurn?.(chat, false, worst);
  }

  /**
   * Stop every turn of `chat`, the running one and those waiting in line; false: there was
   * none. The chat hears `stopped` once: the turn that had begun says it, those dropped while
   * they waited stay quiet (when none had begun, the first of them says it).
   */
  stop(chat: string): boolean {
    this.approvals.denyAll(chat, "the human stopped the run");
    const mine = this.handles.get(chat);
    if (mine === undefined) return false;
    const all = [...mine];
    let loud = all.some((h) => this.begun.has(h.signal));
    for (const h of all) {
      if (!this.begun.has(h.signal)) {
        if (loud) this.quiet.add(h.signal);
        loud = true;
      }
      h.abort();
    }
    return true;
  }

  /** A turn of `chat` runs or waits in line. */
  running(chat: string): boolean {
    return this.handles.has(chat);
  }

  /**
   * A turn the harness itself asks of the chat's developer (/learn, /retro apply):
   * no router, the model /settings names for it or the default. Returns its handle.
   */
  develop(text: string, opts: { chat?: string; kit?: Toolkit | null } = {}): Handle<void> {
    const { chat = "", kit = null } = opts;
    const turn = async (signal: AbortSignal): Promise<void> => {
      const o = this.settings.role(String(Role.SOFTWARE_ENGINEER));
      const task = newAgentTask({
        channel: chat,
        instruction: text,
        cwd: this.cwd,
        model: o.model || DEFAULT_MODEL,
        effort: o.effort || DEFAULT_EFFORT,
      });
      await this.developerTurn(task, kit, signal, null, "");
    };
    return this.track(chat, () =>
      this.background.spawn((signal) => this.alone(chat, turn, signal)),
    );
  }

  /**
   * `text` to the chat's developer if it is at work: it reads it as soon as its
   * current step is done, and the channel says `delivered` with `id` (the sender's own,
   * default a new one) once it has. False: nobody in the chat is listening; `say` it instead.
   */
  tell(chat: string, text: string, opts: { id?: string; images?: readonly Image[] } = {}): boolean {
    if (!this.steering.tell(chat, text, opts)) return false;
    this.denyWaiting(chat, text);
    return true;
  }

  /** `text` as a note of the harness to the chat's developer if it is at work (see `Steering.note`); false: nobody is listening. */
  note(chat: string, text: string): boolean {
    return this.steering.note(chat, text);
  }

  /** Take back what `tell` put under `id`, if the model's stream has not taken it yet; see `Steering.withdraw`. */
  withdraw(chat: string, id: string): boolean {
    return this.steering.withdraw(chat, id);
  }

  /**
   * The messages told to the chat's developer that it has not been reported to read, taken out
   * so they go back to the human: call it before `stop`, whose abort would lose them.
   */
  unread(chat: string): Unread[] {
    return this.steering.unread(chat);
  }

  /** The human typed `text` in `chat`: the tool calls that wait are denied with it, so the model learns why. */
  private denyWaiting(chat: string, text: string): void {
    this.approvals.denyAll(
      chat,
      text.trim() === ""
        ? "the human sent an image instead"
        : `the human sent a message instead: ${text}`,
    );
  }

  /** The slips waiting in the lobby's chats: the developer's changes and the tool calls it waits to make. */
  slips(): SlipMsg[] {
    return [...(this.changes?.slips() ?? []), ...this.approvals.slips()];
  }

  /** What `key` names in `chat`: the change it has up, a tool call (`tool:`), or null when no slip is up. */
  kindOf(chat: string, key: string): "change" | "tool" | null {
    if (key.startsWith("tool:")) return "tool";
    return this.changes?.asking(chat) === key ? "change" : null;
  }

  /** The keys of the slips `chat` has up, by kind: what `/approve` with no id picks from. */
  asking(chat: string): { tool: string | null; change: string | null } {
    return { tool: this.approvals.asking(chat), change: this.changes?.asking(chat) ?? null };
  }

  /**
   * A human's answer to the slip `key` of `chat` (`kindOf` says which kind it is) -> what
   * happened, or null when no such slip is up. A change kept or sent back; a sent-back one
   * asks the developer to do it again, in a turn of its own (with `kit`, the chat's tools).
   */
  answerSlip(chat: string, key: string, a: ChatSlipAnswer): string | null {
    if (key.startsWith("tool:")) return this.approvals.answer(chat, key, a);
    const files = this.changes?.files(chat) ?? [];
    const done = this.changes?.answer(chat, key, a.approved, a.reason) ?? null;
    if (done === null) return null;
    // a human read the change that edits the checks file: it is the one that counts now
    if (a.approved && checksFileIn(files) !== null) this.trust?.pin();
    this.orch.conductor.wake(); // its files are free now
    if (done.redo !== undefined) this.develop(done.redo, { chat, kit: a.kit });
    return done.note;
  }

  /**
   * One turn of a chat at a time. Stop (abort) ends what was running or queued: a queued
   * turn is dropped at once, a running one is waited for until it has stopped and let go
   * of the chat's lock; the chat is told `stopped` (once per `stop`: see `quiet`).
   */
  private async alone(
    chat: string,
    turn: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    let lock = this.locks.get(chat);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(chat, lock);
    }
    const started = Promise.withResolvers<void>();
    const run = lock.run(async () => {
      started.resolve();
      signal.throwIfAborted(); // dropped while it waited: it never begins
      this.begun.add(signal);
      await turn(signal);
    });
    run.catch(() => {}); // a dropped turn rejects later, when the lock reaches it
    try {
      await abortable(started.promise, signal);
      await run;
      signal.throwIfAborted(); // Stop came during a step that cannot be interrupted
    } catch (e) {
      if (isAbort(e) && !this.quiet.has(signal)) await this.human.notify(chat, "stopped");
      throw e;
    }
  }

  private async turn(t: Said, signal: AbortSignal): Promise<void> {
    const { text, chat, model, effort, seat } = t;
    const kit = seat === "guest" ? GUEST : t.kit;
    const desk = seat === null && this.desk?.ready() ? this.desk : null; // the owner's mail
    // the desk's task: the router's model and effort unless the human picked one
    const deskTask = (base: { model: string; effort: Effort }): AgentTask => ({
      ...newAgentTask({
        channel: chat,
        instruction: text,
        cwd: this.cwd,
        images: t.images,
        ...base,
      }),
      ...picked(model, effort),
    });
    if (desk !== null && chat === INBOX_CHAT) {
      // the inbox's own chat: no router in between
      await this.mail(desk, deskTask({ model: ALIASES.haiku, effort: "low" }), signal);
      return;
    }
    const flows = this.settings.flowsOn();
    const [waiting, open] = this.gates(chat, flows);
    const route = await this.route(text, chat, waiting, open, desk !== null, signal);
    const o = this.settings.role(String(Role.SOFTWARE_ENGINEER)); // /settings > pick > router
    const task = newAgentTask({
      channel: chat,
      instruction: t.editorContext !== "" ? `${text}\n\n${t.editorContext}` : text,
      cwd: this.cwd,
      // a stranger's question runs on the cheapest model, whatever anyone picked
      model: seat === "guest" ? ALIASES.haiku : o.model || model || route.model,
      effort: seat === "guest" ? "low" : o.effort || effort || route.effort,
      images: t.images,
    });
    const dest = classify(route, desk, kit?.readonly ?? false, this.orch.remote, flows);
    if (typeof dest === "object") {
      await this.mail(dest.desk, deskTask({ model: route.model, effort: route.effort }), signal);
      return;
    }
    switch (dest) {
      case "ask_only":
        await this.human.notify(chat, seat === "guest" ? GUEST_ONLY : ASK_ONLY);
        break;
      case "decide":
        if (seat === null) await this.decide(chat, text, route, waiting, kit);
        else await this.human.notify(chat, OWNER_ONLY);
        break;
      case "department":
        await this.department(route.department, task, seat, signal);
        break;
      case "start": {
        const fid = await this.orch.startFeature(text, {
          model: task.model,
          effort: task.effort,
          chat,
          editor: kit !== null,
        });
        await this.human.notify(chat, `feature ${fid} started: ${text.slice(0, 80)}`);
        break;
      }
      case "developer":
        await this.developerTurn(task, kit, signal, seat, t.id);
        break;
      default: {
        const never: never = dest;
        throw new Error(`no case for ${never}`);
      }
    }
  }

  /**
   * The developer's memory: its tools, and the task with what the memory recalls for it. Only
   * the owner's own turn writes it: a member recalls, a guest gets none of it.
   */
  private remembering(
    task: AgentTask,
    kit: Toolkit | null,
    seat: Seat | null,
  ): { functions: readonly HarnessTool[]; task: AgentTask } {
    const g = this.memory;
    if (!g || seat === "guest") return { functions: [], task }; // a guest's words are not the owner's
    const chat = task.channel;
    const said = this.said;
    const words = task.instruction;
    const who = new Who("developer", { chat, heard: () => (said ? said(chat) : words) });
    const write = seat === null && !(kit?.readonly ?? false);
    const functions = memoryTools(g.agents, who, write, (line) => this.human.notify(chat, line));
    const block = g.agents.briefRequest(who, words);
    return { functions, task: block ? { ...task, instruction: `${words}\n\n${block}` } : task };
  }

  /** Whether the repo's human trusts it (a lobby given no `trust`: yes). */
  private trusted(): boolean {
    return this.trust?.on ?? true;
  }

  /**
   * How the turn of `seat` is asked: the owner's `/settings approval`, and never less than `exec`
   * when someone else asked or the repo is not trusted: what executes then waits for the owner.
   */
  private modeOf(seat: Seat | null): Approval {
    const mode = this.settings.approval();
    return mode === "yolo" && (seat !== null || !this.trusted()) ? "exec" : mode;
  }

  /** Whether `file`, as a file tool got it, is one of the notes of Claude Code's auto memory. */
  private isNote(file: string): boolean {
    const notes = resolveReal(memoryDir(this.cwd));
    return relativeTo(notes, resolveReal(path.resolve(this.cwd, file))) !== null;
  }

  /**
   * The repo's checks, as the developer's `before_stop` (`turn_checks.ts`); none when the repo
   * has no checks file. Whatever the file holds when the turn ends is what counts: a turn that
   * adds the first command, breaks the file or edits it is told so in the chat. The checks
   * execute what the turn wrote: `ask` (the chat's handler) hears of them first, as it does of
   * a command.
   */
  private async checksAtStop(
    task: AgentTask,
    chat: string,
    signal: AbortSignal,
    ask: NonNullable<BrainRequest["can_use_tool"]>,
  ): Promise<BeforeStop> {
    if (checks.fileOf(task.cwd) === null) return null;
    const start = await fingerprint(task.cwd);
    const host = {
      notify: (text: string) => this.human.notify(chat, text),
      allowed: (declared: checks.Checks, s?: AbortSignal) => {
        const lines = [...declared.commands].map(([name, [argv]]) => `${name}: ${argv.join(" ")}`);
        return ask("checks", { command: lines.join("\n") }, s ?? signal, "exec");
      },
      run: (declared: checks.Checks, s?: AbortSignal) =>
        this.orch.runChecks(task.cwd, declared, {
          signal: s,
          report: (j) => this.human.job(chat, j),
          holder: chatHolder(chat),
          say: (text) => this.human.notify(chat, text),
        }),
      files: () => this.changes?.files(chat) ?? [],
      checked: (results: CheckResult[]) => this.changes?.checked(chat, results),
    };
    return turnChecks(task.cwd, start, host, signal);
  }

  /**
   * The chat's developer works (`work`), and what it leaves in the repo is kept as a change:
   * the turn ends with the rule of the change gate, which passes it on its own or puts a slip
   * to a human (always, when someone but the owner asked: `seat`). The developer never waits
   * for the slip. While it works the conductor counts it as writing; when the turn is over, a
   * file of its change that another job holds too (a shell command wrote it), or that another
   * tree of the repo changes too (a feature's worktree), is said.
   */
  private async developerTurn(
    task: AgentTask,
    kit: Toolkit | null,
    signal: AbortSignal,
    seat: Seat | null,
    id: string,
  ): Promise<void> {
    const chat = task.channel;
    const holder = chatHolder(chat);
    this.changes?.begin(chat, seat !== null);
    let ended: "done" | "stopped" | "failed" = "done";
    try {
      await this.orch.conductor.running(holder, task.cwd, () =>
        this.work(task, kit, signal, seat, id),
      );
    } catch (e) {
      ended = isAbort(e) ? "stopped" : "failed";
      throw e;
    } finally {
      if (this.failures.has(signal)) ended = "failed";
      await this.changes?.end(chat, ended);
      this.orch.conductor.wake(); // the change may have passed or been dropped: its files are free
      const shared = this.orch.conductor.shared(holder);
      const files = this.changes?.files(chat) ?? [];
      const apart = this.orch.conductor.elsewhere(holder, files, task.cwd);
      const notes = [
        ...(shared.length > 0
          ? [
              `a shell command changed files another job holds: ${shared.join(", ")}; a Reject of either change puts them back`,
            ]
          : []),
        ...(apart.length > 0 ? [apartNote(apart)] : []),
      ];
      const said = this.overlaps.get(chat) ?? [];
      for (const note of notes) if (!said.includes(note)) await this.human.notify(chat, note);
      this.overlaps.set(chat, notes);
    }
  }

  private async work(
    task: AgentTask,
    kit: Toolkit | null,
    signal: AbortSignal,
    seat: Seat | null,
    id: string,
  ): Promise<void> {
    const chat = task.channel;
    const on = this.onTrace;
    const { trace, control } = this.fleet.watch(
      chat,
      on ? (ev: TraceEvent) => on(chat, Role.SOFTWARE_ENGINEER, ev) : undefined,
    );
    const changes = this.changes;
    const remembered = this.remembering(task, kit, seat);
    // Where the developer stands before this message is what a fork of the chat continues from;
    // only the owner's own conversation is forked.
    const who = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    if (seat === null) this.rewinds.mark(chat, id, who, this.sessions.get(chat, who));
    // It listens while it works: what the human types meanwhile reaches it (`tell`), from
    // the web composer or from VS Code's "Steer with message" (see ui/server.ts).
    const heard = this.steering.listen(chat);
    // Off for a guest, whose turn is read-only; a member's turn is watched like the owner's.
    const watch =
      seat === "guest"
        ? null
        : this.watchdog.watch(task, seat, {
            say: (severity, note) => this.human.watchdog(chat, severity, note),
            steer: (text) => this.steering.note(chat, text),
          });
    const traced =
      trace || watch
        ? (ev: TraceEvent) => {
            trace?.(watch ? watch.billed(ev) : ev);
            watch?.see(ev);
          }
        : undefined;
    try {
      const mode = this.modeOf(seat);
      const ask = this.approvals.gate(chat, mode);
      const beforeStop = await this.checksAtStop(task, chat, signal, ask);
      if (seat === null && !this.trusted() && !this.warned.has(chat)) {
        this.warned.add(chat);
        await this.human.notify(chat, NOT_TRUSTED);
      }
      // Its own tools only: an editor's file tools write `.claude/` themselves (and show
      // the human the diff); a chat that lends none cannot write at all. A skill is the
      // owner's to save.
      const g = this.memory;
      const typed = () => `${this.said?.(chat) ?? ""}\n${task.instruction}`;
      const dev = new DeveloperAgent(this.brain, this.sessions, {
        kit,
        seat,
        confined: seat !== null,
        ...(seat === "guest" ? GUEST_RUN : {}),
        copy: this.rewinds.copyOf(chat, who),
        onSession: seat === null ? (s, tail) => this.rewinds.settle(chat, who, s, tail) : null,
        skillsIn: kit || seat !== null ? null : this.cwd,
        saved: g ? (name, about) => g.harness.skillSaved(name, about, chat) : null,
        subagents: CREW.map((s) => this.ownModel(s)),
        cacheTtl: this.settings.cacheTtl(),
        functions: remembered.functions,
        steers: (s) => heard.next(s),
        onDelivered: (id) => heard.delivered(id),
        onControl: control,
        beforeStop,
        beforeWrite: (file) => {
          if (this.approvals.readWeb(chat) && this.isNote(file)) return NOTES_CLOSED;
          if (changes === null) return null;
          const refused = this.orch.conductor.refuse(chatHolder(chat), file, this.cwd);
          if (refused === null) changes.keep(chat, file);
          return refused;
        },
        watchShell: changes ? this.shellOf(chat, changes) : undefined,
        web: this.approvals.watch(chat, typed, seat !== null || !this.trusted(), () => {
          void this.human.notify(chat, WEB_READ);
        }),
        approval: mode,
        canUseTool: ask,
      });
      try {
        const done = await dev.run(remembered.task, traced, signal);
        changes?.cost(chat, done.cost + (watch?.cost ?? 0));
      } catch (e) {
        if (isAbort(e)) throw e;
        this.failures.add(signal);
        await this.human.notify(chat, `developer could not finish: ${errorText(e)}`);
      }
    } finally {
      watch?.end(); // a review still reading is dropped with its answer
      this.steering.leave(chat, heard, signal.aborted);
    }
    const left = await this.steering.carry(chat, heard);
    if (left.length > 0) {
      // told after the run had read its last message: a turn of their own, in
      // this one, so an editor's response carries it and it keeps the chat's tools. They
      // are that turn's `pending` until its model has read them, so a Stop in between
      // gives them back (`unread`).
      const again: Said = {
        text: left.map((f) => f.text).join("\n\n"),
        chat,
        model: null,
        effort: null,
        kit,
        editorContext: "",
        images: left.flatMap((f) => f.images),
        seat,
        id: "",
      };
      try {
        await this.turn(again, signal);
      } finally {
        this.steering.settle(chat, left, signal.aborted);
      }
    }
  }

  /**
   * The chat's shell commands, watched by its change (`Changes.shellWatch`); one that ran may have
   * written files no file tool announced, which the checks of other jobs need to know (`Conductor.wrote`).
   */
  private shellOf(chat: string, changes: Changes): ShellWatch {
    const watch = changes.shellWatch(chat);
    return {
      before: watch.before,
      after: async (id, over) => {
        await watch.after(id, over);
        if (over !== true) this.orch.conductor.wrote(chatHolder(chat));
      },
    };
  }

  /**
   * `/btw <question>`: a side question about `chat`, answered in it as an aside. It needs neither the
   * chat's lock nor an idle chat: its own read-only run (no shell, no writes, no notes, few calls and
   * little money) asks a copy of the developer's session as it stands, and the copy's session id is
   * thrown away, so the developer's session, its next turn and the log it replays never hold the
   * question or the answer. Without a session of the developer's (none yet, or another provider's)
   * it reads the chat's recent lines instead. A guest's runs on the cheapest model and confined to the repo.
   * ponytail: Stop does not reach it, and it reads a session the developer may be writing; a handle in
   * `handles` when a side question runs long enough to need a Stop.
   */
  aside(chat: string, question: string, opts: { seat?: Seat } = {}): Handle<void> {
    const seat = opts.seat ?? null;
    return this.background.spawn((signal) => this.beside(chat, question.trim(), seat, signal));
  }

  private async beside(
    chat: string,
    question: string,
    seat: Seat | null,
    signal: AbortSignal,
  ): Promise<void> {
    if (question === "") {
      await this.human.notify(chat, ASIDE_USAGE);
      return;
    }
    const who = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    const own = this.sessions.get(chat, who);
    const stands: Copy | null =
      own === null ? this.rewinds.copyOf(chat, who) : { session: own, at: null };
    const copy = stands !== null && isClaudeSession(stands.session) ? stands : null;
    const recent = copy === null ? (this.recent?.(chat) ?? "") : "";
    const guest = seat === "guest";
    const o = this.settings.role(String(Role.SOFTWARE_ENGINEER));
    const task = newAgentTask({
      channel: chat,
      instruction:
        recent === ""
          ? question
          : `The chat so far:\n\n${recent}\n\nThe side question: ${question}`,
      cwd: this.cwd,
      model: guest ? ALIASES.haiku : o.model || DEFAULT_MODEL,
      effort: guest ? "low" : o.effort || DEFAULT_EFFORT,
    });
    const agent = new AsideAgent(this.brain, this.sessions, {
      ...ASIDE_RUN,
      copy,
      seat,
      confined: seat !== null,
      kit: guest ? GUEST : null,
      cacheTtl: this.settings.cacheTtl(),
    });
    try {
      const done = await agent.run(task, undefined, signal);
      await this.human.aside(
        chat,
        `btw: ${question}\n\n${done.output}\n\n($${fixed(done.cost, 3)})`,
      );
    } catch (e) {
      if (isAbort(e)) throw e;
      await this.human.notify(chat, `btw failed: ${errorText(e)}`);
    }
  }

  /**
   * `/settings review <model>` (or `test`): that crew member on a model of its own,
   * so the one that reads a change is not the one that wrote it. Unset: the developer's.
   */
  private ownModel(s: Subagent): Subagent {
    const o = this.settings.role(s.name);
    return { ...s, model: o.model || s.model, effort: o.effort || s.effort };
  }

  /**
   * For the router: (waiting at a gate, still open), id -> 'gate <g>: <request>' /
   * '<state>: <request>', latest first. Maps, not objects: a feature id can be all digits.
   * Both empty while the feature flow is off (`flows`): the router hears of no feature.
   */
  private gates(chat: string, flows: boolean): [Map<string, string>, Map<string, string>] {
    const waiting = new Map<string, string>();
    const open = new Map<string, string>();
    for (const f of flows ? this.orch.chatFeatures(chat) : []) {
      const w = waitingGate(f);
      if (w) {
        const task = w[1] ? ` (task ${w[1]})` : "";
        waiting.set(f.id, `gate ${w[0]}${task}: ${f.request.slice(0, 100)}`);
      }
      if (isOpen(f)) {
        open.set(f.id, `${f.state}: ${f.request.slice(0, 100)}`);
      }
    }
    return [waiting, open];
  }

  /**
   * Silent: only a quota reading reaches the UI. If routing fails the message still
   * goes out, to IT at the default model.
   */
  private async route(
    text: string,
    chat: string,
    waiting: Map<string, string>,
    open: Map<string, string>,
    mail: boolean,
    signal: AbortSignal,
  ): Promise<Route> {
    if (text.trim() === "")
      return newRoute({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }); // images only: nothing to route
    const o = this.settings.role(String(Role.ROUTER));
    const task = newAgentTask({
      channel: "",
      instruction: text,
      cwd: this.cwd,
      model: o.model || ALIASES.haiku,
      effort: o.effort || "low",
    });
    const departments = this.roster.departments();
    if (mail) departments.set(DESK, DESK_FOR);
    const [name, prompt] = this.roster.persona(Role.ROUTER);
    const router = new RouterAgent(this.brain, this.sessions, {
      departments,
      waiting,
      open,
      name,
      prompt,
    });

    const trace = (ev: TraceEvent): void => {
      if (this.onTrace && ev.kind === "rate_limit") this.onTrace(chat, Role.ROUTER, ev);
    };

    try {
      const { output: route } = await router.run(task, trace, signal);
      return route;
    } catch (e) {
      if (isAbort(e)) throw e;
      return newRoute({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT });
    }
  }

  /**
   * The human answered a gate in words. The router only proposes: the answer counts
   * when this chat has exactly one gate waiting, or the message itself names the
   * feature; otherwise ask which. A human gate is never decided on a guess.
   */
  private async decide(
    chat: string,
    text: string,
    route: Route,
    waiting: Map<string, string>,
    kit: Toolkit | null,
  ): Promise<void> {
    const [only] = waiting.keys();
    const fid = waiting.size === 1 ? only : route.feature_id;
    if (!fid || (waiting.size > 1 && !text.includes(fid))) {
      const gates = [...waiting].map(([k, v]) => `\`${k}\` (${v})`).join("; ");
      await this.human.notify(
        chat,
        `Which gate? Waiting: ${gates}. Name it: \`/approve <id>\` or` +
          " `/reject <id> <what to change>`.",
      );
      return;
    }
    const note = await this.orch.decide(fid, route.approved, {
      reason: route.reason,
      chat,
      editor: kit !== null,
    });
    await this.human.notify(
      chat,
      note ? `feature ${fid} ${note}` : `feature ${fid} is not waiting at a gate`,
    );
  }

  /**
   * A custom department answers in its own session per chat and seat; no team, no feature. A
   * guest's: with the guest's kit and limits; anyone's but the owner's reads inside the repo.
   */
  private async department(
    name: string,
    task: AgentTask,
    seat: Seat | null,
    signal: AbortSignal,
  ): Promise<void> {
    const a = this.roster.department(name);
    if (a === null) {
      // the router only names known departments; the roster changed since
      await this.human.notify(task.channel, `unknown department ${name}`);
      return;
    }
    // built inside the guarded call: a persona that cannot be read is said in the chat
    const agent = () =>
      new DepartmentAgent(this.brain, this.sessions, {
        name: a.name,
        prompt: a.prompt,
        kit: seat === "guest" ? GUEST : null,
        seat,
        confined: seat !== null,
        ...(seat === "guest" ? GUEST_RUN : {}),
      });
    await this.answer((t, trace, s) => agent().run(t, trace, s), name, task, signal);
  }

  /**
   * The inbox's agent answers about the human's mail, in its own session per chat.
   * It has tools that read mail and nothing else: mail is text from outside the team.
   */
  private async mail(desk: Desk, task: AgentTask, signal: AbortSignal): Promise<void> {
    const agent = () =>
      new DeskAgent(this.brain, this.sessions, {
        name: DESK,
        prompt: desk.persona(),
        functions: desk.tools(),
      });
    await this.answer((t, trace, s) => agent().run(t, trace, s), DESK, task, signal);
  }

  /**
   * What a department and the desk share: `run` answers `task` in the chat, in the session
   * its agent keeps there (`department:<name>`); a failure is said in the chat, a Stop goes on up.
   */
  private async answer(
    run: (
      task: AgentTask,
      trace: ((ev: TraceEvent) => void) | undefined,
      signal: AbortSignal,
    ) => Promise<unknown>,
    name: string,
    task: AgentTask,
    signal: AbortSignal,
  ): Promise<void> {
    const chat = task.channel;
    const on = this.onTrace;
    const trace = on ? (ev: TraceEvent) => on(chat, name, ev) : undefined;
    try {
      await run(task, trace, signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      this.failures.add(signal);
      await this.human.notify(chat, `${name} could not answer: ${errorText(e)}`);
    }
  }
}

/** The human's explicit model and effort, as the `Task` fields they override. */
function picked(
  model: string | null,
  effort: Effort | null,
): Partial<Pick<AgentTask, "model" | "effort">> {
  const out: { model?: string; effort?: Effort } = {};
  if (model) out.model = model;
  if (effort) out.effort = effort;
  return out;
}
