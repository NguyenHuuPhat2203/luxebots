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
import { randomUUID } from "node:crypto";
import {
  CREW,
  DepartmentAgent,
  DeskAgent,
  DeveloperAgent,
  newRoute,
  type Route,
  RouterAgent,
} from "./agents.ts";
import { abortable, type Handle, isAbort, Lock, Queue } from "./aio.ts";
import { Approvals } from "./approvals.ts";
import type { Background } from "./background.ts";
import type { Brain } from "./brain.ts";
import type { Changes } from "./changes.ts";
import * as checks from "./checks.ts";
import { errorText } from "./compat.ts";
import {
  ALIASES,
  type BrainRequest,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  type Effort,
  type FollowUp,
  type HarnessTool,
  type Image,
  INSTRUCTION,
  newTask,
  Role,
  type Subagent,
  type Task,
  type Toolkit,
  type TraceEvent,
} from "./domain.ts";
import { text as checksText } from "./flow.ts";
import { DESK, DESK_FOR, type Desk, INBOX_CHAT } from "./inbox.ts";
import { type Graph, Who } from "./memory.ts";
import { memoryTools } from "./memory_tools.ts";
import type { HumanChannel } from "./orchestrator/ports.ts";
import type { Orchestrator } from "./orchestrator/service.ts";
import { isOpen, waitingGate } from "./orchestrator/state.ts";
import { fingerprint } from "./repo.ts";
import { IT, type Roster } from "./roster.ts";
import type { SessionStore } from "./sessions.ts";
import type { Settings } from "./settings.ts";
import type { AskMsg } from "./wire.ts";

/** The lobby's and the slash commands' shared answer to a write asked from a read-only editor mode. */
export const ASK_ONLY =
  "Ask mode is read-only: switch to Agent mode to start a feature or answer a gate";

/** What a developer's turn asks before it may stop (the repo's checks), or null. */
type BeforeStop = BrainRequest["before_stop"];

/**
 * A developer's turn whose change fails the repo's checks goes back to it this many times
 * before it may end red (a flow's coder: `Limits.max_check_rounds`).
 */
const CHECK_ROUNDS = 3;

const RANK = { done: 0, stopped: 1, failed: 2 } as const;

const red = (n: number): string =>
  `The repo's checks fail after your change (round ${n} of ${CHECK_ROUNDS}). Fix the code so they` +
  " pass; do not weaken, skip or delete a check.\n";

/**
 * What differs between two runs of the same failure: how long it took, an object's address.
 * `\b` and `\d` of Python are Unicode-aware (R12).
 */
const WORD = "[\\p{L}\\p{N}_]";
const NOISE = new RegExp(
  `(?<!${WORD})\\p{Nd}+(\\.\\p{Nd}+)?\\s?(ms|s|sec|seconds?)(?!${WORD})|(?<!${WORD})0x[0-9a-fA-F]+(?!${WORD})`,
  "gu",
);

type Hear = (chat: string, role: string, ev: TraceEvent) => void;

export interface SayOptions {
  chat?: string;
  model?: string | null;
  effort?: Effort | null;
  kit?: Toolkit | null;
  context?: string;
  images?: readonly Image[];
  /** a follow-up: it waits for the chat's running turn, so the tool calls that wait for a human stay up */
  follow?: boolean;
}

/** A human's answer to a slip of a chat, as the answer funnel (`ui/asks.ts`) hands it over. */
export interface Answer {
  approved: boolean;
  /** what to change (a Reject), or why a tool call is denied */
  reason: string;
  /** a tool call: this once, or for the rest of the chat */
  scope: "once" | "chat";
  /** the tools the chat's editor lends, for the turn a Reject asks (null: the built-in ones) */
  kit: Toolkit | null;
}

/** One message of a chat with the picks it came with. */
interface Turn {
  text: string;
  chat: string;
  model: string | null;
  effort: Effort | null;
  kit: Toolkit | null;
  context: string;
  images: readonly Image[];
}

/** What the human typed while a chat's developer works: `queue` not yet taken by the model's stream, `pending` not yet reported read. */
interface Steering {
  readonly queue: Queue<FollowUp>;
  readonly pending: Map<string, FollowUp>;
}

/** Where a message goes; the desk carries the agent that answers it. */
type Destination<D> = "ask_only" | "decide" | { desk: D } | "department" | "start" | "developer";

/**
 * Where the router's `route` sends a message. Pure: `desk` = the inbox's agent when a mailbox is
 * chosen (or null), `readonly` = ask mode, `pinned` = a company server, `flows` = the feature
 * flow is on (off: `start` and `decide` go to the developer). Ask mode (or a company
 * server's web chat) lends nothing to work with: no new feature, and no answer that would move
 * a feature onto this chat's tools.
 */
export function classify<D>(
  route: Route,
  desk: D | null,
  readonly: boolean,
  pinned: boolean,
  flows: boolean,
): Destination<D> {
  const flow = flows && (route.department === IT || route.flow === "decide") ? route.flow : "none";
  if (flow !== "none" && readonly && (flow === "start" || !pinned)) return "ask_only";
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
  memory: Graph | null;
  cwd?: string | null;
  onTrace?: Hear | null;
  /** The human's words in a chat (a `said` fact quotes them). */
  said?: ((chat: string) => string) | null;
  /** The mailbox whose agent answers mail questions; null: none. */
  desk?: Desk | null;
  /** What the developer leaves in the repo, kept as changes for a human to decide; null: none are kept. */
  changes?: Changes | null;
  /** The tool calls waiting for a human; `Context` forgets a chat's grants through the same one. Default: its own. */
  approvals?: Approvals;
  /** A chat's turn began (`running`) or its last one ended; called only when that changes. */
  onTurn?: (chat: string, running: boolean, ended?: "done" | "stopped" | "failed") => void;
}

export class Lobby {
  private readonly orch: Orchestrator;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly human: HumanChannel;
  private readonly background: Background;
  private readonly cwd: string;
  private readonly onTrace: Hear | null;
  private readonly said: ((chat: string) => string) | null;
  private readonly settings: Settings;
  private readonly roster: Roster;
  private readonly memory: Graph | null;
  /** Mail questions go to the inbox's agent (null: this install has none). */
  private readonly desk: Desk | null;
  /** A chat's turns share its sessions: the next one waits; other chats run alongside. */
  private readonly turns = new Map<string, Lock>();
  /** The changes the developer's turns leave (null: this lobby keeps none). */
  private readonly changes: Changes | null;
  /** The tool calls the chat's developer waits to make, and what the chat approved for itself. */
  private readonly approvals: Approvals;
  /** A chat's developer at work, listening: what the human types goes to it (`tell`). */
  private readonly listening = new Map<string, Steering>();
  /** Steers drained at the end of a run into the chat's next turn, until its developer run has them in `pending`. */
  private readonly carried = new Map<string, FollowUp[]>();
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

  constructor(
    orch: Orchestrator,
    brain: Brain,
    sessions: SessionStore,
    human: HumanChannel,
    background: Background,
    opts: LobbyOptions,
  ) {
    this.changes = opts.changes ?? null;
    this.approvals = opts.approvals ?? new Approvals(human);
    this.orch = orch;
    this.brain = brain;
    this.sessions = sessions;
    this.human = human;
    this.background = background;
    this.cwd = opts.cwd ?? process.cwd();
    this.onTrace = opts.onTrace ?? null;
    this.onTurn = opts.onTurn;
    this.said = opts.said ?? null;
    this.settings = opts.settings;
    this.roster = opts.roster;
    this.memory = opts.memory;
    this.desk = opts.desk ?? null;
  }

  /**
   * `model`/`effort` = the human's explicit pick; null lets the router decide.
   * Editor turns add `kit` (its tools), `context` (open file, selection, attachments:
   * for the developer, not the router) and `images`. Returns the turn's handle: done when
   * every visible line of this turn is out; aborting it stops the agent (Stop).
   */
  say(text: string, opts: SayOptions = {}): Handle<void> {
    const { chat = "", model = null, effort = null, kit = null, context = "", images = [] } = opts;
    const t: Turn = { text, chat, model, effort, kit, context, images };
    if (!opts.follow) this.denyWaiting(chat, text);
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
   * A turn the harness itself asks of the chat's developer (/learn, /steer apply):
   * no router, the model /settings names for it or the default. Returns its handle.
   */
  develop(text: string, opts: { chat?: string; kit?: Toolkit | null } = {}): Handle<void> {
    const { chat = "", kit = null } = opts;
    const turn = async (signal: AbortSignal): Promise<void> => {
      const o = this.settings.role(String(Role.SOFTWARE_ENGINEER));
      const task = newTask({
        feature_id: chat,
        instruction: text,
        cwd: this.cwd,
        model: o.model || DEFAULT_MODEL,
        effort: o.effort || DEFAULT_EFFORT,
      });
      await this.developerTurn(task, kit, signal);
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
    const s = this.listening.get(chat);
    if (s === undefined) return false;
    this.denyWaiting(chat, text);
    const f: FollowUp = { id: opts.id ?? randomUUID(), text, images: opts.images ?? [] };
    s.pending.set(f.id, f);
    s.queue.put(f);
    return true;
  }

  /**
   * Take back what `tell` put to the chat's developer under `id`, if the model's stream has not
   * taken it yet; false: too late (Claude Code has it, and will read it) or no such message.
   * ponytail: the stream takes a message the moment the developer waits for one, so this wins
   * only while the developer is busy elsewhere; to take back later, hold messages until a tool
   * batch ends.
   */
  withdraw(chat: string, id: string): boolean {
    const s = this.listening.get(chat);
    if (s === undefined || s.queue.remove((f) => f.id === id) === undefined) return false;
    s.pending.delete(id);
    return true;
  }

  /**
   * The messages told to the chat's developer that it has not been reported to read, taken out
   * so they go back to the human: call it before `stop`, whose abort would lose them.
   */
  unread(chat: string): { id: string; text: string }[] {
    const s = this.listening.get(chat);
    const held = this.carried.get(chat) ?? []; // drained into the next turn, not yet in its run
    this.carried.delete(chat);
    const back = [...(s?.pending.values() ?? []), ...held].map(({ id, text }) => ({ id, text }));
    for (const { id } of back) s?.queue.remove((f) => f.id === id);
    s?.pending.clear();
    return back;
  }

  /** The human typed `text` in `chat`: the tool calls that wait are denied with it, so the model learns why. */
  private denyWaiting(chat: string, text: string): void {
    this.approvals.denyAll(chat, `the human sent a message instead: ${text}`);
  }

  /** The slips waiting in the lobby's chats: the developer's changes and the tool calls it waits to make. */
  asks(): AskMsg[] {
    return [...(this.changes?.asks() ?? []), ...this.approvals.asks()];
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
  answerSlip(chat: string, key: string, a: Answer): string | null {
    if (key.startsWith("tool:")) return this.answerTool(chat, key, a);
    const done = this.changes?.answer(chat, key, a.approved, a.reason) ?? null;
    if (done === null) return null;
    if (done.redo !== undefined) this.develop(done.redo, { chat, kit: a.kit });
    return done.note;
  }

  /** A tool call's slip: approved (once or for the chat) or denied with `a.reason` for the model. */
  private answerTool(chat: string, key: string, a: Answer): string | null {
    return this.approvals.answer(chat, key, a);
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
    let lock = this.turns.get(chat);
    if (lock === undefined) {
      lock = new Lock();
      this.turns.set(chat, lock);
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

  private async turn(t: Turn, signal: AbortSignal): Promise<void> {
    const { text, chat, model, effort, kit } = t;
    const desk = this.desk?.ready() ? this.desk : null;
    // the desk's task: the router's model and effort unless the human picked one
    const deskTask = (base: { model: string; effort: Effort }): Task => ({
      ...newTask({ feature_id: chat, instruction: text, cwd: this.cwd, ...base }),
      ...picked(model, effort),
    });
    if (desk !== null && chat === INBOX_CHAT) {
      // the inbox's own chat: no router in between
      await this.mail(desk, deskTask({ model: ALIASES.haiku, effort: "low" }), signal);
      return;
    }
    const flows = this.settings.flows();
    const [waiting, open] = this.gates(chat, flows);
    const route = await this.route(text, chat, waiting, open, desk !== null, signal);
    const o = this.settings.role(String(Role.SOFTWARE_ENGINEER)); // /settings > pick > router
    const task = newTask({
      feature_id: chat,
      instruction: t.context !== "" ? `${text}\n\n${t.context}` : text,
      cwd: this.cwd,
      model: o.model || model || route.model,
      effort: o.effort || effort || route.effort,
      images: t.images,
    });
    const dest = classify(route, desk, kit?.readonly ?? false, this.orch.pinned, flows);
    if (typeof dest === "object") {
      await this.mail(dest.desk, deskTask({ model: route.model, effort: route.effort }), signal);
      return;
    }
    switch (dest) {
      case "ask_only":
        await this.human.notify(chat, ASK_ONLY);
        break;
      case "decide":
        await this.decide(chat, text, route, waiting, kit);
        break;
      case "department":
        await this.department(route.department, task, signal);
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
        await this.developerTurn(task, kit, signal);
        break;
      default: {
        const never: never = dest;
        throw new Error(`no case for ${never}`);
      }
    }
  }

  /** The developer's memory: its tools, and the task with what the memory recalls for it. */
  private remembering(
    task: Task,
    kit: Toolkit | null,
  ): { functions: readonly HarnessTool[]; task: Task } {
    const g = this.memory;
    if (!g) return { functions: [], task };
    const chat = task.feature_id;
    const said = this.said;
    const words = task.instruction;
    const who = new Who("developer", { chat, heard: () => (said ? said(chat) : words) });
    const functions = memoryTools(g.agents, who, !(kit?.readonly ?? false), (line) =>
      this.human.notify(chat, line),
    );
    const block = g.agents.briefRequest(who, words);
    return { functions, task: block ? { ...task, instruction: `${words}\n\n${block}` } : task };
  }

  /** The checks the repo declares, as the developer's `before_stop`; none: nothing to keep it to. */
  private async gate(task: Task, chat: string, signal: AbortSignal): Promise<BeforeStop> {
    const declared = checks.loadOrNone(task.cwd); // a broken file: no checks to keep it to
    if (declared === null || declared.commands.size === 0) return null;
    return this.checker(task.cwd, chat, await fingerprint(task.cwd), signal);
  }

  /**
   * The chat's developer works (`work`), and what it leaves in the repo is kept as a change:
   * the turn ends with the rule of the change gate, which passes it on its own or puts a slip
   * to a human. The developer never waits for the slip.
   */
  private async developerTurn(task: Task, kit: Toolkit | null, signal: AbortSignal): Promise<void> {
    const chat = task.feature_id;
    this.changes?.begin(chat);
    let ended: "done" | "stopped" | "failed" = "done";
    try {
      await this.work(task, kit, signal);
    } catch (e) {
      ended = isAbort(e) ? "stopped" : "failed";
      throw e;
    } finally {
      if (this.failures.has(signal)) ended = "failed";
      await this.changes?.end(chat, ended);
    }
  }

  private async work(task: Task, kit: Toolkit | null, signal: AbortSignal): Promise<void> {
    const on = this.onTrace;
    const trace = on
      ? (ev: TraceEvent) => on(task.feature_id, Role.SOFTWARE_ENGINEER, ev)
      : undefined;
    const chat = task.feature_id;
    const changes = this.changes;
    const remembered = this.remembering(task, kit);
    // It listens while it works: what the human types meanwhile reaches it (`tell`), from
    // the web composer or from VS Code's "Steer with message" (see ui/server.ts).
    const carried = this.carried.get(chat) ?? [];
    this.carried.delete(chat);
    const heard: Steering = {
      queue: new Queue<FollowUp>(),
      pending: new Map(carried.map((f) => [f.id, f])),
    };
    // the steers that came in as the turn before ended are this run's instruction: the model
    // has read them once it has answered (`INSTRUCTION`), and until then a Stop gives them back
    const instructionRead = (): void => {
      for (const f of carried) if (heard.pending.delete(f.id)) this.human.delivered(chat, f.id);
    };
    try {
      this.listening.set(chat, heard);
      const beforeStop = await this.gate(task, chat, signal);
      // Its own tools only: an editor's file tools write `.claude/` themselves (and show
      // the human the diff); a chat that lends none cannot write at all.
      const g = this.memory;
      const mode = this.settings.approval();
      const dev = new DeveloperAgent(this.brain, this.sessions, {
        kit,
        skillsIn: kit ? null : this.cwd,
        saved: g ? (name, about) => g.harness.skillSaved(name, about, chat) : null,
        subagents: CREW.map((s) => this.ownModel(s)),
        cacheTtl: this.settings.cacheTtl(),
        functions: remembered.functions,
        followUps: (s) => heard.queue.get(s),
        onDelivered: (id) => {
          if (id === INSTRUCTION) instructionRead();
          else if (heard.pending.delete(id)) this.human.delivered(chat, id);
        },
        beforeStop,
        beforeWrite: changes ? (file) => changes.keep(chat, file) : undefined,
        approval: mode,
        canUseTool: this.approvals.gate(chat, mode),
      });
      try {
        const done = await dev.run(remembered.task, trace, signal);
        changes?.cost(chat, done.cost);
      } catch (e) {
        if (isAbort(e)) throw e;
        this.failures.add(signal);
        await this.human.notify(chat, `developer could not finish: ${errorText(e)}`);
      }
    } finally {
      this.listening.delete(chat);
      // a brain that never says the instruction was read (or a run that failed before it
      // started): the run is over, so the steers that were it were heard. Not after a Stop,
      // which has given them back.
      if (!signal.aborted) instructionRead();
    }
    const left: FollowUp[] = [];
    for (let n = heard.queue.size; n > 0; n--) left.push(await heard.queue.get());
    if (left.length > 0) {
      // told after the run had read its last message: a turn of their own, in
      // this one, so an editor's response carries it and it keeps the chat's tools. They
      // are that turn's `pending` until its model has read them, so a Stop in between
      // gives them back (`unread`).
      this.carried.set(chat, left);
      const again: Turn = {
        text: left.map((f) => f.text).join("\n\n"),
        chat,
        model: null,
        effort: null,
        kit,
        context: "",
        images: left.flatMap((f) => f.images),
      };
      try {
        await this.turn(again, signal);
      } finally {
        // no developer run took them (the router sent the turn elsewhere): it is over, they were heard
        if (this.carried.get(chat) === left) {
          this.carried.delete(chat);
          if (!signal.aborted) for (const f of left) this.human.delivered(chat, f.id);
        }
      }
    }
  }

  /**
   * The developer's `before_stop`: once its turn changed the repo (its git
   * fingerprint moved from `start`; outside git: a file tool wrote), the repo's declared
   * checks run. Red sends it back with their output, `CHECK_ROUNDS` times or until the
   * same failure comes twice; how it ended is said in the chat.
   */
  private checker(
    cwd: string,
    chat: string,
    start: string | null,
    signal?: AbortSignal,
  ): (edited: boolean) => Promise<string | null> {
    let rounds = 0;
    let last = "";
    let seen = start;
    let passed = false;

    return async (edited) => {
      const declared = checks.loadOrNone(cwd); // a broken file is not this turn's to fix in passing
      if (declared === null) return null;
      const now = await fingerprint(cwd);
      const changed = now !== null ? now !== seen : edited && !passed;
      if (declared.commands.size === 0 || !changed) return null;
      const results = await this.orch.runChecks(cwd, declared, signal, (j) =>
        this.human.job(chat, j),
      );
      this.changes?.checked(chat, results);
      const failed = results.filter((c) => c.ok === false).map((c) => c.name);
      if (failed.length === 0) {
        seen = now;
        passed = true;
        const ran = results.filter((c) => c.ok === true).map((c) => c.name);
        const gone = results.filter((c) => c.ok === null).map((c) => c.name);
        let said = `checks passed: ${ran.join(", ") || "-"}`;
        said += gone.length > 0 ? `; not run: ${gone.join(", ")}` : "";
        await this.human.notify(chat, said);
        return null;
      }
      const out = checksText(results.filter((c) => c.ok === false));
      rounds += 1;
      const same = out.replace(NOISE, "#") === last.replace(NOISE, "#");
      if (same || rounds > CHECK_ROUNDS) {
        const why = same ? "the same failure twice" : `after ${CHECK_ROUNDS} rounds`;
        await this.human.notify(chat, `checks still failing (${why}): ${failed.join(", ")}`);
        return null;
      }
      last = out;
      return red(rounds) + out;
    };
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
    const o = this.settings.role(String(Role.ROUTER));
    const task = newTask({
      feature_id: "",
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

  /** A custom department answers in its own session per chat; no team, no feature. */
  private async department(name: string, task: Task, signal: AbortSignal): Promise<void> {
    const a = this.roster.department(name);
    if (a === null) {
      // the router only names known departments; the roster changed since
      await this.human.notify(task.feature_id, `unknown department ${name}`);
      return;
    }
    // built inside the guarded call: a persona that cannot be read is said in the chat
    const agent = () =>
      new DepartmentAgent(this.brain, this.sessions, { name: a.name, prompt: a.prompt });
    await this.answer((t, trace, s) => agent().run(t, trace, s), name, task, signal);
  }

  /**
   * The inbox's agent answers about the human's mail, in its own session per chat.
   * It has tools that read mail and nothing else: mail is text from outside the team.
   */
  private async mail(desk: Desk, task: Task, signal: AbortSignal): Promise<void> {
    const agent = () =>
      new DeskAgent(this.brain, this.sessions, {
        name: DESK,
        prompt: desk.persona(),
        functions: desk.tools(),
      });
    await this.answer((t, trace, s) => agent().run(t, trace, s), DESK, task, signal);
  }

  /**
   * What a department and the desk share: `run` answers `task` in the session
   * `department:<name>[:<chat>]`; a failure is said in the chat, a Stop goes on up.
   */
  private async answer(
    run: (
      task: Task,
      trace: ((ev: TraceEvent) => void) | undefined,
      signal: AbortSignal,
    ) => Promise<unknown>,
    name: string,
    task: Task,
    signal: AbortSignal,
  ): Promise<void> {
    const chat = task.feature_id;
    const on = this.onTrace;
    const trace = on ? (ev: TraceEvent) => on(chat, name, ev) : undefined;
    try {
      await run(
        { ...task, feature_id: `department:${name}${chat ? `:${chat}` : ""}` },
        trace,
        signal,
      );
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
): Partial<Pick<Task, "model" | "effort">> {
  const out: { model?: string; effort?: Effort } = {};
  if (model) out.model = model;
  if (effort) out.effort = effort;
  return out;
}
